import {setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import type {S60Link} from './linker';
import {SymbianDrives} from './drives';
import {decodeScsu,ScsuError} from './resources';

// ESTOR RFileReadStream / RFileWriteStream. Use EFSRV for every transfer so
// position, permissions, quotas and change notifications match plain RFile.
export const readWidths=new Map([[113,1],[95,2],[96,4],[97,1],[98,4],[99,8],[100,2],[101,4]]);
export const writeWidths=new Map([[160,1],[161,2],[162,4],[163,1],[164,4],[165,8],[166,2],[167,4]]);

// RWriteStream::WriteReal32L takes an aligned double in r2:r3. The
// corresponding read returns the stored single-precision word in r0.
export function streamLowWord(cpu:ArmCpu,n:number){
  if(n===165)return cpu.reg(2);
  if(n!==164)return cpu.reg(1);
  const bits=new DataView(new ArrayBuffer(8));
  bits.setUint32(0,cpu.reg(2),true);bits.setUint32(4,cpu.reg(3),true);
  bits.setFloat32(0,bits.getFloat64(0,true),true);
  return bits.getUint32(0,true);
}

// SymbianSource persistentstorage/store, USTRM/US_FUNC.CPP and US_UTL.CPP.
// TDesHeader encodes (UTF-16 units << 1) | is8Bit as a TCardinality.
export function header(value:number){
  return value<128?[value<<1]:value<16384?[(value<<2)|1,value>>>6]:
    [(value<<3)|3,value>>>5,value>>>13,value>>>21];
}

export function readHeader(byte:()=>number,leave:(error:number)=>never){
  const b=byte();
  if(!(b&1))return b>>>1;
  if(!(b&2))return (b>>>2)|(byte()<<6);
  if(!(b&4))return (b>>>3)|(byte()<<5)|(byte()<<13)|(byte()<<21);
  leave(-20); // KErrCorrupt
}

// File and dictionary streams use identical SCSU descriptor records.
export function externalizeText(cpu:ArmCpu,des:Descriptors,address:number,leave:(error:number)=>never,
                                reserve:(size:number)=>Uint8Array){
  if((cpu.u32(address)&0x0fffffff)>SymbianDrives.maxFileSize)leave(-40);
  const text=des.read16(address),prefix=header(text.length<<1);
  // SCSU single-byte mode: keep the initial Latin-1 window and quote
  // other UTF-16 units individually, including surrogate pairs.
  const direct=(c:number)=>c===0||c===9||c===10||c===13||(c>=32&&c<=255);
  let length=prefix.length+text.length;
  for(let i=0;i<text.length;i++)if(!direct(text.charCodeAt(i)))length+=2;
  if(length>SymbianDrives.maxFileSize)leave(-40);
  const output=reserve(length);
  output.set(prefix);
  let pos=prefix.length;
  for(let i=0;i<text.length;i++){
    const c=text.charCodeAt(i);
    if(!direct(c)){output[pos++]=0x0e;output[pos++]=c>>>8;}
    output[pos++]=c;
  }
  return length;
}

export function internalizeText(cpu:ArmCpu,des:Descriptors,address:number,leave:(error:number)=>never,
                                next:()=>number|undefined){
  if((cpu.u32(address)>>>28)<2)throw Error('Symbian 描述符只读');
  des.source(address,2);
  des.write16(address,readStreamText(cpu.u32(address+4),leave,next));
}

// HBufC16::NewL/LC reads the same header as InternalizeL. Check the
// supplied ceiling before consuming the body or allocating guest memory.
export function readStreamText(max:number,leave:(error:number)=>never,next:()=>number|undefined){
  if((max|0)<0)leave(-6);
  const byte=()=>next()??leave(-25);
  const h=readHeader(byte,leave),length=h>>>1;
  if(length>max)leave(-9);
  if(length>SymbianDrives.maxFileSize)leave(-40);
  let text='';
  const chunk:number[]=[];
  const emit=(unit:number)=>{
    if(text.length+chunk.length>=length)leave(-20);
    chunk.push(unit);
    if(chunk.length===4096){text+=String.fromCharCode(...chunk);chunk.length=0;}
  };
  if(h&1){
    for(let i=0;i<length;i++)emit(byte());
  }else{
    try{decodeScsu(()=>text.length+chunk.length<length?byte():undefined,emit);}
    catch(e){if(e instanceof ScsuError)leave(-20);throw e;}
    if(text.length+chunk.length!==length)leave(-20);
  }
  return text+String.fromCharCode(...chunk);
}

// SymbianSource S32BUF.H, S32FILE.H and UFILE/UF_BUF.CPP. RFileBuf's
// TStreamBuf base is a vptr plus four area pointers. File() and Detach()
// are inline, so place the real RFile and both marks in guest memory.
// Transfers are synchronous, with no speculative read-ahead or dirty cache.
const fileOffset=28,readMark=36,writeMark=40,extent=44,bufferSize=52;
interface FileStream {
  owner:number;
  buffer:number;
  file:number;
  scratch:number;
  // A standalone RFileBuf permits both operations with independent marks.
  writing:boolean|undefined;
}

export class FileStreams {
  private readonly opened=new Map<number,FileStream>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly fs:FileServer,
              private readonly alloc:(n:number)=>number,private readonly free:(p:number)=>void,
              private readonly leave:(error:number)=>never,private readonly virtual:S60Link['virtual']){}

  private check(error:number){
    if(error<0)this.leave(error);
    return error;
  }

  private reset(buffer:number){
    // No pending transfers. Preserve both marks, buffer size and attachment.
    this.cpu.fill(buffer+4,0,20);
    this.cpu.u32(buffer+48,0);
  }

  private open(n:number,owner:number,b:number,c:number){
    const {cpu,fs}=this;
    const writing=n>=515?undefined:n>=374;
    const buffer=owner+(writing===undefined?0:writing?8:4),file=buffer+fileOffset;
    const attach=n===519||n>=333&&n<=335||n===376||n===379||n===380;
    const constructor=n===334||n===335||n===379||n===380;
    if(this.opened.has(owner))return attach?this.leave(-14):-14;
    if(this.opened.size>=64)return attach?this.leave(-4):-4;
    cpu.range(owner,buffer-owner+bufferSize);
    if(attach){
      this.check(fs.call(96,b)!);
      if((c|0)<0||b<buffer+bufferSize&&b+8>owner)this.leave(-6);
    }
    // 20 bytes for a descriptor and scalar and 11 MStreamBuf/TStreamBuf slots.
    const scratch=this.alloc(64);
    if(!scratch)this.leave(-4);
    try{
      for(let i=0;i<11;i++)cpu.u32(scratch+20+i*4,this.virtual('RFileBuf',i));
      cpu.fill(file,0,8);
      if(attach){
        cpu.write(file,cpu.read(b,8));
        cpu.fill(b,0,8);
      }else{
        const op=n===377||n===520?105:n===378||n===524?108:93;
        const result=fs.call(op,file,b,c)!;
        if(result!==0){
          if(owner!==buffer)cpu.u32(owner,0);
          return result;
        }
      }
      this.reset(buffer);
      cpu.u32(buffer,scratch+20);
      if(constructor)cpu.u32(buffer+24,16384);
      cpu.u32(buffer+readMark,attach?c:0);
      cpu.u32(buffer+writeMark,attach?c:0);
      cpu.u32(buffer+extent,-1);
      if(owner!==buffer)cpu.u32(owner,buffer);
      if(constructor&&writing)cpu.u32(owner+4,0);
      this.opened.set(owner,{owner,buffer,file,scratch,writing});
      return constructor?owner:0;
    }finally{if(!this.opened.has(owner))this.free(scratch);}
  }

  private findBuffer(address:number){
    for(const stream of this.opened.values())if(stream.buffer===address)return stream;
  }

  close(address:number){
    const stream=this.opened.get(address)??this.findBuffer(address);
    if(!stream)return;
    this.opened.delete(stream.owner);
    this.fs.call(300,stream.file);
    this.free(stream.scratch);
    this.cpu.u32(stream.buffer,0);
    if(stream.owner!==stream.buffer)this.cpu.u32(stream.owner,0);
  }

  private seek(stream:FileStream,mark:number,origin:number,delta:number){
    const {cpu,fs}=this,{file,buffer,scratch,writing}=stream;
    if(origin>2||mark>3||origin===1&&(mark===0||mark===3)||
       mark&&writing!==undefined&&mark!==(writing?2:1))this.leave(-6);
    this.check(fs.call(264,file,scratch)!);
    const size=cpu.u32(scratch);
    const base=origin===0?0:origin===2?size:cpu.u32(buffer+(mark===1?readMark:writeMark));
    const requested=base+(delta|0),pos=Math.max(0,Math.min(requested,size));
    if(mark&1)cpu.u32(buffer+readMark,pos);
    if(mark&2)cpu.u32(buffer+writeMark,pos);
    if(requested!==pos)this.leave(-25);
    return pos;
  }

  private raw(stream:FileStream,write:boolean,ptr:number,length:number){
    const {cpu,fs}=this,{file,buffer,scratch}=stream;
    if(length>0x0fffffff)this.leave(-6);
    if(!length)return 0;
    cpu.range(ptr,length);
    const mark=buffer+(write?writeMark:readMark);
    const offset=cpu.u32(mark);
    if(write){
      cpu.u32(scratch,0x10000000|length);
      cpu.u32(scratch+4,ptr);
      this.check(fs.call(101,file,offset,scratch)!);
    }else{
      cpu.u32(scratch,0x20000000);
      cpu.u32(scratch+4,length);
      cpu.u32(scratch+8,ptr);
      this.check(fs.call(259,file,offset,scratch)!);
      length=cpu.u32(scratch)&0x0fffffff;
    }
    cpu.u32(mark,offset+length);
    return length;
  }

  buffer(slot:number){
    const {cpu,fs,des}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    const stream=this.findBuffer(a);
    if(!stream)return;
    if(slot===0){this.close(a);return 0;}
    if(slot===1)return this.check(fs.call(96,stream.file)!);
    if(slot===8)return this.seek(stream,b,c,d);
    if(slot===2||slot===5){
      const n=this.raw(stream,slot===5,b,c);
      return slot===2?n:0;
    }
    if(slot===3||slot===6){
      cpu.range(d,8);
      const {ptr,length}=des.source(b,1);
      if(slot===3&&(cpu.u32(b)>>>28)<2)throw Error('Symbian 描述符只读');
      if(c>(slot===3?cpu.u32(b+4):length))this.leave(-9);
      const count=this.raw(stream,slot===6,ptr,c);
      if(slot===3)des.setLength8(b,count);
      setRequestStatus(cpu,d,0);
      return c;
    }
  }

  private externalize(address:number,stream:FileStream){
    const {cpu,des}=this;
    let ptr=0;
    try{
      const length=externalizeText(cpu,des,address,this.leave,size=>{
        ptr=this.alloc(size);
        return cpu.read(ptr,size);
      });
      cpu.markWritten(ptr,length);
      this.raw(stream,true,ptr,length);
      return 0;
    }finally{if(ptr)this.free(ptr);}
  }

  readHeapText(address:number,max:number){
    const stream=this.opened.get(address);
    if(!stream||stream.writing!==false)return;
    let text:string|undefined;
    this.consume(stream,next=>{text=readStreamText(max,this.leave,next);});
    return text;
  }

  private consume(stream:FileStream,read:(next:()=>number|undefined)=>void){
    const {cpu,fs}=this,{file,buffer,scratch}=stream;
    cpu.u32(scratch,cpu.u32(buffer+readMark));
    this.check(fs.call(263,file,1,scratch)!);
    try{
      return this.check(fs.readStream(file,read));
    }finally{
      cpu.u32(scratch,0);
      if(fs.call(263,file,2,scratch)===0)cpu.u32(buffer+readMark,cpu.u32(scratch));
    }
  }

  call(n:number,push:(ptr:number)=>void):number|undefined{
    const {cpu,des,fs}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n>=531&&n<=534){
      if(this.opened.has(a))this.close(a);
      cpu.fill(a,0,bufferSize);cpu.u32(a+24,n&1?b:16384);
      return a;
    }
    if(n===518){this.reset(a);return 0;}
    if(n===66&&!this.findBuffer(a))return;
    if(n===66||n===517||n===529){this.close(a);return 0;}
    if(n===67){if(!this.findBuffer(a))return;push(a);return 0;}
    if(n===70){const stream=this.findBuffer(a);return stream&&fs.call(96,stream.file);}
    if(n>=332&&n<=335||n===374||n>=376&&n<=380||n===515||n===519||n===520||n===524)
      return this.open(n,a,b,c);
    if(n===521||n===522)return this.buffer(n-519);
    if(n===523)return this.buffer(8);
    if(n===525)return this.buffer(1);
    if(n===526||n===527)return this.buffer(n-521);
    if(n===528){
      const stream=this.findBuffer(a);
      if(!stream)return;
      this.check(fs.call(109,stream.file,b)!);
      cpu.u32(a+writeMark,Math.min(b,cpu.u32(a+writeMark)));
      cpu.u32(a+extent,b);
      return 0;
    }
    const owner=n===7||n===13?b:a;
    const stream=this.opened.get(owner);
    // USTRM/US_STRM.CPP: CommitL after Close has a null sink.
    if(n===178&&!stream&&a&&!cpu.u32(a))return 0;
    if(n===112||n===168||n===179){
      if(!stream&&cpu.u32(a))return;
      this.close(a);return 0;
    }
    if(!stream||stream.writing===undefined)return;
    const {writing,scratch}=stream;
    const scalar=scratch+12;
    if(writing){
      if(n===7)return this.externalize(a,stream);
      if(n===169){push(a);return 0;}
      if(n===178)return this.check(fs.call(96,stream.file)!);
      const width=writeWidths.get(n);
      if(width){
        cpu.u32(scalar,streamLowWord(cpu,n));
        if(width===8)cpu.u32(scalar+4,cpu.reg(3));
        this.raw(stream,true,scalar,width);
        return 0;
      }
      if(n===170||n===171||n===174||n===175||n===176||n===177){
        const unit=n===171||n>=176?2:1;
        const input=n<=171?{ptr:b,length:c}:des.source(b,unit);
        const count=n===174||n===176?input.length:c;
        if(count>input.length)this.leave(-6);
        this.raw(stream,true,input.ptr,count*unit);
        return 0;
      }
      return;
    }
    if(n===13)return this.consume(stream,next=>internalizeText(cpu,des,a,this.leave,next));
    if(n===102){push(a);return 0;}
    const width=readWidths.get(n);
    if(width){
      if(this.raw(stream,false,scalar,width)!==width)this.leave(-25);
      if(width===8){cpu.reg(1,cpu.u32(scalar+4));return cpu.u32(scalar);}
      const shift=(4-width)*8;
      return n===113||n===95||n===96?cpu.u32(scalar)<<shift>>shift:cpu.u32(scalar)<<shift>>>shift;
    }
    if(n===111){
      if((b|0)<0)this.leave(-6);
      this.seek(stream,1,1,b);return 0;
    }
    if(n===103||n===104||n===105||n===107||n===108||n===110){
      const unit=n===104||n>=108?2:1;
      const count=n===105||n===108?cpu.u32(b+4):c;
      if((count|0)<0)this.leave(-6);
      const pointer=n<=104;
      if(!pointer&&count>cpu.u32(b+4))this.leave(-9);
      const ptr=pointer?b:des.source(b,unit).ptr;
      if(!pointer&&(cpu.u32(b)>>>28)<2)throw Error('Symbian 描述符只读');
      const actual=this.raw(stream,false,ptr,count*unit);
      if(!pointer){
        if(unit===2)des.setLength16(b,actual>>>1);
        else des.setLength8(b,actual);
      }
      if(actual!==count*unit)this.leave(-25);
      return 0;
    }
  }
}
