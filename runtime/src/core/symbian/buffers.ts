import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import {externalizeText,streamLowWord,writeWidths} from './file-streams';

// SymbianSource kernel/eka/{eabi/euseru.def,include/e32base.h,
// euser/cbase/ub_buf.cpp}. CBufBase::Size and CBufFlat::Capacity are
// inline. Guest TPtr8 values point into live heap blocks, never JS copies.
interface BufferState {
  self:number;table:number;step:number;segmented:boolean;
  size:number;capacity:number;blocks:number[];
}
const flatSlots=[1261,1260,1256,1254,1252,1255,1257];
const segSlots=[1104,1103,1099,1097,1095,1098,1100];

export class Buffers {
  private readonly objects=new Map<number,BufferState>();
  private readonly writers=new Map<number,{buf:BufferState;pos:number;mode:number}>();
  private remaining=64*1024*1024;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(n:number)=>number,private readonly reallocate:(p:number,n:number)=>number,
    private readonly free:(p:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly leave:(reason:number)=>never){}

  private charge(length:number){
    if(length>this.remaining)throw Error('S60 缓冲区操作超过预算');
    this.remaining-=length;
  }

  private create(segmented:boolean,step:number,storage?:number){
    if((step|0)<0||(!step&&segmented))throw Error('S60 缓冲区扩展长度无效');
    if(this.objects.size>=256)this.leave(-4);
    const slots=segmented?segSlots:flatSlots,size=segmented?36:20;
    const self=storage??this.allocate(size);
    if(!self)this.leave(-4);
    let table=0;
    try{
      this.cpu.range(self,size);
      if(this.objects.has(self))throw Error('S60 缓冲区重复构造');
      table=this.allocate(slots.length*4);
      if(!table)this.leave(-4);
      slots.forEach((n,i)=>this.cpu.u32(table+4*i,this.virtual('euser.dll',n)));
      this.cpu.fill(self,0,size);
      this.cpu.u32(self,table);
      this.cpu.u32(self+8,step);
      this.objects.set(self,{self,table,step,segmented,size:0,capacity:0,blocks:[]});
      return self;
    }catch(error){
      if(table)this.free(table);
      if(storage===undefined)this.free(self);
      throw error;
    }
  }

  private reserve(buf:BufferState,length:number,exact=false){
    const {blocks,step,capacity,self}=buf;
    if(length>this.cpu.size)this.leave(-4);
    if(buf.segmented){
      // Keep segments packed after each mutation so Compress is implicit.
      const count=Math.ceil(length/step),old=blocks.length;
      if(count>8192||count*step>this.cpu.size)this.leave(-4);
      try{
        while(blocks.length<count){
          const block=this.allocate(step);
          if(!block)this.leave(-4);
          blocks.push(block);
        }
      }catch(error){
        while(blocks.length>old)this.free(blocks.pop()!);
        throw error;
      }
      while(blocks.length>count)this.free(blocks.pop()!);
      buf.capacity=count*step;
      return;
    }
    if(length===capacity||(!exact&&length<capacity))return;
    // CBufFlat grows by one more granule even for an exact multiple.
    const next=exact||!step?length:capacity+(Math.floor((length-capacity)/step)+1)*step;
    if(next>this.cpu.size)this.leave(-4);
    const address=this.reallocate(blocks[0]??0,next);
    if(next&&!address){
      if(next>capacity)this.leave(-4);
      return; // Compress cannot leave; the larger allocation is still valid.
    }
    if(address)blocks[0]=address;
    else blocks.length=0;
    buf.capacity=next;
    this.cpu.u32(self+12,next);
    this.cpu.u32(self+16,address);
  }

  private check(buf:BufferState,pos:number,length=0){
    if((pos|0)<0||(length|0)<0||pos+length>buf.size)throw Error('S60 缓冲区读写越界');
  }

  private transfer(buf:BufferState,pos:number,bytes:Uint8Array,write:boolean){
    const stride=buf.segmented?buf.step:buf.capacity;
    for(let i=0;i<bytes.length;){
      const offset=pos%stride,address=buf.blocks[Math.floor(pos/stride)]+offset;
      const n=Math.min(stride-offset,bytes.length-i);
      if(write)this.cpu.write(address,bytes.subarray(i,i+n));
      else bytes.set(this.cpu.read(address,n),i);
      i+=n;
      pos+=n;
    }
  }

  // Snapshot both ranges before growing or moving blocks. In particular,
  // an InsertL source may be a TPtr8 obtained from this same buffer.
  private splice(buf:BufferState,pos:number,remove:number,add:number,source?:number|Uint8Array){
    this.check(buf,pos,remove);
    if((add|0)<0)throw Error('S60 缓冲区插入长度无效');
    if(!add&&!remove)return 0;
    const size=buf.size-remove+add,tail=buf.size-remove-pos;
    if(size>this.cpu.size)this.leave(-4);
    this.charge(add+2*tail);
    const data=source===undefined?new Uint8Array(add):typeof source==='number'?this.cpu.read(source,add).slice():source;
    const suffix=new Uint8Array(tail);
    this.transfer(buf,pos+remove,suffix,false);
    this.reserve(buf,size);
    this.transfer(buf,pos,data,true);
    this.transfer(buf,pos+add,suffix,true);
    buf.size=size;
    this.cpu.u32(buf.self+4,size);
    return 0;
  }

  private pointer(buf:BufferState,out:number,pos:number,back:boolean){
    this.check(buf,pos);
    const {cpu}=this;
    cpu.range(out,12);
    let start=0,end=buf.size,ptr=buf.blocks[0]??0;
    if(buf.segmented){
      const index=Math.floor(Math.max(0,pos-Number(back||pos===buf.size))/buf.step);
      start=index*buf.step;
      end=Math.min(start+buf.step,buf.size);
      ptr=back&&!pos?0:buf.blocks[index]??0;
    }
    const length=back?pos-start:end-pos;
    cpu.u32(out,0x20000000|length);
    cpu.u32(out+4,length);
    cpu.u32(out+8,back?ptr:ptr+pos-start);
    return out;
  }

  private read(buf:BufferState,pos:number,out:number,length:number,descriptor:boolean){
    const {cpu}=this;
    const ptr=descriptor?this.des.source(out,1).ptr:out;
    const kind=descriptor?cpu.u32(out)>>>28:0;
    if(descriptor&&(kind<2||length>cpu.u32(out+4)))throw Error('S60 缓冲区输出描述符无效');
    this.check(buf,pos,length);
    this.charge(length);
    if(length){
      cpu.range(ptr,length);
      const bytes=new Uint8Array(length);
      this.transfer(buf,pos,bytes,false);
      cpu.write(ptr,bytes);
    }
    if(descriptor){
      cpu.u32(out,kind<<28|length);
      if(kind===4)cpu.u32(ptr-4,length);
    }
    return 0;
  }

  // RBufWriteStream (UM_STRM.CPP and UM_BUF.CPP) borrows its CBufBase.
  // Changes are visible in the live buffer, even before the stream closes.
  closeWriter(owner:number){
    if(this.writers.delete(owner))this.cpu.u32(owner,0);
  }

  streamCall(n:number,push:(ptr:number)=>void):number|undefined{
    const {cpu,des}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n>=324&&n<=328){
      const buf=this.objects.get(b);
      if(!buf)return;
      this.check(buf,c);
      if(this.writers.has(a))this.leave(-14);
      if(this.writers.size>=256)this.leave(-4);
      cpu.range(a,12);
      cpu.u32(a,a+8);cpu.u32(a+4,0);cpu.u32(a+8,0);
      this.writers.set(a,{buf,pos:c,mode:n});
      return n>=327?a:0;
    }
    const owner=n===7?b:a,writer=this.writers.get(owner);
    if(!writer)return;
    const {buf,pos,mode}=writer;
    if(n===168||n===179){
      if(n===168&&mode===326)this.streamCall(178,push);
      this.closeWriter(owner);
      return 0;
    }
    if(n===169){push(owner);return 0;}
    if(n===178){
      if(mode===326){
        this.splice(buf,pos,buf.size-pos,0);
        writer.mode=324;
      }
      return 0;
    }
    let bytes:Uint8Array;
    const width=writeWidths.get(n);
    if(width){
      bytes=new Uint8Array(width);
      const low=streamLowWord(cpu,n);
      for(let i=0;i<width;i++)bytes[i]=(i<4?low:cpu.reg(3))>>>((i&3)*8);
    }else if(n===7){
      let data:Uint8Array;
      externalizeText(cpu,des,a,this.leave,size=>data=new Uint8Array(size));
      bytes=data!;
    }else if(n===170||n===171||n>=174&&n<=177){
      const unit=n===171||n>=176?2:1;
      const input=n<=171?{ptr:b,length:c}:des.source(b,unit);
      const count=n===174||n===176?input.length:c;
      if(count>input.length||count>0x0fffffff)this.leave(-6);
      if(!count)return 0;
      bytes=cpu.read(input.ptr,count*unit).slice();
    }else return;
    this.check(buf,pos);
    if(mode!==325&&pos+bytes.length<=buf.size){
      this.charge(bytes.length);
      this.transfer(buf,pos,bytes,true);
    }else this.splice(buf,pos,mode===325?0:buf.size-pos,bytes.length,bytes);
    writer.pos+=bytes.length;
    return 0;
  }

  call(n:number):number|undefined{
    const seg=n>=1095&&n<=1105,flat=n>=1251&&n<=1262;
    if(!seg&&!flat&&!(n>=1238&&n<=1246)&&!(n>=1834&&n<=1836))return;
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    if(n===1096||n===1253)return this.create(seg,a);
    if(n===1101||n===1102||n===1258||n===1259)return this.create(seg,b,a);
    // TPtr8 is returned in caller-provided memory, shifting this to r1.
    const ptr=n===1095||n===1098||n===1252||n===1255;
    const buf=this.objects.get(ptr?b:a);
    if(!buf||seg&&!buf.segmented||flat&&buf.segmented)return;
    if(ptr)return this.pointer(buf,a,c,n===1098||n===1255);
    switch(n){
      case 1103:case 1104:case 1105:case 1260:case 1261:case 1262:
        for(const [owner,writer] of this.writers)if(writer.buf===buf)this.closeWriter(owner);
        this.objects.delete(a);
        for(const block of buf.blocks)this.free(block);
        this.free(buf.table);
        if(n===1103||n===1260)this.free(a);
        return a;
      case 1238:
        this.reserve(buf,0,true);
        buf.size=0;
        cpu.u32(a+4,0);
        return 0;
      case 1251:
        if(b<buf.size||(b|0)<0)throw Error('S60 缓冲区预留长度无效');
        this.reserve(buf,b,true);
        return 0;
      case 1099:case 1256:this.reserve(buf,buf.size,true);return 0;
      case 1097:case 1254:return this.splice(buf,b,c,0);
      case 1242:return this.splice(buf,b,0,c);
      case 1246:return b<buf.size?this.splice(buf,b,buf.size-b,0):this.splice(buf,buf.size,0,b-buf.size);
      case 1100:case 1257:return this.splice(buf,b,0,d,c||undefined);
      case 1834:case 1835:case 1836:return this.read(buf,b,c,n===1835?cpu.u32(c+4):d,n!==1834);
    }
    const descriptor=n===1240||n===1241||n===1244||n===1245;
    const source=descriptor?this.des.source(c,1):{ptr:c,length:d};
    const length=n===1240||n===1244?source.length:d;
    if(length>source.length)throw Error('S60 缓冲区源描述符越界');
    if(n>=1243)return this.splice(buf,b,0,length,source.ptr);
    this.check(buf,b,length);
    this.charge(length);
    if(length)this.transfer(buf,b,cpu.read(source.ptr,length).slice(),true);
    return 0;
  }
}
