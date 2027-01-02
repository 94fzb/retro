import {Heap} from '../handset/heap';
import type {MemoryMeter} from '../handset/memory';

const page=4096;
const align=(n:number)=>Math.ceil(n/page)*page;

// E32 heapMax limits growth. It does not commit every page on launch.
// Some images set the limit as high as the whole address space. In that
// case DLLs and thread stacks can still use uncommitted pages, provided
// the initial heap and the process stack are never touched.
export class ProcessHeap extends Heap {
  private lent=0;
  override get left(){return super.left-this.lent;}

  lend(size:number,min:number,at?:number,maximum=size):number{
    for(let i=this.freeBlocks.length-1;i>=0;i--){
      const block=this.freeBlocks[i];
      // A disconnected RChunk grows towards higher addresses. Prefer
      // enough room to grow, but charge and pin only its current span.
      const start=at??Math.max(min,align(block.start),Math.floor(block.end/page)*page-maximum);
      const end=start+size;
      if(start<min||start<block.start||end>block.end)continue;
      const pieces=[];
      if(start>block.start)pieces.push({start:block.start,end:start});
      if(end<block.end)pieces.push({start:end,end:block.end});
      this.freeBlocks.splice(i,1,...pieces);
      this.lent+=size;
      return start;
    }
    // Match Heap.alloc's fallback when this guest event freed the
    // only suitable pages but is still deferring their reuse.
    return this.reclaim()?this.lend(size,min,at,maximum):0;
  }

  reclaimPages(address:number,size:number){
    this.lent-=size;
    this.releaseRange(address,size);
  }
}

// Keep ownership separate from User::Alloc. Only the outer chunk is
// charged to RAM, and closing it immediately returns its pages.
export class SharedPages extends Heap {
  constructor(private readonly main:ProcessHeap,min:number,total:MemoryMeter){
    super(main.cpu,main.start+align(min),Math.floor(main.end/page)*page,total);
    this.freeBlocks=[];
  }

  override alloc(length:number){
    return this.reserve(length,length);
  }

  reserve(length:number,maximum:number){
    if(!Number.isSafeInteger(length)||length<0||length>this.cpu.size)return 0;
    if(!Number.isSafeInteger(maximum)||maximum<length||maximum>this.cpu.size)return 0;
    const size=align(Math.max(1,length)),start=this.main.lend(size,this.start,undefined,align(maximum));
    if(!start)return 0;
    this.freeBlocks.push({start,end:start+size});
    return super.alloc(size);
  }

  override shrinkInPlace(address:number,length:number){
    return Number.isSafeInteger(length)&&length>0&&super.shrinkInPlace(address,align(length));
  }

  override growInPlace(address:number,length:number){
    const old=this.allocationLength(address);
    if(!Number.isSafeInteger(length)||length<=old||length>this.cpu.size)return false;
    const start=address+old,size=align(length)-old;
    if(!this.main.lend(size,this.start,start))return false;
    this.freeBlocks.push({start,end:start+size});
    return super.growInPlace(address,old+size);
  }

  protected override releaseRange(address:number,length:number){
    this.main.reclaimPages(address,length);
  }
}
