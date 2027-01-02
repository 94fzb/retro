import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

// SymbianSource os.mmaudio/mmlibs/mmfw: mmfserverbaseclasses.def (EABI),
// mmfbuffer.{h,hrh}, mmfdatabuffer.{h,cpp} and Mmfcodec.cpp.
const descriptorUid=0x101f5d09,ptrUid=0x101fd90b,transferUid=0x101f5e66;
const defaultCapacity=32;
type Buffer={owned:boolean;data:number;ptr:number};

/** MMF buffers are guest objects. The descriptor and the inline fields
 * must stay in guest memory for callers using their own compiled accessors. */
export class MmfServer {
  private readonly buffers=new Map<number,Buffer>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(n:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly leave:(code:number,method:string)=>never){}

  private reserve(address:number,item:Buffer,capacity:number){
    if((capacity|0)<0||capacity>0x0fffffff)this.leave(-6,'CMMFDescriptorBuffer');
    const data=this.allocate(Math.max(capacity,1));
    if(!data)this.leave(-4,'CMMFDescriptorBuffer');
    if(item.data)this.free(item.data);
    item.data=data;
    this.cpu.u32(address+40,data);
    this.cpu.u32(item.ptr,0x20000000); // TPtr8, initially empty
    this.cpu.u32(item.ptr+4,capacity);
    this.cpu.u32(item.ptr+8,data);
  }

  private point(item:Buffer,source:number){
    // TPtr8::Set copies the descriptor, never its backing bytes.
    const type=this.cpu.u32(source)>>>28;
    if(type!==2&&type!==4)throw Error('S60 MMF 缓冲区需要可写的 TPtr8');
    this.des.source(source,1);
    this.cpu.write(item.ptr,this.cpu.read(source,12));
    return 0;
  }

  private create(owned:boolean,value?:number){
    const {cpu}=this;
    // CMMFBuffer: iType +4, iStatus +8, 64-bit time +16, iPosition
    // +24, iFrameNumber +28, iRequestSize +32, iLastBuffer +36.
    const address=this.allocate(56+11*4);
    if(!address)this.leave(-4,'CMMFDataBuffer');
    const table=address+56,item={owned,data:0,ptr:address+(owned?44:40)};
    try{
      cpu.fill(address,0,56);
      cpu.u32(address,table);
      cpu.u32(address+4,owned?descriptorUid:ptrUid);
      for(let i=0;i<11;i++)cpu.u32(table+i*4,i===2?this.virtual('euser.dll',2129):this.virtual('CMMFDataBuffer',i));
      if(owned)this.reserve(address,item,value??defaultCapacity);
      else if(value!==undefined)this.point(item,value);
      else cpu.u32(item.ptr,0x20000000);
    }catch(error){
      this.free(address);
      throw error;
    }
    this.buffers.set(address,item);
    return address;
  }

  private destroy(address:number,item:Buffer,deleting:boolean){
    this.buffers.delete(address);
    if(item.data)this.free(item.data);
    if(deleting)this.free(address);
    return deleting?0:address;
  }

  call(library:string,n:number):number|undefined{
    const {cpu,des}=this,a=cpu.reg(0),b=cpu.reg(1),item=this.buffers.get(a);
    if(library==='CMMFDataBuffer'){
      if(!item)return;
      switch(n){
        case 0:case 1:return this.destroy(a,item,n===1);
        case 3:
          cpu.u32(a+8,b);
          if(!b){cpu.u32(a+24,0);des.setLength8(item.ptr,0);} // EAvailable
          return 0;
        case 4:return des.source(item.ptr,1).length;
        case 5:cpu.u32(a+24,Math.min(b,des.source(item.ptr,1).length));return 0;
        case 6:return cpu.u32(a+24);
        case 7:return cpu.u32(a+32);
        case 8:case 9:return item.ptr;
        case 10:
          if((b|0)<0)this.leave(-10,'CMMFDataBuffer::SetRequestSizeL');
          if(b>cpu.u32(item.ptr+4))this.leave(-9,'CMMFDataBuffer::SetRequestSizeL');
          cpu.u32(a+32,b);return 0;
      }
      return;
    }
    if(library!=='mmfserverbaseclasses.dll')return;
    switch(n){
      case 1:case 2:return Number(a===descriptorUid||a===ptrUid||n===2&&a===transferUid);
      case 42:case 43:return this.create(false,n===42?a:undefined);
      case 44:if(item&&!item.owned)return this.point(item,b);return;
      case 45:case 46:case 47:if(item&&!item.owned)return this.destroy(a,item,n===45);return;
      case 52:case 89:return this.create(true,a);
      case 53:case 90:return this.create(true);
      case 88:
        if(!item?.owned)return;
        this.reserve(a,item,b);return 0;
      case 91:case 92:case 93:if(item?.owned)return this.destroy(a,item,n===91);return;
      // As for REComSession in process.ts, no ECom codec DLLs are
      // installed. A UID lookup leaves with KErrNotFound. The FourCC
      // overload leaves with KErrNotSupported on an empty match list.
      case 110:return this.leave(-1,'CMMFCodec::NewL(0x'+a.toString(16)+')');
      case 111:case 112:
        cpu.range(a,4);cpu.range(b,4);
        return this.leave(-5,'CMMFCodec::NewL');
    }
  }
}
