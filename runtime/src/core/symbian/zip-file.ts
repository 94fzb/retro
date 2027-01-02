import type {ArmCpu} from '../handset/arm';
import {readArchive} from '../handset/archive';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import type {S60Link} from './linker';

type Member={name:string;bytes:Uint8Array;packed:number;crc:number};
type Archive={entries:Map<string,Member>;folded:Map<string,Member>;size:number};
const maxBytes=32*1024*1024;
const canonical=(name:string)=>name.replaceAll('\\','/');

// EZIP3U.DEF, zipfilememberinputstream.h. Files remain in memory and are
// never extracted onto a drive. Readers keep independent offsets.
export class ZipFiles {
  private readonly archives=new Map<number,Archive>();
  private readonly members=new Map<number,{file:Archive;item:Member}>();
  private readonly readers=new Map<number,{bytes:Uint8Array;offset:number}>();
  private remaining=maxBytes;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly fs:FileServer,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly leave:(n:number)=>never){}

  private create(dtor:number,extra=0){
    if(this.archives.size+this.members.size+this.readers.size>=512)this.leave(-4);
    const {cpu}=this,p=this.allocate(32+extra);
    cpu.u32(p,p+4);
    cpu.u32(p+4,this.virtual('ezip.dll',dtor+1));cpu.u32(p+8,this.virtual('ezip.dll',dtor));
    cpu.u32(p+12,this.virtual('euser.dll',2129));
    if(dtor===6)cpu.u32(p+16,this.virtual('RZipFileMemberReaderStream',3));
    return p;
  }

  private async open(session:number,path:number){
    const handle=this.fs.session(session);
    if(!handle)this.leave(-8);
    const bytes=this.fs.readResource(path,handle,maxBytes);
    if(typeof bytes==='number')this.leave(bytes);
    if(this.remaining<bytes.length)this.leave(-4);
    this.remaining-=bytes.length;
    const details=new Map<string,{packed:number;crc:number}>();
    const file:Archive={entries:new Map(),folded:new Map(),size:bytes.length};
    let parts;
    try{
      parts=await readArchive(bytes,{packed:maxBytes,part:16*1024*1024,count:4096,total:this.remaining},
        false,false,details);
    }catch{return this.leave(-20);}
    for(const [raw,data] of parts){
      const name=canonical(raw);
      if(name.length>256||file.entries.has(name))this.leave(-20);
      this.remaining-=data.length;
      const item={bytes:data,name,...details.get(raw)!};
      file.entries.set(name,item);
      const lower=name.toLowerCase();
      if(!file.folded.has(lower))file.folded.set(lower,item);
    }
    const ptr=this.create(20);
    this.archives.set(ptr,file);
    return ptr;
  }

  call(library:string,n:number){
    const {cpu,des}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='RZipFileMemberReaderStream'){
      const reader=this.readers.get(a);
      if(!reader||n!==3)return;
      if((c|0)<0||c>cpu.u32(b+4))return -6;
      const bytes=reader.bytes.subarray(reader.offset,reader.offset+c);
      if(!des.writeBytes(b,[bytes]))return -9;
      reader.offset+=bytes.length;
      return bytes.length<c?-25:0;
    }
    if(n===14)return this.open(a,b);
    if(n>=1&&n<=3||n>=6&&n<=8||n>=20&&n<=22){
      const objects=n<=3?this.members:n<=8?this.readers:this.archives;
      if(!objects.delete(a))return;
      if(n===1||n===6||n===20)this.free(a);
      return a;
    }
    const file=this.archives.get(a);
    if(file){
      if(n===11){
        const member=this.members.get(b);
        if(!member||member.file!==file)return -6;
        cpu.range(c,4);
        const ptr=this.create(6);
        this.readers.set(ptr,{bytes:member.item.bytes,offset:0});
        cpu.u32(c,ptr);
        return 0;
      }
      if(n===12||n===13||n===17){
        const name=canonical(des.read16(b));
        let item=n===12?undefined:file.entries.get(name);
        if(!item&&n!==17)item=file.folded.get(name.toLowerCase());
        if(!item)return 0;
        const ptr=this.create(1,520);
        des.initBuf16(ptr+32,256);
        des.write16(ptr+32,item.name.replaceAll('/','\\'));
        this.members.set(ptr,{file,item});
        return ptr;
      }
      if(n===27){cpu.u32(b,file.size);return 0;}
    }
    const member=this.members.get(a);
    if(!member)return;
    if(n===23)return member.item.packed;
    if(n===24)return member.item.bytes.length;
    if(n===25)return a+32;
    if(n===26)return member.item.crc;
  }
}
