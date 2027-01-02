// Symbian EABI descriptor layouts and ordinals: kernel/eka/include/e32des*.h,
// kernel/eka/eabi/euseru.def (SymbianSource/oss.FCL.sf.os.kernelhwsrv).
import type {ArmCpu} from '../handset/arm';
import {characterCall,foldedChar,mappedChar} from './characters';

type Width=1|2;
const lengthMask=0x0fffffff;
const enum Kind {BufC, PtrC, Ptr, Buf, BufCPtr}

function checkLength(n:number,max=lengthMask){
  if(!Number.isInteger(n) || n<0 || n>max)throw Error('Symbian 描述符长度超限');
}

// TChar::IsSpace includes Unicode separators and the five ASCII controls,
// unlike JS trim(), which also discards a leading U+FEFF.
function isSpace(code:number){
  return code===32 || (code>=9 && code<=13) || (code>=160 && /\p{Z}/u.test(String.fromCharCode(code)));
}

// Keep offsets in the original code units. The 8-bit folding table also
// maps NBSP and accented Latin letters to their unaccented equivalents.
function fold(text:string){
  return text.replace(/[\u00a0\u00c0-\u00ff\u0130]/g,c=>c==='\u00a0'?' ':c.normalize('NFD')[0]).toLowerCase();
}

function compareFolded(left:string,right:string){
  const a=fold(left),b=fold(right);
  return a===b?0:a<b?-1:1;
}

// euser/us_func.cpp, include/collate.h. Default locale only. Use a fixed
// locale so sorting does not depend on the host's current UI language.
const collators=new Map<number,Intl.Collator>();
function compareCollated(left:string,right:string,level=3,method=0){
  if(method||level>3)return;
  if(left===right)return 0;
  let collator=collators.get(level);
  if(!collator){
    collator=new Intl.Collator('en',{caseFirst:'lower',ignorePunctuation:level<3,
      sensitivity:level===0?'base':level===1?'accent':'variant'});
    collators.set(level,collator);
  }
  const order=collator.compare(left,right);
  if(order||level<3)return order;
  const a=left.normalize('NFC'),b=right.normalize('NFC');
  return a===b?0:a<b?-1:1;
}

// TDesC16::FindC uses accent-sensitive, case-insensitive matching by
// default. MatchC uses primary strength. Keep the returned offsets in the
// source descriptor, even if a combining mark disappeared from a key.
function collationKey(text:string,level:number){
  if(level===0)return text.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
  return level===1?text.normalize('NFC').toLowerCase():text.normalize('NFC');
}
function originalOffset(source:string,key:string,level:number,index:number){
  if(index<=0||source===key||(!/\p{M}|\u0130/u.test(source)&&source.length===key.length))return index;
  let offset=0;
  for(const cluster of source.matchAll(/.\p{M}*/gsu)){
    const end=offset+collationKey(cluster[0],level).length;
    if(end>index)return cluster.index!+Math.min(index-offset,cluster[0].length-1);
    offset=end;
  }
  return source.length;
}

export class Descriptors {
  constructor(private readonly cpu:ArmCpu){}

  // Host-side scans and copies do not consume ARM instructions. Bound them
  // over the lifetime of one launch just like the process memory services.
  private remaining=64*1024*1024;
  get remainingBytes(){return this.remaining;}
  charge(n:number){
    if(!Number.isSafeInteger(n)||n<0||n>this.remaining)throw Error('Symbian 描述符操作超过预算');
    this.remaining-=n;
  }

  private range(ptr:number,n:number,width:Width){
    checkLength(n);
    if(width===2 && ptr%2)throw Error('Symbian 16 位描述符未对齐');
    if(n)this.cpu.range(ptr,n*width);
  }

  private info(addr:number,width:Width,mutable=false){
    const cpu=this.cpu, header=cpu.u32(addr), kind=header>>>28, length=header&lengthMask;
    if(kind>Kind.BufCPtr)throw Error('Symbian 描述符类型无效');
    if(mutable && kind<Kind.Ptr)throw Error('Symbian 描述符只读');
    const capacity=kind>=Kind.Ptr?cpu.u32(addr+4):length;
    checkLength(length,capacity);
    let ptr=addr+4;
    switch(kind){
      case Kind.PtrC: ptr=cpu.u32(addr+4);break;
      case Kind.Ptr: ptr=cpu.u32(addr+8);break;
      case Kind.Buf: ptr=addr+8;break;
      case Kind.BufCPtr:
        ptr=cpu.u32(addr+8)+4;
        if(cpu.u32(ptr-4)>>>28)throw Error('Symbian 间接描述符类型无效');
        break;
    }
    this.range(ptr,capacity,width);
    return {addr,kind,length,ptr,capacity};
  }

  private stringLength(ptr:number,width:Width,limit?:number){
    if(limit===0)return 0;
    this.range(ptr,1,width);
    const data=this.cpu.bytes, start=this.cpu.range(ptr);
    const end=Math.min(start+this.remaining,data.length,start+(limit??Infinity)*width);
    for(let i=start;i+width<=end;i+=width){
      if(data[i]===0 && (width===1 || data[i+1]===0)){
        this.charge(i+width-start);
        return (i-start)/width;
      }
    }
    this.charge(end-start);
    if(limit!==undefined&&end-start===limit*width)return limit;
    throw Error('Symbian 字符串缺少结束符');
  }

  private units(ptr:number,width:Width,length:number){
    const bytes=this.cpu.read(ptr,length*width);
    return width===1?bytes:new Uint16Array(bytes.buffer,bytes.byteOffset,length);
  }

  // Use code units for both 8-bit data and UTF-16. Preserve NUL, BOM and
  // unpaired surrogates, including when a TPtrC cuts through a pair.
  private text(ptr:number,width:Width,length=this.stringLength(ptr,width)){
    this.range(ptr,length,width);
    if(!length)return '';
    this.charge(length*width);
    const units=this.units(ptr,width,length);
    let result='';
    for(let i=0;i<length;i+=4096)result+=String.fromCharCode(...units.subarray(i,i+4096));
    return result;
  }

  private read(addr:number,width:Width){
    const {ptr,length}=this.info(addr,width);
    return this.text(ptr,width,length);
  }

  // Parsers commonly call Mid().Find(delimiter) for each field. Inspect
  // only the units up to the match, charging repeated prefix comparisons
  // as well. Keep the engine's string search for long patterns.
  private find(addr:number,width:Width,ptr:number,length:number){
    const source=this.info(addr,width);
    this.range(ptr,length,width);
    if(!length)return 0;
    if(length>source.length)return -1;
    if(length>16)return this.text(source.ptr,width,source.length).indexOf(this.text(ptr,width,length));
    this.charge(length*width);
    const input=this.units(source.ptr,width,source.length),needle=this.units(ptr,width,length);
    let offset=0;
    while(offset<=source.length-length){
      const end=Math.min(offset+Math.floor(this.remaining/width),source.length-length+1);
      if(end<=offset)throw Error('Symbian 描述符操作超过预算');
      const match=input.subarray(offset,end).indexOf(needle[0]);
      this.charge((match<0?end-offset:match+1)*width);
      if(match<0){offset=end;continue;}
      offset+=match;
      let i=1;
      for(;i<length;i++){
        this.charge(width);
        if(input[offset+i]!==needle[i])break;
      }
      if(i===length)return offset;
      offset++;
    }
    return -1;
  }

  // TDesC::Compare operates on unsigned code units. A resource lookup
  // can compare the same name thousands of times. Avoid constructing JS
  // strings, but still validate and charge both complete descriptors.
  private compare(a:number,b:number,width:Width){
    const x=this.info(a,width),y=this.info(b,width);
    this.charge((x.length+y.length)*width);
    const n=Math.min(x.length,y.length);
    if(n&&x.ptr!==y.ptr){
      const left=this.units(x.ptr,width,n),right=this.units(y.ptr,width,n);
      for(let i=0;i<n;i++)if(left[i]!==right[i])return left[i]<right[i]?-1:1;
    }
    return Math.sign(x.length-y.length);
  }

  private setLength(d:ReturnType<Descriptors['info']>,n:number){
    checkLength(n,d.capacity);
    this.cpu.u32(d.addr,(d.kind<<28)|n);
    if(d.kind===Kind.BufCPtr)this.cpu.u32(d.ptr-4,n);
  }

  private put(ptr:number,width:Width,text:string){
    if(!text.length)return;
    this.charge(text.length*width);
    const bytes=this.cpu.read(ptr,width*text.length);
    if(width===1){
      // TDes8::Copy/Append(TDesC16) substitute byte 1 for values above 255.
      for(let i=0;i<text.length;i++){
        const unit=text.charCodeAt(i);
        bytes[i]=unit<=255?unit:1;
      }
    }else{
      const units=new Uint16Array(bytes.buffer,bytes.byteOffset,text.length);
      for(let i=0;i<text.length;i++)units[i]=text.charCodeAt(i);
    }
    this.cpu.markWritten(ptr,bytes.length);
  }

  private write(addr:number,width:Width,text:string,append=false){
    const d=this.info(addr,width,true), start=append?d.length:0;
    checkLength(start+text.length,d.capacity);
    this.put(d.ptr+start*width,width,text);
    this.setLength(d,start+text.length);
    return addr;
  }

  private trim(addr:number,w:Width,mode:'left'|'right'|'both'|'all'){
    const dst=this.info(addr,w,true);
    if(!dst.length)return addr;
    this.charge(w*dst.length);
    const bytes=this.cpu.read(dst.ptr,w*dst.length);
    const units=w===1?bytes:new Uint16Array(bytes.buffer,bytes.byteOffset,dst.length);
    let start=0,end=dst.length;
    if(mode!=='right')while(start<end&&isSpace(units[start]))start++;
    if(mode!=='left')while(start<end&&isSpace(units[end-1]))end--;
    let length=end-start;
    if(mode==='all'){
      // TrimAll preserves the first character of each inner run of whitespace.
      length=0;
      let space=false;
      for(let i=start;i<end;i++){
        const current=isSpace(units[i]);
        if(!space||!current)units[length++]=units[i];
        space=current;
      }
    }else if(start)units.copyWithin(0,start,end);
    if(start||mode==='all')this.cpu.markWritten(dst.ptr,length*w);
    this.setLength(dst,length);
    return addr;
  }

  private buf(addr:number,width:Width,capacity:number,length=0,text?:string){
    checkLength(length,capacity);
    this.cpu.range(addr,8);
    this.range(addr+8,capacity,width);
    this.cpu.u32(addr,(Kind.Buf<<28)|length);
    this.cpu.u32(addr+4,capacity);
    if(text!==undefined)this.put(addr+8,width,text);
    return addr;
  }

  private bufC(addr:number,width:Width,capacity:number,text:string){
    checkLength(text.length,capacity);
    this.cpu.range(addr,4);
    this.range(addr+4,capacity,width);
    this.cpu.u32(addr,text.length);
    this.put(addr+4,width,text);
    return addr;
  }

  // HBufC stores no max length. The caller supplies the actual heap cell
  // size, including the 4-byte header and excluding allocator metadata.
  assignHeap(n:number,addr:number,source:number,cellSize:number){
    const w=n<1000?1:2;
    const capacity=Math.floor((cellSize-4)/w);
    checkLength(capacity);
    const text=n===900||n===1125?this.text(source,w):this.read(source,w);
    return this.bufC(addr,w,capacity,text);
  }

  // EGUL GULUTIL.CPP TextUtils::ColumnText returns a borrowed TPtrC16,
  // including empty inner fields but excluding a final trailing separator.
  columnText(out:number,column:number,source:number,separator:number){
    this.ptrC(out,2,0,0);
    if(!source||column<0)return -1;
    const {ptr,length}=this.info(source,2);
    if(!length)return -1;
    this.charge(length*2);
    const units=this.units(ptr,2,length);
    for(let start=0;start<length;){
      const next=units.indexOf(separator,start);
      const end=next<0?length:next;
      if(column--===0){
        this.ptrC(out,2,ptr+start*2,end-start);
        return 0;
      }
      start=end+1;
    }
    return -1;
  }

  private ptrC(addr:number,width:Width,ptr:number,length:number){
    this.cpu.range(addr,8);
    this.range(ptr,length,width);
    this.cpu.u32(addr,(Kind.PtrC<<28)|length);
    this.cpu.u32(addr+4,ptr);
    return addr;
  }

  private ptr(addr:number,width:Width,ptr:number,capacity:number,length=0,indirect=false){
    this.cpu.range(addr,12);
    this.range(indirect?ptr+4:ptr,capacity,width);
    checkLength(length,capacity);
    this.cpu.u32(addr,((indirect?Kind.BufCPtr:Kind.Ptr)<<28)|length);
    this.cpu.u32(addr+4,capacity);
    this.cpu.u32(addr+8,ptr);
    return addr;
  }

  read16(address:number):string{return this.read(address,2);}
  read8(address:number):string{return this.read(address,1);}
  // Paths and environment strings are NUL-terminated, without a TDesC
  // header. Reject an overlong argument before making a host string.
  readCString(address:number,width:Width,limit:number){
    checkLength(limit);
    const size=this.stringLength(address,width,limit+1);
    if(size<=limit)return this.text(address,width,size);
  }
  readKey(address:number,width:Width,folded:boolean,length?:number){
    const text=length===undefined?this.read(address,width):this.text(address,width,length);
    return folded?fold(text):text;
  }
  source(address:number,width:Width){
    const {ptr,length}=this.info(address,width);
    return {ptr,length};
  }
  // Commit a complete binary result without converting it to a JS string
  // or exposing partially decoded data on overflow.
  writeBytes(address:number,chunks:Uint8Array[]){
    const dst=this.info(address,1,true),length=chunks.reduce((n,b)=>n+b.length,0);
    if(length>dst.capacity)return false;
    this.charge(length);
    let ptr=dst.ptr;
    for(const chunk of chunks){this.cpu.write(ptr,chunk);ptr+=chunk.length;}
    this.setLength(dst,length);
    return true;
  }
  // ESTLIB sprintf, integer and byte-string arguments. Unlike
  // TDes::Format, C field widths are minima and the result is NUL-terminated.
  // ESTLIB mbstowcs on the virtual phone. Only consume the input up to
  // the requested prefix, so a short conversion never reads past that prefix.
  multibyteToWide(out:number,source:number,capacity:number){
    const max=out?Math.min(capacity,1024*1024):1024*1024;
    let length=0,offset=0;
    const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
    while(length<max){
      const first=this.cpu.read(source+offset,1)[0];
      const n=first<128?1:first<0xc2?0:first<0xe0?2:first<0xf0?3:first<0xf5?4:0;
      if(!n)return -1;
      this.charge(n);
      let char=String.fromCharCode(first);
      if(n>1){
        const data=this.cpu.read(source+offset,n);
        try{char=decoder.decode(data);}catch{return -1;}
      }
      if(length+char.length>max)break;
      if(out)this.put(out+length*2,2,char);
      if(!first)return length;
      offset+=n;length+=char.length;
    }
    if(!out||capacity>max)throw Error('S60 宽字符串转换超过预算');
    return length;
  }

  sprintf(out:number,format:number,limit?:number,list?:number){
    const result=this.formatC(format,list!==undefined?0:limit===undefined?2:3,list);
    if(limit!==0){
      const output=limit===undefined?result:result.slice(0,limit-1);
      this.cpu.range(out,output.length+1);
      this.put(out,1,output+'\0');
    }
    return result.length;
  }
  formatC(format:number,firstArg:number,list?:number){
    const template=this.readCString(format,1,65536);
    if(template===undefined)throw Error('S60 sprintf 模板过长');
    if(list!==undefined&&list%4)throw Error('S60 va_list 参数未对齐');
    let pos=0,arg=firstArg,result='';
    const next=()=>list===undefined?this.cpu.argument(arg++):this.cpu.u32(list+4*arg++);
    while(pos<template.length){
      const start=template.indexOf('%',pos);
      if(start<0){result+=template.slice(pos);break;}
      result+=template.slice(pos,start);
      pos=start+1;
      if(template[pos]==='%'){result+='%';pos++;continue;}
      if(arg>=66)throw Error('S60 sprintf 参数过多');
      const match=/^([ +0-]*)(\d{0,5})(l{0,2})([cdiusxX])/.exec(template.slice(pos,pos+16));
      if(!match||/l[cs]$/.test(match[0]))throw Error('S60 sprintf 格式不支持');
      pos+=match[0].length;
      const [,flags,width,length,type]=match;
      let value:string;
      if(length==='ll'){
        // AAPCS aligns 64-bit arguments to even register/stack pairs.
        arg+=(arg+((list??0)>>>2))&1;
        const low=next(),high=next();
        const v=BigInt(low)|(BigInt(high)<<32n);
        value=type==='x'||type==='X'?v.toString(16):String(type==='u'?v:BigInt.asIntN(64,v));
      }else{
        const word=next();
        if(type==='s'){
          const text=this.readCString(word,1,1024*1024-result.length);
          if(text===undefined)throw Error('S60 sprintf 输出过长');
          value=text;
        }else value=type==='c'?String.fromCharCode(word&255):
          type==='x'||type==='X'?word.toString(16):String(type==='u'?word:word|0);
      }
      if(type==='X')value=value.toUpperCase();
      // A leading blank occupies the sign slot. '+' wins over space,
      // '-' wins over zero and only signed decimal fields get a sign.
      if((type==='d'||type==='i')&&!value.startsWith('-')){
        if(flags.includes('+'))value='+'+value;
        else if(flags.includes(' '))value=' '+value;
      }
      if(result.length+Math.max(value.length,Number(width))>1024*1024)throw Error('S60 sprintf 输出过长');
      // Width padding costs host memory even for snprintf(..., 0, ...).
      this.charge(Math.max(value.length,Number(width)));
      if(flags.includes('-'))result+=value.padEnd(Number(width),' ');
      else if(flags.includes('0')&&type!=='s'&&type!=='c'){
        const prefix=/^[ +\-]/.test(value)?1:0;
        result+=value.slice(0,prefix)+value.slice(prefix).padStart(Number(width)-prefix,'0');
      }else result+=value.padStart(Number(width),' ');
    }
    if(result.length>1024*1024)throw Error('S60 sprintf 输出过长');
    return result;
  }
  // ESTLIB strstr, strchr and strrchr return a pointer into the original
  // byte string. Embedded NULs terminate both operands.
  findString(src:number,value:number,mode:'substring'|'first'|'last'){
    const needle=mode==='substring'?this.text(value,1):String.fromCharCode(value&255);
    if(!needle)return src;
    const text=this.text(src,1);
    const index=needle==='\0'?text.length:mode==='last'?text.lastIndexOf(needle):text.indexOf(needle);
    return index<0?0:src+index;
  }

  compareStrings(a:number,b:number,width:Width){
    const left=this.text(a,width),right=this.text(b,width);
    return left===right?0:left<right?-1:1;
  }
  copyString(a:number,b:number,w:Width,append=false,limit?:number){
    this.range(a,1,w);
    const end=append?this.stringLength(a,w):0;
    this.put(a+end*w,w,this.text(b,w,this.stringLength(b,w,limit))+'\0');
    return a;
  }
  copyPadded(a:number,b:number,count:number){
    if(!count)return a;
    this.cpu.range(a,count);
    const length=this.stringLength(b,1,count);
    this.charge(count);
    if(length)this.cpu.write(a,this.cpu.read(b,length));
    if(length<count)this.cpu.fill(a+length,0,count-length);
    return a;
  }
  write16(address:number,text:string):void{this.write(address,2,text);}
  write8(address:number,text:string):void{this.write(address,1,text);}
  setLength16(address:number,length:number):void{this.setLength(this.info(address,2,true),length);}
  setLength8(address:number,length:number):void{this.setLength(this.info(address,1,true),length);}
  capacity8(address:number){return this.info(address,1,true).capacity;}
  initBuf16(address:number,capacity:number):void{this.buf(address,2,capacity);}
  initBuf8(address:number,capacity:number):void{this.buf(address,1,capacity);}

  // CHARCONV returns the number of unconsumed input bytes or UTF-16 units.
  singleByte(out:number,input:number,encode:boolean,codec:'ascii'|'latin1'|'cp1252',
             unconvertible?:number,first?:number){
    const width=encode?1:2,dst=this.info(out,width,true),src=this.info(input,encode?2:1);
    const end=Math.min(src.length,dst.capacity);
    const text=this.text(src.ptr,encode?2:1,end);
    let errors=0,offset=-1;
    // WHATWG maps Latin-1 to Windows-1252, but Symbian keeps them distinct.
    const cp='€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ';
    const value=text.replace(/[^\x00-\x7f]/g,(ch:string,i:number)=>{
      const code=ch.charCodeAt(0);
      if(codec==='cp1252'){
        if(!encode)return code<160?cp[code-128]:ch;
        if(code>=160&&code<=255)return ch;
        const index=cp.indexOf(ch);
        if(index>=0)return String.fromCharCode(128+index);
      }
      if(codec==='latin1'&&code<=255)return ch;
      if(!errors++)offset=i;
      return encode?'?':'\ufffd';
    });
    this.write(out,width,value);
    if(unconvertible!==undefined)this.cpu.u32(unconvertible,errors);
    if(first!==undefined)this.cpu.u32(first,offset);
    return src.length-end;
  }

  ascii(out:number,input:number,encode:boolean,unconvertible?:number){
    return this.singleByte(out,input,encode,'ascii',unconvertible);
  }

  // Do not split a multibyte sequence or a surrogate pair at the output limit.
  fromUtf8(out:number,input:number){
    const dst=this.info(out,2,true),src=this.info(input,1);
    const data=src.length?this.cpu.read(src.ptr,src.length):new Uint8Array();
    this.charge(Math.min(src.length,3*dst.capacity));
    let end=0,units=0;
    while(end<data.length&&units<dst.capacity){
      const first=data[end];
      const size=first<128?1:first<0xc2?0:first<0xe0?2:first<0xf0?3:first<0xf5?4:0;
      if(!size)return -20;
      if(end+size>data.length){
        if(!end)return -20; // KErrCorrupt
        break;
      }
      units+=size===4?2:1;
      if(units>dst.capacity)break;
      end+=size;
    }
    let value:string;
    try{value=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data.subarray(0,end));}
    catch{return -20;}
    this.write16(out,value);
    return src.length-end;
  }

  toUtf8(out:number,input:number,unconvertible?:number,first?:number){
    const dst=this.info(out,1,true),text=this.read16(input);
    this.charge(Math.min(dst.capacity,text.length*3));
    const data=dst.capacity?this.cpu.read(dst.ptr,dst.capacity):new Uint8Array();
    const {read,written}=new TextEncoder().encodeInto(text,data);
    if(written)this.cpu.markWritten(dst.ptr,written);
    this.setLength(dst,written);
    if(unconvertible!==undefined){
      // All Unicode scalars are representable in UTF-8. Count lone
      // surrogates replaced by encodeInto, excluding any unread suffix.
      let errors=0,offset=-1;
      for(let i=0;i<read;i++){
        const point=text.codePointAt(i)!;
        if(point>0xffff)i++;
        else if(point>=0xd800&&point<=0xdfff){if(!errors++)offset=i;}
      }
      this.cpu.u32(unconvertible,errors);
      if(first!==undefined)this.cpu.u32(first,offset);
    }
    return text.length-read;
  }

  // EUSER Format and AppendFormat. TRefByValue<const TDesC> occupies r1,
  // then arguments follow in r2, r3, [sp], ... with TReal aligned to 8.
  // Symbian fields normally have an exact width and truncate on the right.
  private format(addr:number,w:Width,fmt:number,append:boolean,list?:number,overflow=0){
    const dst=this.info(addr,w,true), source=this.info(fmt,w);
    if(source.length>65536)throw Error('Symbian Format 模板过长');
    const template=this.text(source.ptr,w,source.length);
    const limit=Math.min(dst.capacity-(append?dst.length:0),1024*1024);
    // FormatList receives a va_list by value, i.e. the address of the first
    // word in guest memory. A supplied overflow handler is only used on error.
    if(list!==undefined && list%4)throw Error('Symbian FormatList 参数未对齐');
    let index=0, directives=0, output='', pos=0;
    const next=()=>list===undefined?this.cpu.argument(2+index++):this.cpu.u32(list+4*index++);
    const pair=()=>{
      // The register sequence starts at r2. A va_list may start on an odd
      // word. Align after consuming any fill, width and precision arguments.
      index+=(((list??0)>>>2)+index)&1;
      return [next(),next()] as const;
    };
    const character=(n:number)=>String.fromCharCode(w===1?n&255:n);
    const fit=(n:number)=>{
      if(n>limit-output.length)
        throw Error(overflow?'Symbian Format 输出长度超限，尚不支持溢出回调':'Symbian Format 输出长度超限');
      return n;
    };
    while(pos<template.length){
      const percent=template.indexOf('%',pos);
      const end=percent<0?template.length:percent;
      fit(end-pos);
      output+=template.slice(pos,end);
      if(percent<0)break;
      pos=percent+1;
      if(template[pos]==='%'){
        fit(1);output+='%';pos++;continue;
      }
      if(++directives>40)throw Error('Symbian Format 转换项超过 40 个');
      let align='+', fill:string|undefined;
      if(template[pos]===' '){fill=' ';pos++;}
      else if(['-','=','+'].includes(template[pos])){
        align=template[pos++];
        if(!/[0-9]/.test(template[pos])){
          fill=template[pos++];
          if(fill==='*')fill=character(next());
        }
      }
      if(fill===undefined && template[pos]==='0'){
        fill='0';pos++;
      }
      let width:number|undefined;
      if(template[pos]==='*'){
        width=fit(next());pos++;
      }else if(/[0-9]/.test(template[pos])){
        width=0;
        do{width=fit(width*10+Number(template[pos++]));}while(/[0-9]/.test(template[pos]));
      }else if(fill==='0')throw Error('Symbian Format 缺少字段宽度');
      // EUSER us_des.cpp reads a signed TInt here, even for conversions
      // that ignore precision. -1 is KNoPrecision.
      let precision:number|undefined;
      if(template[pos]==='.'){
        pos++;
        if(template[pos]==='*'){
          precision=next()|0;
          pos++;
        }else{
          const start=pos;
          if(template[pos]==='+'||template[pos]==='-')pos++;
          if(!/[0-9]/.test(template[pos]))throw Error('Symbian Format 缺少精度值');
          do{pos++;}while(/[0-9]/.test(template[pos]));
          precision=Number(template.slice(start,pos));
        }
        if(precision< -1||precision>0x7fffffff)throw Error('Symbian Format 精度无效');
        if(precision===-1)precision=undefined;
      }
      const long=template[pos]==='l'||template[pos]==='L';
      if(long)pos++;
      const selector=template[pos++];
      let field:string;
      switch(selector){
        case 'S':case 's':{
          const value=next();
          // %S caps a descriptor. %.ns reads exactly n code units, including
          // embedded NULs, without scanning past a non-terminated buffer.
          const src=selector==='S'?this.info(value,w):{ptr:value,length:precision??this.stringLength(value,w)};
          field=this.text(src.ptr,w,fit(Math.min(src.length,precision??src.length,width??src.length)));
          break;
        }
        case 'x':case 'X':case 'o':case 'O':case 'b':case 'B':
        case 'u':case 'U':case 'd':case 'D':case 'i':case 'I':{
          const type=selector.toLowerCase(), signed=type==='d'||type==='i';
          const base=type==='x'?16:type==='o'?8:type==='b'?2:10;
          if(long){
            const [low,high]=pair();
            field=((BigInt(signed?high|0:high)<<32n)|BigInt(low)).toString(base);
          }else field=(signed?next()|0:next()).toString(base);
          if(selector==='X')field=field.toUpperCase();
          break;
        }
        case 'c':case 'C':field=character(next());break;
        case 'f':case 'e':case 'g':{
          // TRealFormat has a 32-character buffer. General format ignores
          // decimal places. The optional l/L does not change TReal's ABI.
          const flags=selector==='f'?1:selector==='e'?0x20000002:0x20000003;
          const places=precision??6;
          if(selector!=='g'&&places>32)throw Error('Symbian Format 实数精度超限');
          const result=this.realField(...pair(),flags,32,places,'.',',',1);
          if(result.status===-2)throw Error('Symbian Format 实数格式超限');
          field=result.text;
          width=Math.max(width??0,field.length);
          break;
        }
        case undefined:throw Error('Symbian Format 缺少转换符');
        default:throw Error('Symbian Format 不支持的格式 '+template.slice(percent,Math.min(pos,percent+32)));
      }
      const size=fit(width??field.length), pad=Math.max(0,size-field.length);
      const left=align==='-'?0:align==='='?Math.floor(pad/2):pad;
      const ch=fill??' ';
      output+=ch.repeat(left)+field.slice(0,size)+ch.repeat(pad-left);
    }
    // Validate the complete result before committing, including aliasing %S.
    return this.write(addr,w,output,append);
  }

  // Match is anchored at both ends. A leading '*' returns the position of
  // the first matched character. Avoid compiling guest patterns as regexps.
  private match(text:string,pattern:string){
    let i=0, j=0, retry=-1, cursor=0, first=-1;
    while(i<text.length){
      this.charge(1);
      if(pattern[j]==='*'){
        retry=++j;
        cursor=i;
      }else if(pattern[j]==='?' || pattern[j]===text[i]){
        if(first<0)first=i;
        i++;j++;
      }else if(retry>=0){
        if(first>=cursor)first=-1;
        i=++cursor;
        j=retry;
      }else return -1;
    }
    while(pattern[j]==='*')j++;
    return j===pattern.length?Math.max(0,first):-1;
  }

  // e32std.h TLex8/16 stores iNext, iBuf, iEnd, iMark. Guest inline methods
  // such as Eos() and Mark() access the last two words directly.
  private lexBounds(addr:number,w:Width){
    const start=this.cpu.u32(addr),buf=this.cpu.u32(addr+4),end=this.cpu.u32(addr+8);
    this.lexPosition(start,buf,end,w);
    this.range(buf,(end-buf)/w,w);
    return {start,buf,end};
  }
  private lexData(addr:number,w:Width){
    const {start,end}=this.lexBounds(addr,w);
    const bytes=end>start?this.cpu.read(start,end-start):new Uint8Array();
    const units=w===1?bytes:new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
    return {start,units};
  }

  private lexSkip(addr:number,w:Width,space:boolean,mark?:number){
    const {start,units}=this.lexData(addr,w);
    let i=0;
    while(i<units.length && isSpace(units[i])===space){
      this.charge(w);
      i++;
    }
    const next=start+i*w;
    if(mark!==undefined)this.cpu.u32(mark,next);
    this.cpu.u32(addr,next);
    return 0;
  }

  // euser/us_lex8.cpp and us_lex16.cpp. TLexMark is a pointer passed by
  // value. TPtrC results instead use a hidden output address before "this".
  private lexPosition(ptr:number,buf:number,end:number,w:Width){
    if(ptr<buf||ptr>end||(ptr-buf)%w)throw Error('Symbian TLex 游标或标记越界');
    return ptr;
  }

  private lexChar(addr:number,w:Width,advance:boolean){
    const {start,end}=this.lexBounds(addr,w);
    if(start===end)return 0;
    this.charge(w);
    const ch=w===1?this.cpu.read(start,1)[0]:this.cpu.u16(start);
    if(advance)this.cpu.u32(addr,start+w);
    return ch;
  }

  private lexToken(ordinal:number,a:number,b:number,c:number){
    const cpu=this.cpu,w=ordinal<1700?1:2,n=ordinal-(w===1?0:101);
    if(n===1642)return this.lexChar(a,w,false); // Peek
    if(n===1638||n===1639||n===1643){ // TokenLength, MarkedOffset, Offset
      const {start,buf,end}=this.lexBounds(a,w);
      if(n===1643)return (start-buf)/w;
      this.lexPosition(b,buf,end,w);
      return (n===1638?start-b:b-buf)/w;
    }
    const {start,buf,end}=this.lexBounds(b,w);
    // MarkedToken and RemainderFromMark have explicit and internal marks.
    const from=n===1644?start:this.lexPosition(n%2?cpu.u32(b+12):c,buf,end,w);
    const to=n===1636||n===1637?start:end;
    return this.ptrC(a,w,from,(to-from)/w);
  }

  // Normalize the otherwise identical 8- and 16-bit ordinal tables to TLex8.
  private lex(ordinal:number,a:number,b:number,c:number,d:number){
    const cpu=this.cpu,w=ordinal<900?1:2,n=ordinal-(w===1?0:206);
    switch(n){
      case 813:case 814:cpu.fill(a,0,16);return a;
      case 809:case 810:{
        const {ptr,length}=n===809?{ptr:b,length:this.stringLength(b,w)}:this.info(b,w);
        cpu.range(a,16);
        cpu.u32(a,ptr);cpu.u32(a+4,ptr);cpu.u32(a+8,ptr+w*length);cpu.u32(a+12,ptr);
        return a;
      }
      case 791:return this.lexSkip(a,w,false);
      case 792:return this.lexSkip(a,w,true,b);
      case 812:return this.lexSkip(a,w,true);
      case 811:{ // NextToken uses a temporary mark and leaves iMark intact.
        cpu.range(a,8);
        this.lexSkip(b,w,true);
        const start=cpu.u32(b);
        this.lexSkip(b,w,false);
        return this.ptrC(a,w,start,(cpu.u32(b)-start)/w);
      }
      case 793:return this.lexChar(a,w,true);
      case 789:case 790:case 794:case 795:case 808:{
        const {start,buf,end}=this.lexBounds(a,w);
        // Inc() is a no-op at EOS. Inc(TInt) checks even a one-unit move.
        if(n===795&&start===end)return 0;
        const count=n===795?1:n===808?-1:b|0;
        const next=this.lexPosition(n===790?b:start+count*w,buf,end,w);
        if(n===789)cpu.u32(c,next);
        cpu.u32(a,next);
        return 0;
      }
      case 799:case 800:case 801:case 802:
        return this.lexReal(a,w,b,n%2?46:c,n>=801);
      case 785:case 786:{ // BoundedVal(TInt64&, [TRadix,] const TInt64&)
        const p=n===785?d:c,limit=(BigInt(cpu.u32(p+4))<<32n)+BigInt(cpu.u32(p));
        return this.lexInteger(a,w,b,8,n===785?c:10,n===786,limit);
      }
      case 787:return this.lexInteger(a,w,b,4,10,true,BigInt(c));
      case 788:return this.lexInteger(a,w,b,4,c,false,BigInt(d));
      case 796:case 797:return this.lexInteger(a,w,b,8,n===796?10:c,n===796);
      case 798:case 803:return this.lexInteger(a,w,b,1,n===798?10:c,n===798);
      case 804:case 805:return this.lexInteger(a,w,b,4,n===804?10:c,n===804);
      case 806:case 807:return this.lexInteger(a,w,b,2,n===806?10:c,n===806);
    }
  }

  // Even when the destination is TInt64, the explicit radix overload
  // parses unsigned bits. Commit both output and cursor only on success.
  private lexInteger(addr:number,w:Width,dst:number,size:1|2|4|8,base:number,signed:boolean,
                     limit=(1n<<BigInt(size*8-Number(signed)))-1n){
    if(base<2||base>16)return -6;
    const {start,units}=this.lexData(addr,w);
    const negative=signed&&units[0]===45;
    const first=negative||signed&&units[0]===43?1:0;
    const radix=BigInt(base),max=limit+BigInt(negative);
    let pos=first,value=0n;
    while(pos<units.length){
      this.charge(w);
      const code=units[pos],lower=code|32;
      const digit=code>=48&&code<=57?code-48:lower>=97&&lower<=102?lower-87:16;
      if(digit>=base)break;
      value=value*radix+BigInt(digit);
      if(value>max)return -9;
      pos++;
    }
    if(pos===first)return -2;
    if(negative)value=-value;
    const cpu=this.cpu;
    if(size===1)cpu.fill(dst,Number(value),1);
    else if(size===2)cpu.u16(dst,Number(value));
    else if(size===4)cpu.u32(dst,Number(value));
    else{
      cpu.range(dst,8);
      cpu.u32(dst,Number(value&0xffffffffn));
      cpu.u32(dst+4,Number(value>>32n));
    }
    cpu.u32(addr,start+pos*w);
    return 0;
  }

  // euser/maths/um_dtor.cpp. Keep at most 19 significant digits regardless
  // of the size of the guest buffer. Leave an incomplete exponent unread.
  private lexReal(addr:number,w:Width,dst:number,point:number,single:boolean){
    const {start,units}=this.lexData(addr,w);
    let pos=0,exp=0,digits='',sawDigit=false;
    const negative=units[pos]===45;
    if(negative||units[pos]===43)pos++;
    const scan=(fraction:boolean)=>{
      while(units[pos]>=48&&units[pos]<=57){
        this.charge(w);
        const digit=units[pos++];
        sawDigit=true;
        if(fraction)exp--;
        if(digits.length>=19)exp++;
        else if(digits.length||digit!==48)digits+=String.fromCharCode(digit);
      }
    };
    scan(false);
    if(units[pos]===point){pos++;scan(true);}
    if(!sawDigit)return -2;
    if(units[pos]===69||units[pos]===101){
      const e=pos++,minus=units[pos]===45;
      if(minus||units[pos]===43)pos++;
      const begin=pos;
      let exponent=0;
      while(units[pos]>=48&&units[pos]<=57){
        this.charge(w);
        exponent=exponent*10+units[pos++]-48;
        if(exponent>0x7fffffff+Number(minus))return -9;
      }
      if(pos===begin)pos=e;
      else exp+=minus?-exponent:exponent;
    }
    let value=digits?Number((negative?'-':'')+digits+'e'+exp):0;
    const bits=new DataView(new ArrayBuffer(single?4:8));
    if(single){
      value=Math.fround(value);
      bits.setFloat32(0,value,true);
    }else bits.setFloat64(0,value,true);
    this.cpu.write(dst,new Uint8Array(bits.buffer));
    this.cpu.u32(addr,start+pos*w);
    return !Number.isFinite(value)?-9:digits&&value===0?-10:0;
  }

  // e32const.h and euser/maths/um_rtod.cpp. The SDK constructors select
  // fixed or general formatting. Use decimal digits so rounding and the
  // decimal/triad separators are independent of the host browser's locale.
  private realNum(addr:number,w:Width,append:boolean){
    const cpu=this.cpu,fmt=cpu.argument(4),dst=this.info(addr,w,true);
    cpu.range(fmt,24);
    const flags=cpu.u32(fmt),mode=flags&7,width=cpu.u32(fmt+4),places=cpu.u32(fmt+8);
    const point=String.fromCharCode(cpu.u32(fmt+12)&255),triad=String.fromCharCode(cpu.u32(fmt+16)&255);
    const threshold=cpu.u32(fmt+20);
    const finish=(text:string,status=0)=>{
      const length=(append?dst.length:0)+text.length;
      if(length>dst.capacity)return -2;
      this.write(addr,w,text,append);
      return status||length;
    };
    // Unsupported calculator / no-exponent modes return KErrGeneral.
    if(!width||width>dst.capacity||flags&~0x7e000007||mode<1||mode>3||
       (mode!==3&&(places>width||places>65536)))return finish('',-2);
    if(mode!==3)this.charge(places);
    const {text,status}=this.realField(cpu.reg(2),cpu.reg(3),flags,width,places,point,triad,threshold);
    return finish(text,status);
  }

  private realField(low:number,high:number,flags:number,width:number,places:number,
                    point:string,triad:string,threshold:number){
    const mode=flags&7;
    const finish=(text:string,status=0)=>({text,status});
    const bits=new DataView(new ArrayBuffer(8));
    bits.setUint32(0,low,true);
    bits.setUint32(4,high,true);
    const value=bits.getFloat64(0,true),sign=value<0?'-':'';
    if(Number.isNaN(value))return finish('NaN',-6);
    if(!Number.isFinite(value))return finish(sign+'Inf',-9);
    const space=width-sign.length;
    const fixedSpace=space-Number(!sign&&!!(flags&0x40000000));
    const precision=flags&0x02000000?17:flags&0x04000000?12:15;
    const [mantissa,exponent]=Math.abs(value).toExponential(precision-1).split('e');
    let digits=mantissa.replace('.','').replace(/0+$/,'')||'0',exp=Number(exponent);
    const exponential=mode===2||mode===3&&space>=5&&(exp< -3||exp>=fixedSpace);
    const scientificWidth=space-(Math.abs(exp)>=100?5:4);
    const precisionMode=mode===2&&!!(flags&0x10000000);
    let count:number;
    if(mode===1)count=exp+1+places;
    else if(mode===2)count=precisionMode?Math.max(1,places):places+1;
    else if(exponential)count=Math.max(1,scientificWidth-1);
    else count=Math.max(exp+1,fixedSpace-1+Math.min(0,exp));
    // Rounding may carry through all retained digits into the exponent.
    if(count<0)digits='0';
    else if(count<digits.length){
      const up=digits[count]>='5',rounded=BigInt(digits.slice(0,count))+BigInt(up);
      digits=String(rounded);
      if(up&&digits.length>count)exp++;
    }
    if(exponential){
      if(Math.abs(exp)>=100&&!(flags&0x20000000))return exp<0?finish(sign+'0',-10):finish(sign+'Inf',-9);
      const fraction=mode===2&&!precisionMode?digits.slice(1,places+1).padEnd(places,'0'):digits.slice(1).replace(/0+$/,'');
      const text=digits[0]+(fraction?point+fraction:'')+'E'+(exp<0?'-':'+')+String(Math.abs(exp)).padStart(2,'0');
      return text.length<=space?finish(sign+text):finish('',-2);
    }
    let integer=exp<0?'0':digits.slice(0,exp+1).padEnd(exp+1,'0');
    if(mode===1&&threshold&&integer.length>threshold&&!(flags&0x08000000)){
      integer=integer.replace(/\d(?=(?:\d{3})+$)/g,digit=>digit+triad);
    }
    const tail=exp<0?'0'.repeat(-exp-1)+digits:digits.slice(exp+1);
    const fraction=mode===1?tail.slice(0,places).padEnd(places,'0'):tail.replace(/0+$/,'');
    const text=integer+(fraction?point+fraction:'');
    if(text.length>fixedSpace)return integer==='0'?finish('',-2):finish(sign+'Inf',-9);
    return finish(text==='0'?text:sign+text);
  }

  call(ordinal:number):number|undefined{
    const cpu=this.cpu, a=cpu.reg(0), b=cpu.reg(1), c=cpu.reg(2), d=cpu.reg(3);
    if(ordinal===521){ // Mem::Swap, byte lengths and unaligned pointers.
      if(!c||a===b)return 0;
      if((c|0)<0||Math.abs(a-b)<c)throw Error('S60 交换内存范围无效');
      const left=cpu.read(a,c),right=cpu.read(b,c);
      this.charge(2*c);
      const copy=left.slice();
      cpu.write(a,right);cpu.write(b,copy);
      return 0;
    }
    if(ordinal>=523&&ordinal<=528){
      const width=ordinal===524||ordinal===527?1:2;
      const left=this.text(a,width,b),right=this.text(c,width,d);
      if(ordinal===523){
        for(let i=0;i<Math.min(b,d);i++){
          const diff=left.charCodeAt(i)-right.charCodeAt(i);
          if(diff)return diff;
        }
        return b-d;
      }
      if(ordinal===525)return compareCollated(left,right);
      if(ordinal===526)return compareCollated(left,right,cpu.argument(4),cpu.argument(5));
      return compareFolded(left,right);
    }
    if(ordinal===595 || ordinal===596)return this.stringLength(a,ordinal===595?1:2);
    if(ordinal===642||ordinal===643||ordinal===655)return foldedChar(a,ordinal===643?b:15);
    if(ordinal===672||ordinal===675||ordinal===676)return mappedChar(a,ordinal===672?'lower':ordinal===675?'title':'upper');
    if((ordinal>=1607&&ordinal<=1610)||(ordinal>=1612&&ordinal<=1615)||ordinal===1617||ordinal===1618||
        (ordinal>=1621&&ordinal<=1628)||ordinal===1630)return characterCall(ordinal,cpu.u32(a));
    if(ordinal>=163&&ordinal<=168){
      const kind=(ordinal-163)%3;
      cpu.range(a,24);
      cpu.u32(a,kind===1?1:3);
      cpu.u32(a+4,kind===2?20:b);
      cpu.u32(a+8,kind===1?c:0);
      cpu.u32(a+12,46);cpu.u32(a+16,44);cpu.u32(a+20,1);
      return a;
    }
    if((ordinal>=785&&ordinal<=814)||(ordinal>=991&&ordinal<=1020))
      return this.lex(ordinal,a,b,c,d);
    if((ordinal>=1636&&ordinal<=1644)||(ordinal>=1737&&ordinal<=1745))
      return this.lexToken(ordinal,a,b,c);
    // Each constructor group has two identical sets of EABI C1/C2 entries.
    if((ordinal>=79 && ordinal<=86) || (ordinal>=1466 && ordinal<=1473)){
      const w=ordinal<100?2:1, op=(ordinal-(w===2?79:1466))%4;
      if(op===2)return this.buf(a,w,b);
      if(op===3)return this.buf(a,w,c,b);
      const text=op===0?this.text(b,w):this.read(b,w);
      return this.buf(a,w,c,text.length,text);
    }
    if((ordinal>=87 && ordinal<=94) || (ordinal>=123 && ordinal<=130)){
      const w=ordinal<100?1:2, op=ordinal-(w===1?87:123);
      if(op===4 || op===7)return this.bufC(a,w,0,'');
      return this.bufC(a,w,c,op===0||op===2||op===5?this.text(b,w):this.read(b,w));
    }
    if((ordinal>=815 && ordinal<=820) || (ordinal>=1026 && ordinal<=1031)){
      const w=ordinal<1000?1:2, op=(ordinal-(w===1?815:1026))%3;
      if(op===0)return this.ptr(a,w,b,c);
      if(op===1)return this.ptr(a,w,b,d,c);
      return this.ptr(a,w,b,c,cpu.u32(b),true);
    }
    if((ordinal>=1032 && ordinal<=1039) || (ordinal>=1169 && ordinal<=1176)){
      const w=ordinal<1100?1:2, op=(ordinal-(w===1?1032:1169))%4;
      if(op===0)return this.ptrC(a,w,b,this.stringLength(b,w));
      if(op===1)return this.ptrC(a,w,b,c);
      if(op===3)return this.ptrC(a,w,0,0);
      const source=this.info(b,w);
      return this.ptrC(a,w,source.ptr,source.length);
    }

    const mutable8=ordinal>=1632&&ordinal<=1635,mutable16=ordinal>=1711&&ordinal<=1714;
    if(mutable8||mutable16||(ordinal>=2104&&ordinal<=2111)){
      // EABI returns TPtr(C) by value via an implicit output address in r0.
      const w=mutable8||ordinal>=2108?1:2,op=mutable8?ordinal-1632:mutable16?ordinal-1711:(ordinal-2104)%4;
      const {ptr,length}=this.info(b,w,mutable8||mutable16);
      checkLength(c);
      const n=op===0?length-c:op===1?d:Math.min(c,length);
      const start=op<2?c:op===2?0:length-n;
      checkLength(n,length-start);
      return mutable8||mutable16?this.ptr(a,w,ptr+start*w,n,n):this.ptrC(a,w,ptr+start*w,n);
    }
    const w:Width=ordinal<900 || (ordinal>=1700 && ordinal<1800)?1:2;
    switch(ordinal){
      case 767:case 973:return this.format(a,w,b,false);
      case 728:case 936:return this.format(a,w,b,true);
      case 725:case 933:return this.format(a,w,b,false,c);
      case 736:case 944:return this.format(a,w,b,true,c,d);
      case 742:case 950:return this.write(a,w,this.text(b,w));
      case 743:case 951:return this.write(a,w,this.text(b,w,c));
      case 744:case 952:return this.write(a,w,this.read8(b));
      case 745:case 953:return this.write(a,w,this.read16(b));
      case 723:case 931:{
        const dst=this.info(a,w,true);
        checkLength(c,dst.capacity-dst.length);
        this.charge(c*w);
        const ptr=dst.ptr+dst.length*w;
        if(c){
          this.units(ptr,w,c).fill(b);
          cpu.markWritten(ptr,c*w);
        }
        this.setLength(dst,dst.length+c);
        return a;
      }
      case 746:case 747:case 954:case 955:{
        const dst=this.info(a,w,true);
        const n=ordinal&1?c:dst.length;
        checkLength(n,dst.capacity);
        this.charge(n*w);
        if(n && w===1)cpu.fill(dst.ptr,b&255,n);
        else if(n){
          const bytes=cpu.read(dst.ptr,n*2);
          new Uint16Array(bytes.buffer,bytes.byteOffset,n).fill(b);
          cpu.markWritten(dst.ptr,n*2);
        }
        this.setLength(dst,n);
        return a;
      }
      case 734:case 942: // ZeroTerminate writes outside the logical string.
      case 749:case 957:{ // PtrZ additionally returns the data pointer.
        const dst=this.info(a,w,true);
        checkLength(dst.length+1,dst.capacity);
        cpu.fill(dst.ptr+dst.length*w,0,w);
        return ordinal===749||ordinal===957?dst.ptr:0;
      }
      case 750:case 958:{
        const left=this.info(a,w,true),right=this.info(b,w,true);
        checkLength(left.length,right.capacity);
        checkLength(right.length,left.capacity);
        const x=this.read(a,w),y=this.read(b,w);
        this.write(a,w,y);
        this.write(b,w,x);
        return a;
      }
      case 751:case 959:return this.trim(a,w,'both');
      case 775:case 981:return this.trim(a,w,'all');
      case 777:case 983:return this.trim(a,w,'left');
      case 783:case 989:return this.trim(a,w,'right');
      case 752:case 960:case 771:case 977:case 782:case 988:
      case 755:case 963:case 756:case 964:{
        const dst=this.info(a,w,true);
        const n=ordinal===752||ordinal===960?0:ordinal===771||ordinal===977?dst.capacity:
          ordinal===756||ordinal===964?dst.length:b;
        if(n && [755,756,963,964].includes(ordinal)){
          checkLength(n,dst.capacity);
          this.charge(n*w);
          cpu.fill(dst.ptr,0,n*w);
        }
        this.setLength(dst,n);
        return a;
      }
      case 758:case 966:return this.write(a,w,String.fromCharCode(w===1?b&255:b),true);
      case 759:case 967:return this.write(a,w,this.text(b,w,c),true);
      case 760:case 761:case 968:return this.write(a,w,this.read(b,ordinal===760?1:2),true);
      case 765:case 972:case 768:case 974:case 774:case 980:{
        const old=this.read(a,w), insert=ordinal===768||ordinal===974, remove=ordinal===765||ordinal===972;
        checkLength(b,old.length);
        const count=insert?0:c;
        checkLength(count,remove?lengthMask:old.length-b);
        const text=remove?'':this.read(insert?c:d,w);
        return this.write(a,w,old.slice(0,b)+text+old.slice(b+count));
      }
      case 733:case 735:case 737:case 738:case 941:case 943:case 945:case 946:{
        if(![2,8,10,16].includes(c))throw Error('Symbian 数值进制无效');
        const dst=this.info(a,w,true), append=[737,738,945,946].includes(ordinal);
        checkLength(d,dst.capacity-(append?dst.length:0));
        const text=b.toString(c).slice(0,d).padStart(d,'0');
        return this.write(a,w,[735,738,943,946].includes(ordinal)?text.toUpperCase():text,append);
      }
      case 739:case 947:case 778:case 984:{
        // AAPCS aligns 64-bit arguments to an even register pair.
        const n=(BigInt(d|0)<<32n)|BigInt(c);
        return this.write(a,w,String(n),ordinal===778||ordinal===984);
      }
      case 726:case 934:case 757:case 965:
      case 740:case 948:case 779:case 985:{
        const base=cpu.argument(4);
        if(![2,8,10,16].includes(base))throw Error('Symbian 数值进制无效');
        const value=((BigInt(d)<<32n)|BigInt(c)).toString(base);
        const upper=ordinal===726||ordinal===934||ordinal===757||ordinal===965;
        return this.write(a,w,upper?value.toUpperCase():value,
          ordinal===726||ordinal===934||ordinal===779||ordinal===985);
      }
      case 741:case 949:case 780:case 986:return this.realNum(a,w,ordinal===780||ordinal===986);
      case 769:case 770:case 975:case 976:{
        const dst=this.info(a,w,true),source=ordinal===769||ordinal===975?this.text(b,w,c):this.read(b,w);
        if(!source.length||!dst.length)return a;
        this.charge(dst.length*w);
        return this.write(a,w,source.repeat(Math.floor(dst.length/source.length))+source.slice(0,dst.length%source.length));
      }
      case 724:case 932:case 762:case 969:case 763:case 970:case 764:case 971:
      case 748:case 956:case 753:case 961:case 754:case 962:case 772:case 978:
      case 781:case 987:case 784:case 990:{
        const copy=ordinal===753||ordinal===754||ordinal===961||ordinal===962||
          (ordinal>=762&&ordinal<=764)||(ordinal>=969&&ordinal<=971);
        const capitalize=ordinal===724||ordinal===932||ordinal===762||ordinal===969;
        const lower=ordinal===763||ordinal===970||ordinal===781||ordinal===987;
        const upper=ordinal===764||ordinal===971||ordinal===784||ordinal===990;
        const dst=this.info(a,w,true),src=copy?this.info(b,w):dst;
        checkLength(src.length,dst.capacity);
        this.charge(src.length*w*(copy?2:1));
        if(!src.length){this.setLength(dst,0);return a;}
        const units=this.units(dst.ptr,w,src.length);
        if(copy)units.set(this.units(src.ptr,w,src.length));
        for(let i=0;i<units.length;i++){
          const code=units[i];
          const result=capitalize?mappedChar(code,i===0?'title':'lower'):
            lower||upper?mappedChar(code,lower?'lower':'upper'):foldedChar(code);
          if(w===2||result<=255)units[i]=result;
        }
        cpu.markWritten(dst.ptr,src.length*w);
        this.setLength(dst,src.length);
        return a;
      }
      case 1718:case 1806:{
        const src=this.info(a,w);
        checkLength(b,src.length-1);
        return src.ptr+b*w; // C++ reference
      }
      case 1719:case 1807:return this.info(a,w).ptr;
      case 1720:case 1808:return this.find(a,w,b,c);
      case 1721:case 1809:{
        const pattern=this.info(b,w);
        return this.find(a,w,pattern.ptr,pattern.length);
      }
      case 1723:case 1725:case 1814:return fold(this.read(a,w)).indexOf(fold(this.text(b,w,c)));
      case 1724:case 1726:case 1815:return fold(this.read(a,w)).indexOf(fold(this.read(b,w)));
      case 1811:case 1812:case 1813:case 1819:{
        const level=ordinal===1819?0:ordinal===1812?d:1;
        if(level>3)return;
        const text=this.read16(a),pattern=ordinal<=1812?this.text(b,2,c):this.read16(b);
        const lhs=collationKey(text,level),rhs=collationKey(pattern,level);
        return originalOffset(text,lhs,level,ordinal===1819?this.match(lhs,rhs):lhs.indexOf(rhs));
      }
      case 1727:case 1816:return this.match(this.read(a,w),this.read(b,w));
      case 1730:case 1731:case 1820:return this.match(fold(this.read(a,w)),fold(this.read(b,w)));
      case 1716:case 1804:case 1734:case 1823:{
        if(b>0xffff)return -1;
        const text=fold(this.read(a,w)),ch=fold(String.fromCharCode(b));
        return ordinal===1716||ordinal===1804?text.lastIndexOf(ch):text.indexOf(ch);
      }
      case 1729:case 1818:case 1715:case 1803:{
        // Locate/LocateReverse often scan successively shorter views of
        // one buffer. Search guest units without copying each suffix.
        const {ptr,length}=this.info(a,w);
        if(!length)return -1;
        this.charge(length*w);
        const units=this.units(ptr,w,length),unit=b&0xffff;
        return ordinal===1729||ordinal===1818?units.indexOf(unit):units.lastIndexOf(unit);
      }
      case 1733:case 1822:return this.compare(a,b,w);
      case 1735:case 1736:case 1826:return compareFolded(this.read(a,w),this.read(b,w));
      case 1824:return compareCollated(this.read16(a),this.read16(b));
      case 1825:return compareCollated(this.read16(a),this.read16(b),c,d);
      default:return undefined;
    }
  }
}
