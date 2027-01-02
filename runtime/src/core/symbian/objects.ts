// EKA2 CObject (kernel/eka/include/e32base.h, euser/cbase/ub_obj.cpp).
// AccessCount, Inc, Dec and Owner are inlined in guest code. The guest
// object, not a host-side cache, is authoritative for the count and owner.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

const count=4,owner=8,container=12,name=16,objectSize=28;
const methods=[1113,1112,2129,1106,1107,1775,1776]; // D1, D0, Extension_, Open, Close, Name, FullName

export class Objects {
  private table=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly allocate:(size:number)=>number,private readonly free:(address:number)=>void,
              private readonly virtual:S60Link['virtual'],
              private readonly invoke:(entry:number,...args:number[])=>Promise<number>,
              private readonly leave:(reason:number)=>never){}

  private construct(self:number){
    const {cpu}=this;
    cpu.range(self,objectSize);
    if(!this.table){
      const table=this.allocate(methods.length*4);
      if(!table)this.leave(-4);
      methods.forEach((n,i)=>cpu.u32(table+4*i,this.virtual('euser.dll',n)));
      this.table=table;
    }
    cpu.fill(self,0,objectSize);
    cpu.u32(self,this.table);
    cpu.u32(self+count,1);
    return self;
  }

  private setName(self:number,source:number,required:boolean){
    const {cpu,des}=this;
    const old=cpu.u32(self+name);
    const value=source?des.read16(source):undefined;
    if(value!==undefined&&value.length>128)throw Error('S60 Panic USER 11');
    if(old)this.free(old);
    cpu.u32(self+name,0);
    if(value===undefined)return 0;
    const buf=this.allocate(4+value.length*2);
    if(!buf){
      if(required)this.leave(-4);
      return -4;
    }
    cpu.u32(buf,value.length); // HBufC16
    for(let i=0;i<value.length;i++)cpu.u16(buf+4+i*2,value.charCodeAt(i));
    cpu.u32(self+name,buf);
    return 0;
  }

  private localName(self:number){
    const ptr=this.cpu.u32(self+name);
    return ptr?this.des.read16(ptr):'Local-'+self.toString(16).padStart(8,'0');
  }

  private async fullName(out:number,self:number){
    const {cpu,des}=this;
    cpu.range(out,8+256*2);
    const seen=new Set<number>();
    let value='';
    for(let current=self;current;current=cpu.u32(current+owner)){
      if(seen.has(current))throw Error('S60 CObject 所有者循环引用');
      const table=cpu.u32(current);
      // FullName dispatches each owner's virtual Name(), not FullName().
      let local:string;
      if(table===this.table&&table)local=this.localName(current);
      else{
        await this.invoke(cpu.u32(table+5*4),out,current);
        local=des.read16(out);
      }
      value=seen.size?local+'::'+value:local;
      if(value.length>256)throw Error('S60 Panic USER 11');
      seen.add(current);
    }
    des.initBuf16(out,256);
    des.write16(out,value);
    return out;
  }

  call(n:number):number|Promise<number>|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    switch(n){
      case 1110:case 1111:return this.construct(a);
      case 1106:{
        const refs=cpu.u32(a+count)|0;
        if(refs<0||refs===0x7fffffff)throw Error('S60 CObject 引用计数无效');
        cpu.u32(a+count,refs+1);
        return 0;
      }
      case 1107:{
        const refs=cpu.u32(a+count)|0;
        if(refs<=0)throw Error('S60 Panic E32USER-CBase 34');
        cpu.u32(a+count,refs-1);
        if(refs!==1)return 0;
        // The derived class may have replaced the vptr since construction.
        return this.invoke(cpu.u32(cpu.u32(a)+4),a).then(()=>0);
      }
      case 1108:case 1109:return this.setName(a,b,n===1109);
      case 1112:case 1113:case 1114:{
        if(cpu.u32(a+count))throw Error('S60 Panic E32USER-CBase 33');
        if(cpu.u32(a+container))throw Error('尚未支持 S60 CObjectCon::Remove');
        const ptr=cpu.u32(a+name);
        if(ptr)this.free(ptr);
        cpu.u32(a+name,0);
        if(n===1112)this.free(a);
        return n===1112?0:a;
      }
      case 1775:{ // TName returned by value via a hidden result pointer.
        const value=this.localName(b);
        this.des.initBuf16(a,128);
        this.des.write16(a,value);
        return a;
      }
      case 1776:return this.fullName(a,b);
      case 2129: // CBase::Extension_ clears the output and returns KErrExtensionNotSupported.
        cpu.u32(cpu.reg(2),0);return -47;
    }
  }
}
