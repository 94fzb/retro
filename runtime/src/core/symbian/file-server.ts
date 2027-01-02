// Synchronous EFSRV calls. Ordinals and guest layouts follow SymbianSource
// fileserver/eabi/efsrvu.def, inc/f32file.h and kernel/eka/include/e32std.h.
import {pending,setRequestStatus} from './request-status';
import {RAM_BASE,type ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import {DriveFullError,SymbianDrives} from './drives';

const enum Err {
  NotFound=-1, General=-2, NoMemory=-4, NotSupported=-5, Argument=-6, BadHandle=-8, Overflow=-9,
  AlreadyExists=-11, InUse=-14, NotReady=-18, AccessDenied=-21, DiskFull=-26, BadName=-28, TooBig=-40,
}
interface OpenFile {
  session:number;
  path:string;
  // The visible RFile name stays unchanged. Reserve a second lock on the
  // private backing file when a SIS default is opened for modification.
  copy?:{path:string;lock:number;present:boolean};
  position:number;
  writable:boolean;
  shared:boolean;
}
function readPath(file:OpenFile){return file.copy?.present?file.copy.path:file.path;}

// TParseBase has a vptr, two 16-bit flags and four 4-byte SField records.
// The derived TPtr(C) or TFileName follows the 24-byte base. Keep offsets in
// guest memory so stack-allocated parsers and descriptor aliases work normally.
const parseHeader = 24;
function components(text:string) {
  const drive = text[1]===':' ? 2 : 0;
  const leaf = Math.max(drive,text.lastIndexOf('\\')+1);
  if ((drive && !/^[a-z]/i.test(text)) || (leaf>drive && text[drive]!=='\\')) return;
  const dot = text.lastIndexOf('.');
  const end = dot>=leaf ? dot : text.length;
  return [text.slice(0,drive),text.slice(drive,leaf),text.slice(leaf,end),text.slice(end)];
}

/** Process-local RFs sessions and RFile subsessions. No native filesystem or IPC. */
export class FileServer {
  private readonly sessions = new Map<number,{path:string;owner:number}>();
  private readonly files = new Map<number,OpenFile>();
  private readonly notifications=new Map<number,{session:number;path:string;mask:number}>();
  private next = 0x46000001;
  private remaining = 64*1024*1024;

  constructor(private readonly cpu:ArmCpu, private readonly des:Descriptors,
              private readonly drives:SymbianDrives, private readonly currentThread:()=>number=()=>1,
              private readonly onRead?:(size:number)=>void) {}

  /** The application environment owns an RFs just like an explicit Connect call. */
  connect(address:number):number {
    if (address<RAM_BASE || address+4>RAM_BASE+this.cpu.size) return Err.BadHandle;
    if (this.sessions.has(this.cpu.u32(address))) return Err.InUse;
    // A pool of image readers can own one RFs per active object, in
    // addition to CCoeEnv. Bound sessions separately from file handles.
    if (this.sessions.size>=64) return Err.NoMemory;
    const handle = this.next++;
    this.sessions.set(handle,{path:this.drives.privatePath,owner:this.currentThread()});
    this.cpu.u32(address,handle);
    return 0;
  }

  private lookup(handle:number){
    const session=this.sessions.get(handle);
    if(session&&(!session.owner||session.owner===this.currentThread()))return session;
  }

  // RSessionBase::ShareAuto transfers ownership to this process. Protected
  // shares require cross-process IPC, which this virtual file server lacks.
  share(address:number,mode:number){
    const session=this.sessions.get(this.session(address));
    if(!session)return Err.BadHandle;
    if(mode===0||mode===0x80000001)return Err.NotSupported;
    if(mode!==1)return Err.Argument;
    session.owner=0;
    return 0;
  }

  closeOwned(){
    for(const [handle,session] of this.sessions)if(session.owner===this.currentThread())this.close(handle);
  }

  /** Called by RHandleBase::Close with the value from the guest's RFs object. */
  close(handle:number) {
    if (!this.lookup(handle)) return false;
    this.sessions.delete(handle);
    for(const [status,watch] of this.notifications)if(watch.session===handle)this.complete(status,-3);
    for (const [key,file] of this.files) if (file.session===handle){
      this.files.delete(key);
      if(file.copy)this.files.delete(file.copy.lock);
    }
    return true;
  }

  session(address:number) {
    if (address<RAM_BASE || address+4>RAM_BASE+this.cpu.size || !this.sessions.size) return 0;
    const handle = this.cpu.u32(address);
    return this.lookup(handle) ? handle : 0;
  }

  sessionPath(handle:number){return this.lookup(handle)?.path??this.drives.privatePath;}

  // e32const.h TMediaType, KDriveAtt* and KMediaAtt*. The private E:
  // fallback and the explicitly mounted shared card occupy the same slot.
  private driveInfo(drive:number){
    switch(drive){
      case 2:return {type:6,attributes:0x11,media:0}; // internal flash
      case 3:return {type:5,attributes:0x11,media:0}; // RAM disk
      case 4:return {type:3,attributes:0x21,media:0}; // removable solid-state
      case 25:if(this.drives.romSize!==undefined)return {type:7,attributes:0x12,media:8};
    }
  }

  removeTree(session:number,name:number){
    if(!this.lookup(session))return Err.BadHandle;
    const path=this.absolute(name,session);
    if(typeof path==='number')return path;
    const error=this.drives.removeTree(path,[...this.files.values()].map(file=>file.path));
    if(!error)this.changed(path,14);
    return error;
  }

  private complete(status:number,result:number){
    this.notifications.delete(status);
    setRequestStatus(this.cpu,status,result);
  }

  private changed(name:string,flags:number){
    const path=name.toLowerCase();
    for(const [status,watch] of this.notifications){
      if((watch.mask&(flags|1))&&(!watch.path||path===watch.path||watch.path.endsWith('\\')&&path.startsWith(watch.path)))
        this.complete(status,0);
    }
  }

  private absolute(address:number,session=0,lookup=false) {
    if ((this.cpu.u32(address)&0x0fffffff)>256) return Err.BadName;
    let name = this.des.read16(address).replaceAll('/','\\');
    // Some resource indexes include field padding in a TFileName. Ignore
    // terminal spaces and tabs only for a nonempty leaf in a read lookup.
    // Keep drive validation, interior components and mutating paths exact.
    if(lookup)name=name.replace(/([^\\ \t])[ \t]+$/,'$1');
    return this.resolveName(name,session);
  }

  private resolveName(name:string,session:number){
    const base=this.sessionPath(session);
    const path = name[1]===':' ? name : name.startsWith('\\') ? base.slice(0,2)+name : base+name;
    const local=path.slice(2).toLowerCase();
    if(local.startsWith('\\private\\')&&!(local+'\\').startsWith(this.drives.privatePath.slice(2)))
      return Err.AccessDenied;
    return path;
  }

  private stringPath(name:string,session:number){
    const path=name.replaceAll('/','\\');
    // A relative Open C name begins in the process's private directory.
    // Keep '..', extra separators and embedded drive prefixes for validation.
    if(path==='.'||path.startsWith('.\\'))return this.sessionPath(session)+path.slice(2);
    return this.resolveName(path,session);
  }

  target(address:number|string,session=0,lookup=false) {
    const path=typeof address==='string'?this.stringPath(address,session):this.absolute(address,session,lookup);
    if(typeof path==='number')return path;
    let file;
    try { file = this.drives.stat(path); }
    catch { return Err.BadName; }
    const local = file.path.slice(2).toLowerCase();
    if (local.startsWith('\\private\\') && !local.startsWith(this.drives.privatePath.slice(2)))
      return Err.AccessDenied;
    return file;
  }

  // RFs::Entry and Open C stat accept a drive root or a directory with or
  // without a final slash. Do not relax the stricter file creation rules.
  private entryAt(path:string){
    try{
      if(this.drives.hasDirectory(path)){
        const drive=path[0]==='!'?'C':path[0].toUpperCase();
        return {path:drive+path.slice(1),size:undefined,readOnly:false};
      }
      if(path.endsWith('\\'))return Err.NotFound;
      const file=this.drives.stat(path);
      if(file.size===undefined)return Err.NotFound;
      const copy=file.readOnly?this.streamCopy(file.path):undefined;
      return copy?{path:file.path,size:copy.size??file.size,readOnly:false}:file;
    }catch{return Err.BadName;}
  }

  entry(name:string){
    const path=this.stringPath(name,0);
    if(typeof path==='number')return path;
    return this.entryAt(path);
  }

  openReader(name:string){return this.openStream(name,'r',false);}

  // RFile and C streams share private changes to SIS defaults. Retain
  // the existing save path and keep the image loader's original immutable.
  private streamCopy(path:string){
    const prefix=path.slice(0,2)+this.drives.privatePath.slice(2);
    if(path[0]==='Z'||!path.toLowerCase().startsWith(prefix.toLowerCase()))return;
    const copy=prefix+'retro-stdio\\'+path.slice(prefix.length);
    if(copy.length>256)return;
    const target=this.drives.stat(copy);
    if(!target.readOnly&&!this.drives.hasDirectory(copy))return target;
  }

  /** C streams share RFile exclusions, SID checks and I/O budget. A
   * negative session cannot alias a guest RFs or bad handle. */
  openStream(name:string,mode:'r'|'w'|'a',update:boolean){
    if(this.files.size>=64)return Err.NoMemory;
    const source=this.target(name);
    if(typeof source==='number')return source;
    const copy=source.readOnly?this.streamCopy(source.path):undefined;
    const file=copy?.size===undefined?source:copy;
    const readable=mode==='r'||update,writable=mode!=='r'||update;
    if(mode==='r'&&source.size===undefined)return Err.NotFound;
    if(writable&&source.readOnly&&!copy)return Err.AccessDenied;
    if(writable&&mode!=='w'&&(file.size??0)>SymbianDrives.maxFileSize)return Err.TooBig;
    const path=writable&&copy?copy.path:file.path;
    const paths=path===source.path?[path]:[source.path,path];
    if(this.files.size+paths.length>64)return Err.NoMemory;
    for(const other of this.files.values())if(paths.includes(other.path)&&(writable||!other.shared))return Err.InUse;
    let size=file.size??0,current=file.path;
    if(mode==='w'||source.size===undefined){
      try{this.drives.write(path,new Uint8Array());}
      catch(error){return error instanceof DriveFullError?Err.DiskFull:Err.AccessDenied;}
      this.changed(source.path,6);
      size=0;
      current=path;
    }
    const locks=paths.map(path=>{
      const handle=this.next++;
      this.files.set(handle,{session:-1,path,position:0,writable,shared:!writable});
      return handle;
    });
    return {
      readable,writable,get size(){return size;},
      read:(position:number,count:number)=>{
        if(!readable||!this.files.has(locks[0])||!Number.isSafeInteger(position)||!Number.isSafeInteger(count)||
           position<0||count<0||position+count>size)return;
        this.charge(count);
        return this.drives.read(current,position,count);
      },
      write:(position:number,bytes:Uint8Array)=>{
        if(!writable||!this.files.has(locks[0]))return Err.BadHandle;
        if(mode==='a')position=size;
        if(!Number.isSafeInteger(position)||position<0)return Err.Argument;
        if(!bytes.length)return position;
        const error=this.writeAt(path,position,bytes,current);
        if(error)return error;
        current=path;
        if(path!==source.path)this.changed(source.path,32);
        const next=position+bytes.length;
        size=Math.max(size,next);
        return next;
      },
      close:()=>{for(const handle of locks)this.files.delete(handle);},
    };
  }

  /** An ESTOR dictionary keeps an exclusive lock through commit or rollback.
   * A SIS can ship initial settings in its own private tree. Keep those
   * bytes immutable and persist changes to a private copy on the same drive. */
  openDictionary(fs:number,name:number,limit:number){
    const session=this.session(fs);
    if(!session)return Err.BadHandle;
    const source=this.target(name,session);
    if(typeof source==='number')return source;
    if(this.drives.hasDirectory(source.path))return Err.AccessDenied;
    let target=source;
    if(source.readOnly){
      const prefix=source.path.slice(0,2)+this.drives.privatePath.slice(2);
      // Some ports ship editable initial settings under the pre-v3
      // application directory. Never alias arbitrary read-only card files.
      if(!/^[CE]:/i.test(source.path)||!this.drives.isInstalled(source.path))return Err.AccessDenied;
      const legacy=/^[CE]:\\system\\apps\\[^\\]+\\(.+)$/i.exec(source.path);
      if(!legacy&&!source.path.toLowerCase().startsWith(prefix.toLowerCase()))return Err.AccessDenied;
      const copy=prefix+(legacy?'retro-app-dict\\'+source.path.slice('C:\\system\\apps\\'.length):
        'retro-dict\\'+source.path.slice(prefix.length));
      if(copy.length>256)return Err.BadName;
      target=this.drives.stat(copy);
      if(target.readOnly||this.drives.hasDirectory(copy))return Err.AccessDenied;
    }
    const initial=target.size!==undefined?target:source;
    if((initial.size??0)>limit)return Err.TooBig;
    const paths=source===target?[target.path]:[source.path,target.path];
    if(this.files.size+paths.length>64)return Err.NoMemory;
    for(const open of this.files.values())
      if(paths.some(path=>path.toLowerCase()===open.path.toLowerCase()))return Err.InUse;
    this.charge(initial.size??0);
    const data=this.drives.read(initial.path);
    if(data?.length!==initial.size)return Err.General;
    const locks=paths.map(path=>{
      const handle=this.next++;
      this.files.set(handle,{session:-1,path,position:0,writable:false,shared:false});
      return handle;
    });
    return {
      data,
      close:()=>{for(const handle of locks)this.files.delete(handle);},
      commit:(bytes:Uint8Array)=>{
        if(!this.lookup(session)||!this.files.has(locks[0]))return Err.BadHandle;
        if(bytes.length>limit)return Err.TooBig;
        this.charge(bytes.length);
        try{this.drives.write(target.path,bytes);}
        catch(error){return error instanceof DriveFullError?Err.DiskFull:Err.AccessDenied;}
        this.changed(target.path,6|32);
        return 0;
      },
    };
  }

  exists(fs:number,address:number){
    const session=this.session(fs);
    if(!session)return false;
    const name=this.absolute(address,session,true);
    if(typeof name==='number')return false;
    try{return this.drives.hasDirectory(name)||this.drives.stat(name).size!==undefined;}
    catch{return false;}
  }

  // BAUTILS.CPP: PathExists requires a drive and a trailing separator.
  // FolderExists accepts the session drive and ignores a valid leaf name.
  pathExists(fs:number,address:number,folder=false){
    const session=this.session(fs);
    if(!session||(this.cpu.u32(address)&0x0fffffff)>256)return false;
    const name=this.des.read16(address);
    if(!name||name.includes('/')||(!folder&&(!/^[a-z]:\\/i.test(name)||!name.endsWith('\\'))))return false;
    const path=this.resolveName(name,session);
    if(typeof path==='number')return false;
    try{
      if(path.endsWith('\\'))return this.drives.hasDirectory(path);
      this.drives.stat(path); // reject malformed names even when ignoring the leaf
      return this.drives.hasDirectory(path.slice(0,path.lastIndexOf('\\')+1));
    }catch{return false;}
  }

  // BaflUtils delegates to CFileMan. Restrict these operations to one
  // explicit file. Recursive and wildcard requests must never partly apply.
  fileOperation(n:number,fs:number,source:number,target:number,flags:number){
    const session=this.session(fs);
    if(!session)return Err.BadHandle;
    if(n===256)flags=target;
    if(flags&~1)return Err.NotSupported;
    const from=this.target(source,session);
    if(typeof from==='number')return from;
    if(from.size===undefined)return Err.NotFound;
    const copy=n===288;
    if(!copy&&from.readOnly)return Err.AccessDenied;
    for(const file of this.files.values())
      if(file.path===from.path&&(!copy||!file.shared))return Err.InUse;
    if(n===256){
      if(!this.drives.remove(from.path))return Err.NotFound;
      this.changed(from.path,6);
      return 0;
    }
    const name=this.absolute(target,session);
    if(typeof name==='number')return name;
    let to;
    try{
      const path=name.endsWith('\\')?name+from.path.split('\\').at(-1):name;
      if(path.length>256)return Err.BadName;
      to=this.drives.stat(path);
    }catch{return Err.BadName;}
    if(to.readOnly)return Err.AccessDenied;
    // CFileMan::Move can cross drives. Rename retains its volume boundary.
    if(!copy&&n!==139&&to.path[0]!==from.path[0])return Err.Argument;
    if(to.size!==undefined&&!(flags&1))return Err.AlreadyExists;
    if(to.path===from.path)return copy?Err.InUse:0;
    for(const file of this.files.values())if(file.path===to.path)return Err.InUse;
    this.charge(from.size);
    const bytes=this.drives.read(from.path)!;
    // Stage both changes together. A rejected destination must not delete
    // the source or emit successful change notifications.
    try{
      if(copy)this.drives.write(to.path,bytes);
      else this.drives.updateFiles([[from.path,null],[to.path,bytes]]);
    }catch{return Err.AccessDenied;}
    if(!copy)this.changed(from.path,6);
    this.changed(to.path,6);
    return 0;
  }

  readResource(name:number,session=0,limit=Infinity):Uint8Array|number {
    const file=this.target(name,session,true);
    if(typeof file==='number')return file;
    if(file.size===undefined)return Err.NotFound;
    if(file.size>limit)return Err.TooBig;
    this.charge(file.size);
    return this.drives.read(file.path)!;
  }

  /** Replace a generated resource atomically. Services without an explicit
   * RFs resolve relative names under the same private path as readResource. */
  writeResource(name:number,resource:{size:number;encode:()=>Uint8Array},session=0){
    if(session&&!this.lookup(session))return Err.BadHandle;
    const file=this.target(name,session);
    if(typeof file==='number')return file;
    if(file.readOnly||this.drives.hasDirectory(file.path))return Err.AccessDenied;
    for(const other of this.files.values())if(other.path===file.path)return Err.InUse;
    if(!Number.isSafeInteger(resource.size)||resource.size<0)return Err.Argument;
    if(resource.size>SymbianDrives.maxFileSize)return Err.TooBig;
    this.charge(resource.size);
    const bytes=resource.encode();
    if(bytes.length!==resource.size)return Err.Argument;
    // The drive owns quota accounting: private E: paths retain their own
    // storage budget even while public E: files are served by a shared card.
    try{this.drives.write(file.path,bytes);}
    catch(error){return error instanceof DriveFullError?Err.DiskFull:Err.AccessDenied;}
    this.changed(file.path,6|32);
    return 0;
  }

  private open(ordinal:number, address:number, fs:number, name:number, mode:number) {
    const session = this.session(fs);
    if (!session || !address) return Err.BadHandle;
    this.cpu.range(address,8);
    if (this.files.has(this.cpu.u32(address+4))) return Err.InUse;
    if (this.files.size>=64) return Err.NoMemory;
    const file = this.target(name,session,ordinal===93&&!(mode&0x200));
    if (typeof file==='number') return file;
    if (ordinal===93 && file.size===undefined) return Err.NotFound;
    if (ordinal===105 && file.size!==undefined) return Err.AlreadyExists;
    const writable = ordinal!==93 || !!(mode&0x200); // Create/Replace imply EFileWrite.
    const target=file.readOnly?this.streamCopy(file.path):undefined;
    if (writable && file.readOnly&&!target) return Err.AccessDenied;
    const copy=target&&(writable||target.size!==undefined)?target:undefined;
    if(copy&&this.files.size>=63)return Err.NoMemory;
    // Permit shared readers. This subset serializes all writes.
    const shared = !writable && (mode&3)!==0;
    for (const other of this.files.values())
      if ((other.path===file.path||other.path===copy?.path) && !(shared && other.shared)) return Err.InUse;
    if (ordinal!==93) {
      try { this.drives.write(copy?.path??file.path,new Uint8Array()); }
      catch(error) { return error instanceof DriveFullError?Err.DiskFull:Err.AccessDenied; }
      this.changed(file.path,6);
    }
    const handle = this.next++;
    const open:OpenFile={session,path:file.path,position:0,writable,shared};
    this.files.set(handle,open);
    if(copy){
      const lock=this.next++;
      open.copy={path:copy.path,lock,present:ordinal!==93||copy.size!==undefined};
      this.files.set(lock,{session:-1,path:copy.path,position:0,writable:false,shared});
    }
    // RSubSessionBase is an RSessionBase followed by its subsession handle.
    this.cpu.u32(address,session);
    this.cpu.u32(address+4,handle);
    return 0;
  }

  private charge(count:number) {
    if (count>this.remaining) throw Error('S60 文件操作超过预算');
    this.remaining-=count;
  }

  // RFs/RFile::SetAtt ignore volume, directory and remote bits. Writable
  // virtual files have none of the mutable DOS attributes, so clearing
  // these flags needs no change. Never report an unsupported change as saved.
  private setAtt(set:number,clear:number){
    if(set&clear)return Err.Argument;
    return set&~0x118?Err.NotSupported:0;
  }

  // An ESTOR compressed field is delimited by decoded UTF-16 length. Read
  // ahead in bounded chunks, advancing the RFile only for consumed bytes.
  readStream(address:number,consume:(next:()=>number|undefined)=>void){
    const file=this.files.get(this.cpu.u32(address+4));
    if(!file || file.session!==this.session(address))return Err.BadHandle;
    const path=readPath(file),size=this.drives.stat(path).size;
    if(size===undefined)return Err.NotFound;
    let chunk:Uint8Array|undefined,index=0;
    consume(()=>{
      if(!chunk||index===chunk.length){
        if(file.position>=size)return;
        const count=Math.min(256,size-file.position);
        this.charge(count);
        chunk=this.drives.read(path,file.position,count);
        if(!chunk?.length)return;
        index=0;
      }
      file.position++;
      return chunk[index++];
    });
    return 0;
  }

  private read(file:OpenFile, output:number, length?:number) {
    const capacity = this.cpu.u32(output+4);
    if (length!==undefined && length<0) return Err.Argument;
    if (capacity>this.cpu.size || (length!==undefined && length>capacity)) return Err.Overflow;
    const path=readPath(file),size=this.drives.stat(path).size;
    if (size===undefined) return Err.NotFound;
    const n = Math.max(0,Math.min(length ?? capacity,size-file.position));
    this.charge(n);
    const bytes = this.drives.read(path,file.position,n)!;
    if(!this.des.writeBytes(output,[bytes]))return Err.Overflow;
    file.position+=bytes.length;
    if(bytes.length)this.onRead?.(bytes.length);
    return 0;
  }

  private write(file:OpenFile, input:number, length?:number) {
    if (!file.writable) return Err.AccessDenied;
    const available = this.cpu.u32(input)&0x0fffffff;
    const n = length ?? available;
    if (n<0 || n>available) return Err.Argument;
    if (file.position+n>SymbianDrives.maxFileSize) return Err.TooBig;
    if (!n) return 0;
    const {ptr}=this.des.source(input,1);
    this.des.charge(n);
    const result=this.writeAt(file.copy?.path??file.path,file.position,this.cpu.read(ptr,n),readPath(file));
    if(!result){
      file.position+=n;
      if(file.copy){file.copy.present=true;this.changed(file.path,32);}
    }
    return result;
  }

  private writeAt(path:string,position:number,input:Uint8Array,current=path){
    const end=position+input.length;
    if(end>SymbianDrives.maxFileSize)return Err.TooBig;
    if(!input.length)return 0;
    const size = this.drives.stat(current).size;
    if (size===undefined) return Err.NotFound;
    // The drives API commits a complete replacement. Charge that cost even
    // if the guest keeps overwriting one byte in a large file.
    const nextSize = Math.max(size,end);
    this.charge(nextSize);
    // A complete overwrite needs no read-back (including for a mounted card).
    let bytes=input;
    if(position||end<size){
      bytes=new Uint8Array(nextSize);
      bytes.set(this.drives.read(current)!);
      bytes.set(input,position);
    }
    try { this.drives.write(path,bytes); }
    catch(error){return error instanceof DriveFullError?Err.DiskFull:Err.AccessDenied;}
    this.changed(path,32);
    return 0;
  }

  // TFileText (f32file.h / cl_ftext.cpp). The RFile copy shares its
  // subsession with the caller. Keep look-ahead bytes in the inline TBuf.
  private textFile(n:number,self:number,arg:number){
    const {cpu,des,drives}=this,ref=self+12,buf=self+20,start=buf+8;
    cpu.range(self,284);
    const reset=()=>{
      cpu.u32(self,start);cpu.u32(self+4,start);
      des.initBuf8(buf,256);
    };
    if(n===174||n===175){cpu.fill(self,0,20);reset();return self;}
    if(n===170)cpu.write(ref,cpu.read(arg,8));
    const file=this.files.get(cpu.u32(ref+4));
    if(!file||file.session!==this.session(ref))return Err.BadHandle;
    if(n===170){
      reset();cpu.u32(self+8,file.position?1:0);
      return 0;
    }
    const path=readPath(file),size=drives.stat(path).size;
    if(size===undefined)return Err.NotFound;
    if(n===172||n===173){
      if(n===172&&arg!==1&&arg!==3)return Err.Argument;
      reset();
      file.position=n===172&&arg===1?0:size;
      cpu.u32(self+8,file.position?1:0);
      if(n===172)return 0;
      if(!file.writable)return Err.AccessDenied;
      const {ptr,length}=des.source(arg,2),total=size+2*length+2;
      if(total>SymbianDrives.maxFileSize)return Err.TooBig;
      this.charge(total);
      const bytes=new Uint8Array(total);
      bytes.set(drives.read(path)!);
      bytes.set(cpu.read(ptr,2*length),size);
      bytes[total-2]=10;
      try{drives.write(file.copy?.path??file.path,bytes);}catch{return Err.DiskFull;}
      if(file.copy)file.copy.present=true;
      file.position=total;
      this.changed(file.path,32);
      return 0;
    }
    let next=cpu.u32(self),end=cpu.u32(self+4),state=cpu.u32(self+8);
    if(next<start||end>start+256||next>end||(next|end)&1||state>2)return Err.Argument;
    const limit=cpu.u32(arg+4);
    let text='',length=0,cr=false,terminated=false;
    const append=(ch:number)=>{if(length++<limit)text+=String.fromCharCode(ch);};
    for(;;){
      if(next===end){
        const count=Math.min(256,size-file.position)&~1;
        if(count<2)break;
        this.charge(count);
        cpu.write(start,drives.read(path,file.position,count)!);
        file.position+=count;next=start;end=start+count;
        cpu.u32(buf,0x30000000|count);
      }
      let ch=cpu.u16(next);next+=2;
      if(!state){
        state=ch===0xfffe?2:1;
        if(ch===0xfeff||ch===0xfffe)continue;
      }
      if(state===2)ch=(ch>>>8)|(ch<<8&0xff00);
      if(cr&&ch!==10)append(13);
      cr=ch===13;
      if(ch===10||ch===0x2028||ch===0x2029){terminated=true;break;}
      if(!cr)append(ch);
    }
    if(cr)append(13);
    cpu.u32(self,next);cpu.u32(self+4,end);cpu.u32(self+8,state);
    des.write16(arg,text);
    return length>limit?Err.TooBig:!length&&!terminated?-25:0;
  }

  // Reuse the checked descriptor constructors and Mid() instead of
  // duplicating pointer resolution for each of the Symbian descriptor kinds.
  private descriptor(ordinal:number,...args:number[]) {
    const saved = args.map((_,i)=>this.cpu.reg(i));
    try {
      args.forEach((v,i)=>this.cpu.reg(i,v));
      return this.des.call(ordinal)!;
    } finally {
      saved.forEach((v,i)=>this.cpu.reg(i,v));
    }
  }

  // RFs::Parse supplies the session path after both caller specifications.
  parseForSession(self:number,source:number,related:number|string,session:number){
    return this.parse(115,self,source,[source,related,this.sessionPath(session)]);
  }

  // Avkon aknutils.cpp: TParse::Set with the EXE's DriveAndPath as
  // related specification. Never inherit the executable's name or suffix.
  completeWithAppPath(target:number,exe:string){
    const base=components(exe),path=components(this.des.read16(target));
    if(!base||!path)return Err.BadName;
    path[0]||=base[0];
    path[1]||=base[1];
    const full=path.join('');
    if(full.length>256||path.some(p=>p.length>255))return Err.BadName;
    if(full.length>this.cpu.u32(target+4))return Err.Overflow;
    this.des.write16(target,full);
    return 0;
  }

  // BAUTILS.CPP: DriveAndPathFromFullName uses TParsePtrC without an
  // RFs session. The TFileName result is returned by value through R0.
  driveAndPath(out:number,input:number){
    const text=this.des.read16(input),parts=components(text);
    if(!parts||text.length>256||parts.some(part=>part.length>255))throw Error('S60 TParsePtrC 文件名无效');
    this.des.initBuf16(out,256);
    this.des.write16(out,parts[0]+parts[1]);
    return out;
  }

  private parse(ordinal:number, self:number, source:number,specs?:(number|string)[]) {
    const {cpu,des} = this;
    if (!source) return Err.BadName;
    const copy = ordinal===115 || ordinal===117;
    const mutable = ordinal!==12 && ordinal!==13;
    const target = self+parseHeader;
    const sources = specs??(copy ? [source,cpu.reg(2),cpu.reg(3)] : [source]);
    const parts = ['','','',''];
    let present = 0;
    for (const address of sources) {
      if (!address) continue;
      if (typeof address==='number'&&(cpu.u32(address)&0x0fffffff)>256) return Err.BadName;
      const fields = components(typeof address==='string'?address:des.read16(address));
      if (!fields) return Err.BadName;
      for (let i=0;i<4;i++) {
        if (address===source && fields[i]) present |= 1<<i;
        parts[i] ||= fields[i];
      }
    }
    const text = parts.join(''), leaf = parts[2]+parts[3];
    if (text.length>256 || parts.some(p=>p.length>255)) return Err.BadName;
    let flags = parts[1]==='\\' ? 8 : 0;
    if (/[?*]/.test(parts[2])) flags |= 1|4;
    if (/[?*]/.test(parts[3])) flags |= 2|4;
    if (leaf.includes('?')) flags |= 16;
    if (leaf.includes('*')) flags |= 32;
    if (ordinal===117 && (flags&4)) return Err.BadName;
    if (copy) {
      des.write16(target,text);
    } else {
      cpu.fill(self,0,parseHeader);
      cpu.u16(self+4,Number(mutable));
      if (mutable) {
        if ((cpu.u32(source)>>>28)<2) throw Error('TParsePtr 要求可写描述符');
        this.descriptor(1027,target,this.descriptor(1807,source),text.length,cpu.u32(source+4));
      } else this.descriptor(1171,target,source);
    }
    cpu.u16(self+6,flags);
    let pos = 0;
    for (let i=0;i<4;i++) {
      const length = parts[i].length;
      cpu.u32(self+8+i*4,(pos&255)|(length<<8)|(((present>>i)&1)<<16));
      pos+=length;
    }
    return 0;
  }

  // fileserver/sfsrv/cl_parse.cpp: insert before the filename. Preserve
  // explicit-field bits from Set(), even when its path came from defaults.
  private addDir(self:number,name:number){
    const {cpu,des}=this,buffer=self+parseHeader;
    const units=cpu.u32(name)&0x0fffffff;
    if(!units)return 0;
    if(!cpu.u16(self+4))throw Error('S60 TParsePtrC 文件名只读');
    const length=cpu.u32(buffer)&0x0fffffff,extra=units+1;
    if(length+extra>Math.min(cpu.u32(buffer+4),256))return Err.General;
    const directory=des.read16(name);
    if(directory.includes('\\'))return Err.BadName;
    const text=des.read16(buffer),at=cpu.u32(self+16)&255;
    if(at>length)return Err.BadName;
    des.write16(buffer,text.slice(0,at)+directory+'\\'+text.slice(at));
    // SField::len and SField::pos are individual TUint8 fields.
    for(const offset of [13,16,20])cpu.write(self+offset,[cpu.read(self+offset,1)[0]+extra]);
    cpu.u16(self+6,cpu.u16(self+6)&~8);
    return 0;
  }

  private pathField(ordinal:number,a:number,b:number) {
    // TPtrC16 values use an implicit result pointer in r0 and this in r1.
    // FullName and NameBuf(C) return a descriptor reference directly.
    const fields = ordinal===190 ? [2,3] : ordinal===195 ? [0,1] :
      ordinal>=198 && ordinal<=201 ? [201-ordinal] : undefined;
    if (fields) {
      const start = this.cpu.u32(b+8+fields[0]*4)&255;
      const count = fields.reduce((n,i)=>n+((this.cpu.u32(b+8+i*4)>>>8)&255),0);
      return this.descriptor(2105,a,b+parseHeader,start,count);
    }
    const flags = this.cpu.u16(a+6);
    const present = (i:number)=>(this.cpu.u32(a+8+i*4)>>>16)&1;
    switch (ordinal) {
      case 188:return present(3);
      case 189:return flags&1;
      case 191:return flags&32;
      case 192:return flags&16;
      case 193:return present(2);
      case 194:return present(1);
      case 196:return present(0);
      case 197:return present(2)|present(3);
      case 202:return flags&8;
      case 203:return flags&4;
      case 205:return flags&2;
    }
  }

  call(ordinal:number,a=this.cpu.reg(0),b=this.cpu.reg(1),c=this.cpu.reg(2)):number|undefined {
    const {cpu,des,drives} = this;
    if(ordinal>=170&&ordinal<=175)return this.textFile(ordinal,a,b);
    if (ordinal>=188 && ordinal<=205 && ordinal!==204) return this.pathField(ordinal,a,b);
    switch (ordinal) {
      case 8:return this.addDir(a,b);
      case 12: case 13: case 185: case 186:
        if (this.parse(ordinal,a,b)!==0) throw Error('S60 TParsePtr 文件名无效');
        return a;
      case 118: case 119:
        cpu.fill(a,0,parseHeader);
        cpu.u16(a+4,1);
        des.initBuf16(a+parseHeader,256);
        return a;
      case 115: case 117: return this.parse(ordinal,a,b);
      case 116: case 184: case 204: case 206: case 273: case 274: return a+parseHeader;
      case 2:case 4:case 6: {
        const ch=des.read16(b)[0];
        if(!ch||!/[a-z]/i.test(ch))throw Error('S60 盘符无效');
        cpu.u32(a,ch.toUpperCase().charCodeAt(0)-65);return a;
      }
      case 3:case 5:case 7:
        if(b>=26)throw Error('S60 盘符无效');
        cpu.u32(a,b);return a;
      case 187:{ // TDriveUnit::Name returns a TBuf<2> via the hidden R0 argument.
        const drive=cpu.u32(b);
        if(drive>=26)throw Error('S60 盘符无效');
        des.initBuf16(a,2);
        des.write16(a,String.fromCharCode(65+drive)+':');
        return a;
      }
      case 16:cpu.fill(a,0,556);return a;
      case 245:{ // RFs::DriveList(TDriveList&) returns low attribute bytes.
        if(!this.session(a))return Err.BadHandle;
        let list='';
        for(let i=0;i<26;i++)list+=String.fromCharCode(this.driveInfo(i)?.attributes??0);
        des.write8(b,list);
        return 0;
      }
      case 232: case 240:{ // RFs::Drive / Volume share the TDriveInfo prefix.
        const session=this.session(a);
        if(!session)return Err.BadHandle;
        const current=c===0x7fffffff||(ordinal===240&&(c|0)===-1);
        const drive=current?this.sessionPath(session)[0].toUpperCase().charCodeAt(0)-65:c;
        if(drive<0||drive>=26)return Err.BadName;
        const info=this.driveInfo(drive);
        // Drive succeeds with EMediaNotPresent for an empty A-Z slot.
        // Only Volume requires mounted media. Battery and bus are both 0.
        if(ordinal===240&&!info)return Err.NotReady;
        cpu.fill(b,0,ordinal===232?20:556);
        if(!info)return 0;
        cpu.u32(b,info.type);
        cpu.u32(b+8,info.attributes);
        cpu.u32(b+12,info.media);
        if(ordinal===232)return 0;
        const {capacity,free}=drives.volume(drive);
        cpu.u32(b+24,capacity);
        cpu.u32(b+28,Math.floor(capacity/0x100000000));
        cpu.u32(b+32,free);
        cpu.u32(b+36,Math.floor(free/0x100000000));
        return 0;
      }
      case 24:{
        const drive=(a|32)-97;
        if(drive<0||drive>=26||a>127)return Err.Argument;
        cpu.u32(b,drive);return 0;
      }
      case 26: // static RFs::DriveToChar
        if (a>25) return Err.Argument;
        cpu.u32(b,65+a);
        return 0;
      case 32:return Number(a>=0&&a<26||a===0x7fffffff); // RFs::IsValidDrive includes KDefaultDrive.
      case 225:case 359:{ // RFs::ReadFileSection, 32-bit or aligned 64-bit position.
        const session=this.session(a);
        if(!session)return Err.BadHandle;
        const high=ordinal===359?cpu.reg(3)|0:c>>31;
        if(high<0)return Err.Argument;
        if(high||c>0x7fffffff)return Err.TooBig;
        const output=cpu.argument(ordinal===359?4:3),length=cpu.argument(ordinal===359?5:4)|0;
        if(!length){des.write8(output,'');return 0;}
        const source=this.target(b,session);
        if(typeof source==='number')return source;
        const copy=source.readOnly?this.streamCopy(source.path):undefined;
        const file=copy?.size===undefined?source:copy;
        if(file.size===undefined)return Err.NotFound;
        return this.read({session,path:file.path,position:Math.min(c,file.size),writable:false,shared:true},output,length);
      }
      case 268:case 269:case 270:case 271:case 272:
        return cpu.u32(a)&[1,16,2,4,32][ordinal-268]; // TEntry::IsReadOnly, Dir, Hidden, System, Archive
      case 68: return this.connect(a);
      case 33:case 34:{
        const session=this.session(a);
        if(this.notifications.has(c)||this.notifications.size>=64)throw Error('S60 文件通知过多或重复');
        cpu.range(c,8);
        const path=!session?Err.BadHandle:ordinal===33?'':this.absolute(cpu.reg(3),session);
        if(typeof path==='number'||b&~127){
          this.complete(c,typeof path==='number'?path:Err.Argument);return 0;
        }
        try{if(path)drives.hasDirectory(path);}catch{this.complete(c,Err.BadName);return 0;}
        // cl_cli.cpp maps the legacy zero TNotifyType to ENotifyEntry.
        this.notifications.set(c,{session,path:path.toLowerCase(),mask:b||2});
        setRequestStatus(cpu,c,pending);
        return 0;
      }
      case 56:
        if(this.notifications.get(b)?.session===this.session(a))this.complete(b,-3);
        return 0;
      case 57:{
        const session=this.session(a);
        for(const [status,watch] of this.notifications)if(watch.session===session)this.complete(status,-3);
        return 0;
      }
      case 52:case 58:{
        const session=this.session(a);
        if(!session)return Err.BadHandle;
        if(b>25)return Err.BadName;
        if(!this.driveInfo(b))return Err.NotReady;
        const path=String.fromCharCode(65+b)+':'+drives.privatePath.slice(2);
        if(ordinal===58){
          // SetSessionToPrivate does not create the directory.
          this.sessions.get(session)!.path=path;
          return 0;
        }
        if(drives.hasDirectory(path))return 0;
        const result=drives.makeDirectory(path,true);
        if(!result)this.changed(path,10);
        return result;
      }
      case 44:{
        const session=this.session(a);
        if(!session)return Err.BadHandle;
        const path=this.absolute(b,session);
        if(typeof path==='number')return path;
        if(!path.endsWith('\\'))return Err.BadName;
        try{drives.hasDirectory(path);}catch{return Err.BadName;}
        this.sessions.get(session)!.path=path;
        return 0;
      }
      case 111:cpu.fill(a,0,544);return a;
      case 234:case 235:{ // RFs::Parse, optional related name precedes the session path.
        const session=this.session(a);
        if(!session)return Err.BadHandle;
        return ordinal===234?this.parseForSession(c,b,0,session):this.parseForSession(cpu.reg(3),b,c,session);
      }
      case 210:{ // RFs::IsFileOpen observes all sessions, including Open C streams.
        const session=this.session(a);
        if(!session)return Err.BadHandle;
        const name=this.absolute(b,session);
        if(typeof name==='number')return name;
        try{if(drives.hasDirectory(name)){cpu.u32(c,0);return 0;}}
        catch{return Err.BadName;}
        const target=this.target(b,session);
        if(typeof target==='number')return target;
        cpu.u32(c,Number([...this.files.values()].some(open=>open.path===target.path)));
        return 0;
      }
      case 63: case 70: case 231: case 233: { // RFs::MkDir, MkDirAll, Att, Entry
        if(!this.session(a))return Err.BadHandle;
        const path=this.absolute(b,this.session(a),ordinal>=231);
        if(typeof path==='number')return path;
        if(ordinal<231){
          // RFs::MkDirAll ignores the filename, including the leaf in a
          // relative filename resolved under the session's private path.
          const dir=ordinal===70?path.slice(0,path.lastIndexOf('\\')+1):path;
          const result=drives.makeDirectory(dir,ordinal===70);
          if(!result)this.changed(dir,10);
          return result;
        }
        const entry=this.entryAt(path);
        if(typeof entry==='number')return entry;
        const att=entry.size===undefined?0x10:entry.readOnly?1:0;
        if(ordinal===233){
          const name=path.replace(/\\$/,'').split('\\').at(-1)!;
          cpu.fill(c,0,544);
          cpu.u32(c+4,entry.size??0);cpu.u32(c+28,name.length);
          for(let i=0;i<name.length;i++)cpu.u16(c+32+2*i,name.charCodeAt(i));
        }
        cpu.u32(c,att);
        return 0;
      }
      case 27: // RFs::PrivatePath omits the drive.
      case 216: // RFs::SessionPath includes the drive used by relative opens.
        if (!this.session(a)) return Err.BadHandle;
        des.write16(b,ordinal===27?drives.privatePath.slice(2):this.sessionPath(this.session(a)));
        return 0;
      case 67: { // RFs::SetAtt. The virtual disk has no mutable DOS attributes.
        if(!this.session(a))return Err.BadHandle;
        const file=this.target(b,this.session(a));
        if(typeof file==='number')return file;
        if(file.size===undefined)return Err.NotFound;
        if(file.readOnly)return Err.AccessDenied;
        return this.setAtt(c,cpu.reg(3));
      }
      case 66:return this.fileOperation(66,a,b,c,0); // RFs::Rename, no overwrite
      case 69:return this.fileOperation(69,a,b,c,1); // RFs::Replace, same-volume atomic overwrite
      case 65: { // RFs::Delete
        if (!this.session(a)) return Err.BadHandle;
        const file = this.target(b,this.session(a));
        if (typeof file==='number') return file;
        if (file.size===undefined) return Err.NotFound;
        if (file.readOnly) return Err.AccessDenied;
        for (const other of this.files.values()) if (other.path===file.path) return Err.InUse;
        if(!drives.remove(file.path))return Err.NotFound;
        this.changed(file.path,6);return 0;
      }
      case 93: case 105: case 108: return this.open(ordinal,a,b,c,cpu.reg(3));
      case 96: case 107: case 109: case 263: case 264: case 300: case 305: break;
      default: if(!(ordinal>=97&&ordinal<=104||ordinal>=255&&ordinal<=262))return undefined;
    }

    const handle = a && cpu.u32(a+4), file = this.files.get(handle);
    if(ordinal>=97&&ordinal<=104||ordinal>=255&&ordinal<=262){
      // Each family has the same eight overloads. A RAM file operation
      // can finish immediately, including an asynchronous error.
      const read=ordinal>=255,mode=ordinal-(read?255:97);
      // ESTOR may supply a descriptor directly, independently of CPU registers.
      const buffer=mode&4?c:b;
      const length=mode&2?(mode&4?cpu.reg(3):c)|0:undefined;
      const status=mode&1?(mode&6?cpu.argument((mode&6)===6?4:3):c):0;
      if(mode&1)cpu.range(status,8);
      let result:number=Err.BadHandle;
      if(file&&file.session===this.session(a)){
        if(mode&4&&(b|0)<0)result=Err.Argument;
        else{
          if(mode&4)file.position=b;
          result=read?this.read(file,buffer,length):this.write(file,buffer,length);
        }
      }
      if(!(mode&1))return result;
      setRequestStatus(cpu,status,result);
      return 0;
    }
    if (!file || file.session!==this.session(a)) return ordinal===300 ? 0 : Err.BadHandle;
    switch (ordinal) {
      case 96: return 0; // Flush. Writes commit synchronously to the virtual disk.
      case 107: return file.writable?this.setAtt(b,c):Err.AccessDenied;
      case 109: { // RFile::SetSize
        if(!file.writable)return Err.AccessDenied;
        if((b|0)<0)return Err.Argument;
        if(b>SymbianDrives.maxFileSize)return Err.TooBig;
        this.charge(b);
        const data=new Uint8Array(b);
        const prefix=drives.read(readPath(file),0,b);
        if(!prefix)return Err.NotFound;
        data.set(prefix);
        try{drives.write(file.copy?.path??file.path,data);}
        catch{return Err.DiskFull;}
        if(file.copy)file.copy.present=true;
        file.position=Math.min(b,file.position);
        this.changed(file.path,16);
        return 0;
      }
      case 263: { // Seek. ESeekAddress would require a memory-mapped ROM.
        if (!b) return Err.NotSupported;
        const n = cpu.u32(c)|0;
        if (b>3 || (b===1 && n<0)) return Err.Argument;
        const size = drives.stat(readPath(file)).size;
        if (size===undefined) return Err.NotFound;
        const base = b===1 ? 0 : b===2 ? file.position : size;
        file.position = Math.max(0,Math.min(size,base+n));
        if (b!==1) cpu.u32(c,file.position);
        return 0;
      }
      case 264: {
        const size = drives.stat(readPath(file)).size;
        if (size===undefined) return Err.NotFound;
        cpu.u32(b,size);
        return 0;
      }
      case 300: // RFile::Close
        this.files.delete(handle);
        if(file.copy)this.files.delete(file.copy.lock);
        cpu.fill(a,0,8);
        return 0;
      case 305: des.write16(b,file.path); return 0;
    }
  }
}
