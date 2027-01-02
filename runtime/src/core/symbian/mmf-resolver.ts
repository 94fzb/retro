import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

// SymbianSource mmaudio/mmlibs/mmfw: MmfControllerFramework.def (EABI),
// mmfcontrollerpluginresolver.cpp and mmfPluginInterfaceUIDs.hrh.
const controllerUid=0x101f4f47;
const enum Match {Any,FileExtension}
type Selector={kind:'format';data:number}|{kind:'controller';play:number;record:number};

/** ECom on this virtual ROM has no installed MMF controller plug-ins.
 * CMdaAudioPlayerUtility's built-in WAV reader is not an RMMFController. */
export class MmfResolver {
  private readonly objects=new Map<number,Selector>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(size:number)=>number,private readonly free:(address:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(address:number)=>void,
    private readonly leave:(reason:number)=>never,private readonly invoke:(address:number,...args:number[])=>Promise<number>){}

  private alloc(size:number){
    const ptr=this.allocate(size);
    if(!ptr)this.leave(-4);
    this.cpu.fill(ptr,0,size);
    return ptr;
  }

  private create(controller:boolean,cleanup:boolean){
    const {cpu}=this;
    const ptr=this.alloc(controller?76:28),table=ptr+(controller?60:16);
    cpu.u32(ptr,table);
    cpu.u32(table,this.virtual('CMmfSelector',0));
    cpu.u32(table+4,this.virtual('CMmfSelector',1));
    cpu.u32(table+8,this.virtual('euser.dll',2129)); // CBase::Extension_
    if(controller){
      cpu.u32(table+12,this.virtual('mmfcontrollerframework.dll',183));
      cpu.u32(ptr+4,controllerUid);
      cpu.u32(ptr+24,4); // RArray<TUid> entry size
      cpu.u32(ptr+36,8); // granularity
      this.objects.set(ptr,{kind:'controller',play:0,record:0});
    }else this.objects.set(ptr,{kind:'format',data:0});
    if(cleanup)this.push(ptr);
    return ptr;
  }

  private destroy(ptr:number,deleting=true){
    const object=this.objects.get(ptr);
    if(!object)return;
    this.objects.delete(ptr);
    if(object.kind==='controller'){
      this.destroy(object.play);
      this.destroy(object.record);
    }else if(object.data)this.free(object.data);
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  private match(ptr:number,object:Selector,type:Match,bytes?:Uint8Array){
    if(object.kind!=='format')return;
    const {cpu}=this;
    if(object.data)this.free(object.data);
    object.data=0;
    cpu.u32(ptr+4,0);
    cpu.u32(ptr+8,Match.Any);
    if(bytes){
      object.data=this.alloc(4+bytes.length);
      cpu.u32(object.data,bytes.length);
      cpu.write(object.data+4,bytes);
      cpu.u32(ptr+4,object.data);
    }
    cpu.u32(ptr+8,type);
    return 0;
  }

  private setFileName(ptr:number,object:Selector,name:string){
    this.match(ptr,object,Match.Any);
    // SetMatchToFileNameL accepts a bare extension of up to KMaxExtLen
    // characters, a leading dot, or the last extension from a full filename.
    let extension=name;
    if(name.length<=5&&!name.includes('.'))extension='.'+name;
    else if(!name.startsWith('.')){
      const file=name.slice(Math.max(name.lastIndexOf('\\'),name.lastIndexOf(':'))+1);
      if(!file||file.startsWith('.')||name.length>256)this.leave(-28); // KErrBadName
      const dot=file.lastIndexOf('.');
      extension=dot<0?'':file.slice(dot);
    }
    return this.match(ptr,object,Match.FileExtension,new TextEncoder().encode(extension));
  }

  private setRequired(ptr:number,object:Selector,role:'play'|'record',source:number){
    const format=this.objects.get(source);
    if(object.kind!=='controller'||format?.kind!=='format')return;
    const field=ptr+(role==='play'?52:56);
    this.destroy(object[role]);object[role]=0;this.cpu.u32(field,0);
    const copy=this.create(false,false);
    try{
      const data=format.data?this.des.source(format.data,1):undefined;
      this.match(copy,this.objects.get(copy)!,this.cpu.u32(source+8),
        data?this.cpu.read(data.ptr,data.length):undefined);
    }catch(error){this.destroy(copy);throw error;}
    object[role]=copy;
    this.cpu.u32(field,copy);
    return 0;
  }

  private async list(array:number){
    // ListImplementationsL calls RPointerArray::ResetAndDestroy before
    // consulting ECom. Clear the count before invoking guest destructors.
    const {cpu}=this;
    cpu.range(array,16);
    const count=cpu.u32(array),data=cpu.u32(array+4),capacity=cpu.u32(array+8);
    if(count>capacity||capacity>cpu.size/4)throw Error('S60 MMF 控制器数组无效');
    if(capacity)cpu.range(data,capacity*4);
    cpu.u32(array,0);
    for(let i=0;i<count;i++){
      const entry=cpu.u32(data+i*4);
      if(entry)await this.invoke(cpu.u32(cpu.u32(entry)+4),entry);
    }
    if(data)this.free(data);
    cpu.u32(array+4,0);
    cpu.u32(array+8,0);
    return 0;
  }

  call(library:string,n:number){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),object=this.objects.get(a);
    if(library==='CMmfSelector'&&(n===0||n===1))return this.destroy(a,n===1);
    if(library!=='mmfcontrollerframework.dll')return;
    // TMMFMessageDestination (mmfcontrollerframework.h) stores the
    // interface UID and handle followed by three untouched reserved words.
    if(n>=100&&n<=107){
      const kind=n%4; // C1 and C2: UID, UID+handle, copy, default.
      const uid=kind===2?cpu.u32(b):kind===3?0:b;
      const handle=kind===2?cpu.u32(b+4):kind===1?cpu.reg(2):-2; // KMMFObjectHandleController
      cpu.range(a,20);
      cpu.u32(a,uid);cpu.u32(a+4,handle);
      return a;
    }
    if(n===156)return cpu.u32(a);
    if(n===157)return cpu.u32(a+4)|0;
    if(n===158)return Number(cpu.u32(a)===cpu.u32(b)&&cpu.u32(a+4)===cpu.u32(b+4));
    if(n===120||n===121||n===128||n===129)return this.create(n>=128,!!(n&1));
    if(object?.kind==='format'){
      if(n===117)return this.setFileName(a,object,this.des.read16(b));
      if(n===159)return cpu.u32(a+8);
      if(n===160)return object.data||a+12; // KNullDesC8
    }
    if(object?.kind==='controller'){
      if(n===126||n===127)return this.setRequired(a,object,n===126?'play':'record',b);
      if(n===161)return controllerUid;
      if(n===183)return this.list(b);
    }
  }
}
