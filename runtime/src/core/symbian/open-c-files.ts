// SymbianSource/oss.FCL.sf.os.ossrv, genericopenlibs/openenvcore:
// include/{stdio,errno}.h and libc/{eabi/libcu.def,src/stdio/*.c}.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import {SymbianDrives} from './drives';

// estlib3u.def: matching public stdio functions only. Both ABIs use
// process-local FILE handles. No host paths or native descriptors.
export const estlibStdio=new Map([
  [18,18],[20,20],
  [119,51],[131,75],[133,79],[134,80],[135,81],[136,83],[140,90],
  [141,92],[142,93],[143,94],[144,97],[148,102],[152,106],[153,113],
  [154,117],[211,93],[275,409],[278,417],[295,481],
]);
const enum Flag {Read=4,Write=8,Update=16,Eof=32,Error=64}
const enum Err {NotFound=2,Io=5,BadFile=9,NoMemory=12,Denied=13,Busy=16,Invalid=22,
  TooMany=24,TooBig=27,DiskFull=28,NameTooLong=63,Overflow=84,Encoding=86}
type File=Exclude<ReturnType<FileServer['openStream']>,number>;
type Stream={file:File;position:number;pushed?:number;cache?:{start:number;bytes:Uint8Array}};

function fileError(error:number){
  switch(error){
    case -1:return Err.NotFound;
    case -4:return Err.TooMany;
    case -6:case -28:return Err.Invalid;
    case -8:return Err.BadFile;
    case -14:return Err.Busy;
    case -21:return Err.Denied;
    case -26:return Err.DiskFull;
    case -40:return Err.TooBig;
    default:return Err.Io;
  }
}

export function openCPath(des:Descriptors,path:number,width:1|2):string|number{
  if(!path)return Err.Invalid;
  let name=des.readCString(path,width,width===1?768:256);
  if(name===undefined)return Err.NameTooLong;
  if(width===1){
    try{name=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(Uint8Array.from(name,c=>c.charCodeAt(0)));}
    catch{return Err.Encoding;}
  }
  if(!name)return Err.NotFound;
  return name.length>256?Err.NameTooLong:name;
}

/** Open C binary streams. The guest FILE exposes macro state. Access rights
 * stay in the file server, independent of guest-writable flags. */
export class OpenCFiles {
  private readonly streams=new Map<number,Stream>();
  private readonly output=new Map<number,number>();
  private threaded=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly fs:FileServer,
              private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
              private readonly errno:(code:number)=>void,private readonly log?:(line:string)=>void){}

  private fail(code:Err,result=-1){this.errno(code);return result;}

  private streamError(fp:number,code:Err,result=-1){
    this.cpu.u16(fp+12,this.cpu.u16(fp+12)|Flag.Error);
    return this.fail(code,result);
  }

  private open(path:number,mode:number,width:1|2){
    if(!path||!mode)return this.fail(Err.Invalid,0);
    const flags=this.des.readCString(mode,width,3);
    if(!flags||!/^[rwa](?:b\+?|\+b?)?$/.test(flags))return this.fail(Err.Invalid,0);
    const access=flags[0] as 'r'|'w'|'a',update=flags.includes('+');
    const name=openCPath(this.des,path,width);
    if(typeof name==='number')return this.fail(name,0);
    // Allocate before a successful "w" can truncate the virtual file.
    const fp=this.allocate(88);
    if(!fp)return this.fail(Err.NoMemory,0);
    const file=this.fs.openStream(name,access,update);
    if(typeof file==='number'){this.free(fp);return this.fail(fileError(file),0);}
    // ARM EABI struct __sFILE. Keep _r and _w at zero to force getc/putc
    // macros down the slow path. Writes are synchronous like RFile::Write.
    this.cpu.fill(fp,0,88);
    this.cpu.u16(fp+12,update?Flag.Update:file.readable?Flag.Read:Flag.Write);
    this.cpu.u16(fp+14,0xffff); // no POSIX descriptor
    this.cpu.u32(fp+28,fp);
    this.streams.set(fp,{file,position:access==='a'&&!update?file.size:0});
    return fp;
  }

  private read(fp:number,s:Stream,length:number,out?:number){
    const {cpu}=this,flags=cpu.u16(fp+12);
    cpu.u32(fp+4,0); // undo the decrement by __sgetc, even at EOF
    const failed=out===undefined?-1:0;
    if(!s.file.readable)return this.streamError(fp,Err.BadFile,failed);
    if(flags&Flag.Eof)return failed;
    const n=Math.max(0,Math.min(length,s.file.size-s.position));
    if(out!==undefined&&n){
      cpu.range(out,n);
      this.des.charge(n); // include repeated reads from the same cached data
    }
    let copied=0,value=0;
    if(n&&s.pushed!==undefined){
      value=s.pushed;s.pushed=undefined;
      if(out!==undefined)cpu.write(out,[value]);
      copied++;
      s.position++;
    }
    while(copied<n){
      const pos=s.position;
      let cache=s.cache;
      if(!cache||pos<cache.start||pos>=cache.start+cache.bytes.length){
        const size=Math.min(s.file.size-pos,Math.max(1024,Math.min(65536,n-copied)));
        const bytes=s.file.read(pos,size);
        if(!bytes||bytes.length!==size){
          cpu.u16(fp+12,flags|Flag.Error);return this.fail(Err.Io,copied||failed);
        }
        s.cache=cache={start:pos,bytes};
      }
      const offset=pos-cache.start,count=Math.min(n-copied,cache.bytes.length-offset);
      if(out===undefined)value=cache.bytes[offset];
      else cpu.write(out+copied,cache.bytes.subarray(offset,offset+count));
      s.position+=count;copied+=count;
    }
    if(copied<length)cpu.u16(fp+12,flags|Flag.Eof);
    return out===undefined?(copied?value:-1):copied;
  }

  private write(fp:number,s:Stream,bytes:Uint8Array,success:number,failed=-1){
    if(bytes.length){
      const position=s.file.write(s.position,bytes);
      if(position<0)return this.streamError(fp,fileError(position),failed);
      s.position=position;
      s.cache=undefined;s.pushed=undefined;
    }
    return success;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    switch(n){
      case 18:case 20:{ // __stderr / __stdout are FILE* functions on device.
        const fd=n===18?2:1;
        const existing=this.output.get(fd);
        if(existing)return existing;
        const ptr=this.allocate(88);
        if(!ptr)return this.fail(Err.NoMemory,0);
        cpu.fill(ptr,0,88);cpu.u16(ptr+12,Flag.Write);cpu.u16(ptr+14,fd);
        this.output.set(fd,ptr);
        return ptr;
      }
      case 192:{ // isthreaded() returns an int*. Always use the locked stdio calls.
        if(!this.threaded){
          this.threaded=this.allocate(4);
          if(!this.threaded)return this.fail(Err.NoMemory,0);
          cpu.u32(this.threaded,1);
        }
        return this.threaded;
      }
      case 81:case 92:case 93:case 94:case 113:case 259:case 417:{
        if(n===81&&(!a||this.streams.has(a)))return 0;
        const fp=n===113?cpu.reg(3):n===93||n===94?b:a;
        const s=n===259?undefined:this.streams.get(fp);
        if(!s&&n!==259&&fp!==this.output.get(1)&&fp!==this.output.get(2))
          return this.fail(Err.BadFile,n===113?0:-1);
        if(n===81)return 0;
        if(n===113&&(!b||!c))return 0;
        if(s){
          cpu.u32(fp+8,0);
          if(!s.file.writable)return this.streamError(fp,Err.BadFile,n===113?0:-1);
        }
        if(n===113){
          if(b*c>0xffffffff)return this.streamError(fp,Err.Overflow,0);
          if(s&&b*c>SymbianDrives.maxFileSize)return this.streamError(fp,Err.TooBig,0);
          const bytes=cpu.read(a,b*c);
          this.des.charge(b*c);
          if(s)return this.write(fp,s,bytes,c,0);
          this.log?.(String.fromCharCode(...bytes.subarray(0,512)));
          return c;
        }
        const line=n===417?this.des.formatC(b,0,c):n===92?this.des.formatC(b,2):n===259?this.des.formatC(a,1):
          n===93?String.fromCharCode(a&255):this.des.readCString(a,1,1024*1024);
        if(line===undefined)return this.streamError(fp,Err.Overflow);
        if(s)return this.write(fp,s,Uint8Array.from(line,ch=>ch.charCodeAt(0)),n===93?a&255:line.length);
        this.log?.(line.slice(0,512));
        return n===93?a&255:line.length;
      }
      case 337:return this.des.sprintf(a,c,b);
      case 90:case 481:return this.open(a,b,n===90?1:2);
      case 17:case 51:case 75:case 79:case 80:case 83:case 97:case 102:case 106:case 117:case 409:break;
      default:return;
    }
    const fp=n===97?cpu.reg(3):n===409?b:a,s=this.streams.get(fp);
    if(!s)return this.fail(Err.BadFile,n===97?0:-1);
    const flags=cpu.u16(fp+12);
    switch(n){
      case 17:case 83:case 117:return this.read(fp,s,1);
      case 51:cpu.u16(fp+12,flags&~(Flag.Error|Flag.Eof));return 0;
      case 75:
        this.streams.delete(fp);s.file.close();this.free(fp);return 0;
      case 79:return Number(!!(flags&Flag.Eof));
      case 80:return Number(!!(flags&Flag.Error));
      case 97:{
        if(!b||!c)return 0;
        if(b*c>0xffffffff){cpu.u16(fp+12,flags|Flag.Error);return this.fail(Err.Overflow,0);}
        return Math.floor(this.read(fp,s,b*c,a)/b);
      }
      case 102:{
        const pos=(c===0?0:c===1?s.position:s.file.size)+(b|0);
        if(c>2||pos<0)return this.fail(Err.Invalid);
        if(pos>0x7fffffff)return this.fail(Err.Overflow);
        s.position=pos;s.pushed=undefined;
        cpu.u16(fp+12,flags&~Flag.Eof);return 0;
      }
      case 106:return s.position>0x7fffffff?this.fail(Err.Overflow):s.position;
      case 409:
        if(!s.file.readable)return this.streamError(fp,Err.BadFile);
        if(a===0xffffffff||s.pushed!==undefined)return -1;
        cpu.u16(fp+12,flags&~Flag.Eof);
        s.position--;return s.pushed=a&255;
    }
  }
}
