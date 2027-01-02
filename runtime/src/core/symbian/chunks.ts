import type {ArmCpu} from '../handset/arm';
import type {Heap} from '../handset/heap';

// SymbianSource us_ksvr.cpp, us_exec.cpp and memmodel/epoc/multiple/mchunk.cpp.
// Flat guest RAM: the chunk heap pins a disconnected chunk at its first
// page and grows only through the last committed page. An intervening
// allocation can make growth fail. Holes stay reserved until tail release.
// Page state controls the RChunk API without emulating MMU access faults.
const page=4096;
const floor=(n:number)=>Math.floor(n/page)*page;
const ceil=(n:number)=>Math.ceil(n/page)*page;
const enum ErrorCode {General=-2,NoMemory=-4,Argument=-6,BadHandle=-8,Exists=-11,InUse=-14}
interface Chunk {
  base:number;
  maximum:number;
  owner:number;
  doubleEnded:boolean;
  bottom:number;
  size:number;
  pages?:Uint8Array;
}

export class LocalChunks {
  private readonly entries=new Map<number,Chunk>();
  constructor(private readonly cpu:ArmCpu,private readonly reserve:(length:number,maximum?:number)=>number,
    private readonly heap:Heap,private readonly charge:(length:number,grow?:()=>boolean)=>boolean,
    private readonly next:()=>number,private readonly thread:()=>number){}

  private lookup(handle:number){
    const chunk=this.entries.get(handle);
    return chunk&&(!chunk.owner||chunk.owner===this.thread())?chunk:undefined;
  }

  close(handle:number){
    const chunk=this.lookup(handle);
    if(!chunk)return false;
    this.heap.free(chunk.base,0);
    this.entries.delete(handle);
    return true;
  }

  closeOwned(){
    for(const [handle,chunk] of this.entries)if(chunk.owner===this.thread())this.close(handle);
  }

  private create(n:number,ptr:number){
    const {cpu}=this,regular=n===903||n===905;
    if(this.entries.has(cpu.u32(ptr)))return ErrorCode.InUse;
    const lower=regular?0:cpu.reg(1),upper=cpu.reg(regular?1:2);
    const max=cpu.reg(regular?2:3),owner=cpu.argument(regular?3:4);
    if(owner>1||lower>upper||upper>max||!max||max>=0x80000000)return ErrorCode.Argument;
    const maximum=ceil(max);
    if(maximum>cpu.size||n===908&&this.entries.size>=128)return ErrorCode.NoMemory;
    const bottom=floor(lower),top=n===908&&lower===upper?bottom:ceil(upper);
    const base=this.reserve(n===908?Math.max(page,top===bottom?0:top):maximum,maximum);
    if(!base)return ErrorCode.NoMemory;
    const pages=n===908?new Uint8Array(maximum/page):undefined;
    pages?.fill(1,bottom/page,top/page);
    const handle=this.next();
    this.entries.set(handle,{base,maximum,owner:owner?this.thread():0,doubleEnded:n===907,
      bottom:pages?0:bottom,size:top-bottom,pages});
    cpu.u32(ptr,handle);
    return 0;
  }

  private adjust(chunk:Chunk,lower:number,upper:number){
    if(lower>upper||upper>chunk.maximum)return ErrorCode.Argument;
    const bottom=floor(lower),top=ceil(upper),old=chunk.bottom,end=old+chunk.size;
    // Retain the intersection. Validate the whole update before any write.
    const left=Math.max(0,Math.min(old,top)-bottom);
    const right=Math.max(0,top-Math.max(end,bottom));
    if(!this.charge(left+right))return ErrorCode.NoMemory;
    if(left)this.cpu.fill(chunk.base+bottom,0,left);
    if(right)this.cpu.fill(chunk.base+top-right,0,right);
    chunk.bottom=bottom;chunk.size=top-bottom;
    return 0;
  }

  private disconnected(chunk:Chunk,n:number,offset:number,size:number):number{
    const {pages,maximum,base}=chunk;
    if(!pages)return ErrorCode.General;
    if(n===1708){
      size=offset;
      if(!size||size>maximum)return ErrorCode.Argument;
      const count=ceil(size)/page;
      let run=0;
      for(let i=0;i<pages.length;i++){
        run=pages[i]?0:run+1;
        if(run===count){
          const start=(i+1-count)*page;
          return this.disconnected(chunk,1706,start,size)||start;
        }
      }
      return ErrorCode.NoMemory;
    }
    if(offset+size>maximum)return ErrorCode.Argument;
    if(!size)return 0;
    const from=floor(offset)/page,to=ceil(offset+size)/page;
    if(n===1706){
      if(pages.subarray(from,to).includes(1))return ErrorCode.Exists;
      const length=(to-from)*page,old=this.heap.allocationLength(base);
      const end=to*page,start=from*page;
      // Charge newly covered holes too. growInPlace zeroes its own tail;
      // recommitted pages lower in the existing allocation need clearing.
      if(!this.charge(end-Math.min(old,start),()=>end<=old||this.heap.growInPlace(base,end)))
        return ErrorCode.NoMemory;
      if(start<old)this.cpu.fill(base+start,0,Math.min(old,end)-start);
      pages.fill(1,from,to);
      chunk.size+=length;
    }else{
      // A decommit can include already free pages.
      for(let i=from;i<to;i++)if(pages[i]){pages[i]=0;chunk.size-=page;}
      if(to*page>=this.heap.allocationLength(base))
        this.heap.shrinkInPlace(base,Math.max(1,pages.lastIndexOf(1)+1)*page);
    }
    return 0;
  }

  call(n:number){
    const {cpu}=this,ptr=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n===903||n===905||n===907||n===908)return this.create(n,ptr);
    const chunk=this.lookup(cpu.u32(ptr));
    if(!chunk)return n===1702?0:ErrorCode.BadHandle;
    switch(n){
      case 1700:return chunk.doubleEnded?this.adjust(chunk,b,c):ErrorCode.General;
      case 1701:return chunk.bottom+chunk.size;
      case 1702:return chunk.base;
      case 1703:return chunk.size;
      case 1704:return chunk.doubleEnded||chunk.pages?ErrorCode.General:this.adjust(chunk,0,b);
      case 1705:return chunk.bottom;
      case 1706:case 1708:case 1709:return this.disconnected(chunk,n,b,c);
      case 1707:return chunk.maximum;
    }
  }
}
