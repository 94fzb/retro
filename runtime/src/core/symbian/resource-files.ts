// SymbianSource lowlevellibsandfws/apputils: BARSC.H, BARSC.CPP, BAFLu.DEF.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import {SymbianDrives} from './drives';
import type {S60Link} from './linker';
import {readResource} from './resources';

type Resource={bytes:Uint8Array; count:number; offset:number};
const maxRsc=0xffff+2*4096;

// RResourceFile is a 24-byte, shallow-copyable value. CResourceFile owns
// one such handle. All resource decoding uses the same reader as CCoeEnv.
export class ResourceFiles {
  private readonly files=new Map<number,Resource>();
  private readonly owners=new Set<number>();
  private next=0x52000001;
  private budget=64*1024*1024;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly fs:FileServer,
    private readonly allocate:(n:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly push:(ptr:number,base:boolean)=>void,
    private readonly leave:(code:number)=>never){}

  private attach(handle:number,bytes:Uint8Array){
    if(this.files.size>=64)this.leave(-4);
    if(bytes.length>maxRsc)this.leave(-40);
    if(bytes.length<24)this.leave(-20);
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    if(view.getUint32(0,true)===0x101f5010)this.leave(-5);
    try{readResource(bytes,1);}catch{this.leave(-20);}
    const count=(bytes.length-view.getUint16(bytes.length-2,true))/2-1;
    const token=this.next++;
    this.cpu.fill(handle,0,24);
    this.cpu.u32(handle,token);
    this.files.set(token,{bytes,count,offset:0});
  }

  private read(session:number,name:number,offset:number,size:number){
    const h=this.fs.session(session);
    if(!h)return this.leave(-8);
    const file=this.fs.readResource(name,h,offset||size?SymbianDrives.maxFileSize:maxRsc);
    if(typeof file==='number')return this.leave(file);
    if((size|0)<0||offset+(size||0)>file.length)this.leave(-6);
    const bytes=file.subarray(offset,size?offset+size:undefined);
    if(bytes.length>maxRsc)this.leave(-40);
    return offset||size?bytes.slice():bytes;
  }

  private owned(bytes:Uint8Array,push:boolean){
    const {cpu}=this,ptr=this.allocate(40);
    if(!ptr)this.leave(-4);
    try{
      cpu.u32(ptr,ptr+28);
      cpu.u32(ptr+28,this.virtual('bafl.dll',64));
      cpu.u32(ptr+32,this.virtual('bafl.dll',63));
      cpu.u32(ptr+36,this.virtual('euser.dll',2129));
      this.attach(ptr+4,bytes);
      this.owners.add(ptr);
      if(push)this.push(ptr,true);
      return ptr;
    }catch(error){this.free(ptr);throw error;}
  }

  private record(file:Resource,id:number){
    if(!this.owns(file,id))return this.leave(-1);
    this.budget-=file.bytes.length;
    if(this.budget<0)throw Error('S60 资源读取超过预算');
    try{return readResource(file.bytes,id);}
    catch{return this.leave(-20);}
  }

  private owns(file:Resource,id:number){
    const index=id&0xfff;
    return index>0&&index<=file.count&&(!(id>>>12)||file.offset>>>12===id>>>12);
  }

  call(n:number):number|undefined{
    if(!(n>=59&&n<=72||n>=315&&n<=328||n===423||n===456))return;
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    if(n===71||n===72){cpu.fill(a,0,24);return a;}
    if(n===69||n===70){
      cpu.range(a,24);
      if(this.files.has(cpu.u32(a)))this.leave(-14);
      this.attach(a,this.read(b,c,n===70?d:0,n===70?cpu.argument(4):0));
      return 0;
    }
    if(n===61||n===62)return this.owned(this.read(a,b,c,d),n===62);
    if(n===456){
      const {ptr,length}=this.des.source(a,1);
      if(length>maxRsc)this.leave(-40);
      return this.owned(cpu.read(ptr,length).slice(),false);
    }
    const owner=n<=65||n>=315&&n<=321;
    const self=n===328||n===321?b:a; // TUidType is returned by value.
    if(owner&&!this.owners.has(self))return;
    const handle=owner?self+4:self,token=cpu.u32(handle);
    if(n===68||n>=63&&n<=65){
      this.files.delete(token);
      cpu.u32(handle,0);
      if(owner)this.owners.delete(self);
      if(n===63)this.free(self);
      return n===64||n===65?self:0;
    }
    const file=this.files.get(token);
    if(!file)return;
    if(n===59||n===60||n===66||n===67||n===316||n===323){
      // ConfirmSignatureL(TInt) ignores the historical signature argument.
      const first=this.record(file,1);
      if(first.length!==8)this.leave(-20);
      const view=new DataView(first.buffer,first.byteOffset,first.length);
      if(n===316||n===323)return view.getInt32(0,true);
      file.offset=view.getUint32(4,true)&0xfffff000;
      return 0;
    }
    switch(n){
      case 318:case 325:case 423:return Number(this.owns(file,b));
      case 320:case 327:return file.offset;
      case 321:case 328:cpu.write(a,file.bytes.subarray(0,12));return a;
      case 319:case 326:
        if(!this.des.writeBytes(b,[this.record(file,c)]))this.leave(-9);
        return 0;
      case 315:case 317:case 322:case 324:{
        const bytes=this.record(file,b),ptr=this.allocate(bytes.length+4);
        if(!ptr)this.leave(-4);
        cpu.u32(ptr,bytes.length);
        if(bytes.length)cpu.write(ptr+4,bytes);
        if(n===317||n===324)this.push(ptr,false);
        return ptr;
      }
    }
  }
}
