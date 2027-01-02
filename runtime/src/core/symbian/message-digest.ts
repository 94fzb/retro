// SymbianSource/oss.FCL.sf.os.security crypto/weakcrypto: eabi/hashU.DEF,
// inc/hash.h and source/hash/md5.cpp. Legacy application checksums only.
import type {ArmCpu} from '../handset/arm';
import {md5Init,md5Append,md5Finish} from '../handset/md5';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

// EABI CBase then CMessageDigest methods. Hash and Final return TPtrC8
// via a hidden first argument and point into this instance's output buffer.
const slots=[36,35,0,25,26,28,34,33,31,32,29,30];
const state=4,output=state+88,table=output+16;

export class MessageDigests {
  private readonly objects=new Set<number>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(length:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly leave:(reason:number)=>never){}

  private create(copy?:number){
    if(this.objects.size>=128)this.leave(-4);
    const {cpu}=this,ptr=this.allocate(table+4*slots.length);
    if(!ptr)this.leave(-4);
    cpu.u32(ptr,ptr+table);
    slots.forEach((ordinal,i)=>cpu.u32(ptr+table+4*i,ordinal?this.virtual('CMD5',i):this.virtual('euser.dll',2129)));
    if(copy)cpu.write(ptr+state,cpu.read(copy+state,table-state));
    else md5Init(cpu,ptr+state);
    this.objects.add(ptr);
    return ptr;
  }

  call(library:string,n:number){
    if(library==='CMD5')n=slots[n];
    if(n===27)return this.create();
    const {cpu,des}=this,returns=n===26||n===29||n===30;
    const self=cpu.reg(returns?1:0);
    if(!this.objects.has(self))return;
    const ctx=self+state,digest=self+output;
    switch(n){
      case 25:return this.create();
      case 28:return this.create(self);
      case 31:md5Init(cpu,ctx);return 0;
      case 33:return 16;
      case 34:return 64;
      case 35:case 36:case 37:
        this.objects.delete(self);
        if(n===35)this.free(self);
        return self;
      case 26:case 29:case 30:case 32:{
        const out=cpu.reg(0);
        if(returns)cpu.range(out,8);
        if(n!==30){
          const {ptr,length}=des.source(cpu.reg(returns?2:1),1);
          des.charge(length);
          if(length)md5Append(cpu,ctx,cpu.read(ptr,length));
        }
        if(!returns)return 0;
        // Hash appends its argument, but lets the next Update continue
        // from that point. Both Final overloads reset after producing output.
        const saved=n===26?cpu.read(ctx,88).slice():undefined;
        md5Finish(cpu,ctx,digest);
        if(saved)cpu.write(ctx,saved);
        else md5Init(cpu,ctx);
        cpu.u32(out,0x10000010);cpu.u32(out+4,digest);
        return out;
      }
    }
  }
}
