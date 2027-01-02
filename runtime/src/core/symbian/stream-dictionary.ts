import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';
import {header,readHeader} from './file-streams';

// USTOR/UT_DICT.CPP: CStreamDictionary maps UIDs to stream IDs. Both
// direct and permanent stores can contain these records at any offset.
const maxEntries=4096;
export class StreamDictionaries {
  private readonly dictionaries=new Map<number,Map<number,number>>();
  private table=0;
  private budget=16*1024*1024;
  constructor(private readonly cpu:ArmCpu,private readonly allocate:(size:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly push:(ptr:number)=>void,private readonly leave:(code:number)=>never,
    private readonly transfer:(n:103|170)=>number|undefined){}

  private charge(bytes:number){
    if((this.budget-=bytes)<0)throw Error('S60 流字典超过预算');
  }

  private stream(write:boolean,stream:number,entries:Map<number,number>){
    const {cpu}=this,regs=[cpu.reg(0),cpu.reg(1),cpu.reg(2)];
    const raw=(ptr:number,size:number)=>{
      this.charge(size);
      cpu.reg(0,stream);cpu.reg(1,ptr);cpu.reg(2,size);
      if(this.transfer(write?170:103)===undefined)this.leave(-8);
    };
    // Validate the count before allocating. Retain the stream cursor,
    // access checks, EOF and byte quotas of the underlying implementation.
    let buffer=0;
    try{
      if(write){
        const prefix=header(entries.size),size=prefix.length+8*entries.size;
        buffer=this.allocate(size);
        cpu.write(buffer,prefix);
        let ptr=buffer+prefix.length;
        for(const [uid,id] of entries){
          cpu.u32(ptr,uid);cpu.u32(ptr+4,id);ptr+=8;
        }
        raw(buffer,size);
      }else{
        const byte=this.allocate(4);
        let count:number;
        try{count=readHeader(()=>{raw(byte,1);return cpu.read(byte,1)[0];},this.leave);}
        finally{this.free(byte);}
        if(count>maxEntries)this.leave(-40);
        const next=new Map<number,number>();
        if(count){
          buffer=this.allocate(count*8);
          raw(buffer,count*8);
          for(let i=0;i<count;i++){
            const ptr=buffer+8*i,uid=cpu.u32(ptr),id=cpu.u32(ptr+4);
            if(!id||next.has(uid))this.leave(-20);
            next.set(uid,id);
          }
        }
        this.dictionaries.set(regs[0],next);
      }
      return 0;
    }finally{
      regs.forEach((value,i)=>cpu.reg(i,value));
      if(buffer)this.free(buffer);
    }
  }

  call(n:number){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(n===396||n===397||n===400||n===401){
      if(this.dictionaries.size>=64)this.leave(-4);
      if(!this.table){
        this.table=this.allocate(12);
        this.cpu.u32(this.table,this.virtual('estor.dll',403));
        this.cpu.u32(this.table+4,this.virtual('estor.dll',402));
        this.cpu.u32(this.table+8,this.virtual('euser.dll',2129));
      }
      const ptr=n>=400?a:this.allocate(28);
      if(this.dictionaries.has(ptr))return;
      cpu.fill(ptr,0,28);cpu.u32(ptr,this.table);
      this.dictionaries.set(ptr,new Map());
      if(n===397)this.push(ptr);
      return ptr;
    }
    const entries=this.dictionaries.get(a);
    if(!entries)return;
    switch(n){
      case 395:case 615:return this.stream(n===615,b,entries);
      case 398:case 399:{
        const id=n===399?cpu.reg(2):0;
        if(!id)entries.delete(b);
        else{
          if(entries.size>=maxEntries&&!entries.has(b))this.leave(-40);
          this.charge(8);
          entries.set(b,id);
        }
        return 0;
      }
      case 402:case 403:case 404:
        this.dictionaries.delete(a);
        if(n===402)this.free(a);
        return n===402?0:a;
      case 616:return entries.get(b)??0;
      case 617:return Number(!entries.size);
    }
  }
}
