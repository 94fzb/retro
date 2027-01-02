import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import type {SymbianDrives} from './drives';
import {openCPath} from './open-c-files';
import type {Directory} from './directory';
import type {Heap} from '../handset/heap';

type OpenFile={
  reader:Exclude<ReturnType<FileServer['openReader']>,number>;
  position:number;path:string;
};

// SymbianSource openenvcore/include/sys/{stat,fcntl}.h. Read-only file
// descriptors use the same SID checks, locks and drive overlay as RFs.
export class OpenCSystem {
  private readonly fds=new Map<number,OpenFile>();
  private passwd=0;
  private readonly dirs=new Map<number,{index:number;estlib:boolean;entries:NonNullable<ReturnType<Directory['listPath']>>}>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly fs:FileServer,
              private readonly drives:SymbianDrives,private readonly directory:Directory,
              private readonly heap:Heap,private readonly errno:(code:number)=>void){}
  private fail(code:number){this.errno(code);return -1;}
  private descriptor(file:OpenFile){
    for(let fd=3;fd<67;fd++)if(!this.fds.has(fd)){this.fds.set(fd,file);return fd;}
    return this.fail(24);
  }

  private stat(out:number,path:string,size:number,directory=false){
    const {cpu}=this;
    // ARM32 struct stat. The virtual drives do not track file timestamps.
    cpu.fill(out,0,96);
    const drive=path.charCodeAt(0)-65;
    cpu.u32(out,drive);cpu.u32(out+20,drive);
    cpu.u16(out+8,directory?0o40500:0o100400);
    cpu.u16(out+10,1);
    cpu.u32(out+48,size);
    cpu.u32(out+52,Math.floor(size/0x100000000));
    cpu.u32(out+56,Math.ceil(size/512));
    cpu.u32(out+64,512);
    return 0;
  }

  estlib(n:number){
    switch(n){
      case 122:return this.call(58,true); // closedir
      case 207:return this.call(252,true); // opendir
      case 217:return this.call(273,true); // readdir
      case 224:return this.call(289,true); // rewinddir
    }
  }

  call(n:number,estlib=false){
    const {cpu,fs,drives}=this;
    switch(n){
      // Open C pwd_funcs.cpp has one fixed identity. Its home is the
      // guest working directory. Neither UID nor name grants privileges.
      case 124:case 126:case 127:case 162:return 0;
      case 151:case 153:{
        const arg=cpu.reg(0);
        if(n===153?arg!==0:!arg||this.des.readCString(arg,1,4)!=='root'){
          this.errno(2);return 0;
        }
        const home=new TextEncoder().encode(drives.privatePath+'\0');
        const ptr=this.passwd||=this.heap.alloc(52+home.length);
        if(!ptr){this.errno(12);return 0;}
        cpu.fill(ptr,0,44);cpu.u32(ptr,ptr+44);
        cpu.write(ptr+44,[114,111,111,116,0]);
        cpu.u32(ptr+28,ptr+52);cpu.write(ptr+52,home);
        return ptr;
      }
      case 58:case 273:case 289:{
        const ptr=cpu.reg(0),dir=this.dirs.get(ptr);
        if(!dir||dir.estlib!==estlib){this.errno(9);return n===273?0:-1;}
        if(n===58){this.dirs.delete(ptr);this.heap.free(ptr);return 0;}
        if(n===289){dir.index=0;return 0;}
        const entry=dir.entries[dir.index++];
        if(!entry)return 0;
        const bytes=new TextEncoder().encode(entry.name);
        if(bytes.length>255){this.errno(63);return 0;}
        // struct dirent (sys/dirent.h) belongs to DIR until its next read.
        const out=ptr+8;
        if(estlib){
          // cstdlib/LINCSYS/DIRENT.H: d_name is a borrowed char*, not
          // Open C's inline array. Reserve space for its NUL within DIR.
          cpu.u32(out,dir.index);cpu.u16(out+4,bytes.length);
          cpu.u32(out+8,out+12);
          cpu.write(out+12,bytes);cpu.fill(out+12+bytes.length,0,1);
          return out;
        }
        cpu.u32(out,dir.index);cpu.u16(out+4,(bytes.length+12)&~3);
        cpu.write(out+6,[entry.att&16?4:8,bytes.length]);
        cpu.write(out+8,bytes);cpu.fill(out+8+bytes.length,0,1);
        return out;
      }
      case 57:case 67:case 104:case 219:case 272:{
        const fd=cpu.reg(0),file=this.fds.get(fd);
        if(!file)return this.fail(9); // EBADF
        const {reader,position}=file;
        if(n===57){
          this.fds.delete(fd);
          if(![...this.fds.values()].includes(file))reader.close();
          return 0;
        }
        if(n===67)return this.descriptor(file); // dup shares position
        if(n===104)return this.stat(cpu.reg(1),file.path,reader.size);
        const b=cpu.reg(1),c=cpu.reg(2);
        if(n===219){
          const offset=(c===0?0:c===1?position:reader.size)+(b|0);
          if(c>2||offset<0)return this.fail(22);
          if(offset>0x7fffffff)return this.fail(84);
          file.position=offset;return offset;
        }
        const count=Math.min(c,Math.max(0,reader.size-position));
        if(!count)return 0;
        // Validate the whole guest buffer before touching the card. Bound
        // each host-side copy even when read() requests the entire file.
        cpu.range(b,count);
        let copied=0;
        while(copied<count){
          const length=Math.min(64*1024,count-copied);
          const bytes=reader.read(file.position,length);
          if(!bytes||bytes.length!==length)return copied||this.fail(5);
          cpu.write(b+copied,bytes);
          copied+=length;
          file.position+=length;
        }
        return count;
      }
      case 28:case 220:case 251:case 252:case 344:case 429:case 501:break;
      default:return;
    }
    const mode=cpu.reg(1);
    const access=n===28||n===429;
    if(access&&mode&~7)return this.fail(22);
    const name=openCPath(this.des,cpu.reg(0),n===501||n===429?2:1);
    if(typeof name==='number'){this.errno(name);return n===252?0:-1;}
    const file=fs.entry(name);
    if(typeof file==='number'){
      this.errno(file===-21?13:2);return n===252?0:-1;
    }
    const directory=file.size===undefined;
    if(n===252){
      if(!directory){this.errno(20);return 0;}
      if(this.dirs.size>=32){this.errno(24);return 0;}
      const entries=this.directory.listPath(file.path);
      if(!entries){this.errno(2);return 0;}
      const ptr=this.heap.alloc(8+(estlib?12:8)+256);
      if(!ptr){this.errno(12);return 0;}
      this.dirs.set(ptr,{index:0,estlib,entries});
      return ptr;
    }
    if(access){
      // Read-only descriptors allow directory traversal, never file execution.
      if(mode&2||mode&1&&!directory)return this.fail(13);
      return 0;
    }
    if(n!==251)return this.stat(mode,file.path,file.size??0,directory);
    if(directory)return this.fail(21);
    if(mode&~0x10004)return this.fail(13); // O_RDONLY, O_BINARY, O_NONBLOCK
    const reader=fs.openReader(file.path);
    if(typeof reader==='number')return this.fail(reader===-14?16:reader===-4?24:13);
    const fd=this.descriptor({reader,path:file.path,position:0});
    if(fd<0)reader.close();
    return fd;
  }
}
