import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {SymbianDrives} from './drives';
import type {FileServer} from './file-server';
import {findFile} from './find-file';
import {uidCheck} from './permanent-store';
import type {S60Link} from './linker';

// SymbianSource fileserver/{eabi/efsrvu.def,inc/f32file.h,sfsrv/cl_scan.cpp}.
// This scanner only traverses the package's virtual drives. It never resolves
// guest paths as URLs or paths on the host.
const directory=0x10, exclusive=0x40000000, exclude=0x08000000;
interface Entry {name:string; size:number; att:number;uids?:number[];modified?:bigint}
interface Job {path:string; visited?:boolean}
interface Scan {
  fs:number;
  handle:number;
  root:string;
  current:string;
  pattern:string;
  mask:number;
  sort:number;
  down:boolean;
  stack:Job[];
}

// Avoid translating an untrusted wildcard expression into a regular expression.
export function matches(pattern:string,name:string) {
  let p=0,i=0,star=-1,retry=0;
  while (i<name.length) {
    if (pattern[p]==='?' || pattern[p]===name[i]) {p++;i++;}
    else if (pattern[p]==='*') {star=p++;retry=i;}
    else if (star>=0) {p=star+1;i=++retry;}
    else return false;
  }
  while (pattern[p]==='*') p++;
  return p===pattern.length;
}

function wanted(entry:Entry,scan:Scan) {
  const {mask,pattern}=scan;
  if (mask&exclusive) {
    if ((entry.att&mask)!==(mask&0x3f)) return false;
  } else if (mask&exclude) {
    if (entry.att&mask) return false;
  } else if ((entry.att&directory) && !(mask&directory)) return false;
  return matches(pattern,entry.name.toLowerCase());
}

function compare(a:Entry,b:Entry,sort:number) {
  const dir=(a.att&directory)-(b.att&directory);
  if (dir && sort&0x300) return sort&0x100 ? -dir : dir;
  const groupedDirs=(a.att&directory) && (sort&0x300);
  const descending=sort&(groupedDirs ? 0x800 : 0x400);
  const type=groupedDirs ? 1 : sort&255;
  if (!type) return 0;
  const x=a.name.toLowerCase(),y=b.name.toLowerCase();
  const order=(a:string,b:string)=>a<b ? -1 : a>b ? 1 : 0;
  const extension=(name:string)=>name.includes('.') ? name.slice(name.lastIndexOf('.')) : '';
  let delta=0;
  if (type===2) delta=order(extension(x),extension(y));
  if (type===3) delta=a.size-b.size;
  // Current mounted entries have zero TTime. Re-sorting a caller-edited
  // CDir must still respect the signed, 64-bit modification time.
  if (type===4) delta=Number((a.modified??0n)-(b.modified??0n));
  return (descending ? -1 : 1)*(delta || order(x,y));
}

export class Directory {
  private readonly managers=new Map<number,{fs:number;handle:number}>();
  private readonly scans=new Map<number,Scan>();
  private readonly lists=new Map<number,number[]>();
  private readonly tables=new Map<string,number>();
  private remainingDirs=2048;
  private remainingNames=32768;

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly drives:SymbianDrives,private readonly fs:FileServer,
              private readonly allocate:(size:number)=>number,private readonly free:(p:number)=>void,
              private readonly virtual:S60Link['virtual']) {}

  private object(type:'CDirScan'|'CDir'|'CFileMan',size:number) {
    let table=this.tables.get(type);
    if (!table) {
      table=this.allocate(12);
      if (!table) throw Error('S60 目录虚表内存不足');
      for (let i=0;i<3;i++) this.cpu.u32(table+4*i,this.virtual(type,i));
      this.tables.set(type,table);
    }
    const address=this.allocate(size);
    if (!address) throw Error('S60 目录内存不足');
    this.cpu.fill(address,0,size);
    this.cpu.u32(address,table);
    return address;
  }

  private setup(scan:Scan,name:number,mask:number,sort:number,down:number) {
    if (down>1 || (sort&255)>4 || sort&~0xfff || (sort&0x300)===0x300) return;
    if (mask&~(exclusive|exclude|0x3f) || (mask&exclusive && mask&exclude)) return;
    if ((this.cpu.u32(name)&0x0fffffff)>256) throw Error('S60 扫描路径过长');
    const raw=this.des.read16(name).replaceAll('/','\\');
    const session=this.fs.sessionPath(scan.handle);
    const drive=raw[1]===':' ? raw[0].toUpperCase() : session[0].toUpperCase();
    const rest=raw[1]===':' ? raw.slice(2) : raw;
    const path=(drive==='!' ? 'C' : drive)+':'+(rest.startsWith('\\') ? '' : session.slice(2))+rest;
    const split=path.lastIndexOf('\\')+1;
    const root=path.slice(0,split),pattern=path.slice(split).toLowerCase();
    if (path.length>256 || /[\x00-\x1f:"<>|]/.test(pattern)) throw Error('S60 扫描路径无效');
    if(!this.allowed(root))throw Error('S60 目录访问被拒绝');
    Object.assign(scan,{root,current:root,pattern:!pattern || pattern==='*.*' ? '*' : pattern,
      mask,sort,down:!!down,stack:[{path:root}]});
    return 0;
  }

  private allowed(root:string){
    const local=root.slice(2).toLowerCase();
    // Public guest folders can be opened by name even if they do not exist.
    // Keep root enumeration restricted. The private and system trees have
    // their own policy below, and drives.list validates every path component.
    const top=local.split('\\')[1];
    const publicFolder=top&&!['sys','private','system','resource'].includes(top);
    return local==='\\'||local==='\\private\\'||local.startsWith(this.drives.privatePath.slice(2))||
      root.toLowerCase()==='z:\\system\\install\\'||
      publicFolder||local.startsWith('\\resource\\')||local.startsWith('\\system\\apps\\')||
      local.startsWith('\\system\\data\\');
  }

  // Open C enumerates an existing directory without wildcards.
  listPath(path:string){
    // Validate the original name: a 256-unit path has no room for a slash.
    if(!this.allowed(path.endsWith('\\')?path:path+'\\')||!this.drives.hasDirectory(path))return;
    return this.entries(path,0);
  }

  private entries(path:string,sort:number,skipInvalid=false) {
    if (--this.remainingDirs<0) throw Error('S60 目录扫描超过预算');
    let names:string[];
    try{names=this.drives.list(path);}
    catch(error){if(skipInvalid)return [];throw error;}
    if(!path.endsWith('\\'))path+='\\';
    this.remainingNames-=names.length;
    if (this.remainingNames<0) throw Error('S60 目录条目超过预算');
    const entries:Entry[]=[];
    const local=path.slice(2).toLowerCase();
    for (const name of names) {
      const lower=name.toLowerCase();
      if(local==='\\'&&lower!=='private'&&lower!=='resource'&&
         !(this.drives.hasCard&&path[0].toUpperCase()==='E'&&lower!=='sys'))continue;
      if (local==='\\private\\' && local+lower+'\\'!==this.drives.privatePath.slice(2)) continue;
      const file=this.drives.stat(path+name);
      entries.push({name,size:file.size??0,att:file.size===undefined ? directory : file.readOnly ? 1 : 0});
    }
    if (sort) entries.sort((a,b)=>compare(a,b,sort));
    return entries;
  }

  // TFindFile requests all attributes, including directories, in name order.
  // Leave the output null on a miss, without allocating a temporary empty CDir.
  private findWild(path:string){
    const split=path.lastIndexOf('\\')+1,root=path.slice(0,split);
    if(!this.allowed(root))return 0;
    const leaf=path.slice(split).toLowerCase(),pattern=(!leaf||leaf==='*.*')?'*':leaf;
    const matchesHere=this.entries(root,1,true).filter(e=>matches(pattern,e.name.toLowerCase()));
    return matchesHere.length?this.list(matchesHere):0;
  }

  private next(scan:Scan,address:number,out:number) {
    this.cpu.u32(out,0);
    while (scan.stack.length) {
      const {path,visited}=scan.stack.pop()!;
      const entries=this.entries(path,scan.sort);
      if (!visited) {
        if (!scan.down) scan.stack.push({path,visited:true});
        for (let i=entries.length-1;i>=0;i--) {
          if (entries[i].att&directory) scan.stack.push({path:path+entries[i].name+'\\'});
        }
        if (!scan.down) continue;
      }
      scan.current=path;
      this.des.write16(address+32,path);
      // Even an empty directory returns a CDir. A null pointer ends the scan.
      this.cpu.u32(out,this.list(entries.filter(entry=>wanted(entry,scan))));
      return 0;
    }
    return 0;
  }

  private list(entries:Entry[]) {
    if (this.lists.size>=256) throw Error('S60 未释放的目录过多');
    // TEntry's fixed prefix is iAtt, iSize, TTime, TUidType, then a TBufC16
    // at +28. Store just the used name units and align the next record to 8.
    const length=(entry:Entry)=>32+Math.ceil(entry.name.length/4)*8;
    const address=this.object('CDir',entries.reduce((n,e)=>n+length(e),8));
    const pointers:number[]=[];
    let ptr=address+8;
    for (const entry of entries) {
      pointers.push(ptr);
      this.cpu.u32(ptr,entry.att);
      this.cpu.u32(ptr+4,entry.size);
      entry.uids?.forEach((uid,i)=>this.cpu.u32(ptr+16+4*i,uid));
      this.cpu.u32(ptr+28,entry.name.length);
      for (let i=0;i<entry.name.length;i++) this.cpu.u16(ptr+32+i*2,entry.name.charCodeAt(i));
      ptr+=length(entry);
    }
    this.lists.set(address,pointers);
    return address;
  }

  call(library:string,n:number,push:(ptr:number)=>void):number|undefined {
    const {cpu}=this;
    const a=cpu.reg(0),b=cpu.reg(1);
    if(library==='CFileMan'){
      if(n>1||!this.managers.delete(a))return;
      if(n===1)this.free(a);
      return a;
    }
    if (library==='CDirScan' || library==='CDir') {
      if (n>1) return;
      n=(library==='CDirScan' ? 131 : 86)-n;
    } else if (library!=='efsrv.dll') return;
    if(n>=176&&n<=183)return findFile(cpu,this.des,this.fs,n,path=>this.findWild(path));
    if(n===80){ // CDir::Sort reorders the existing TEntry references.
      const list=this.lists.get(a);
      if(!list||(b&255)>4||b&~0xfff||(b&0x300)===0x300)return;
      this.remainingNames-=list.length;
      if(this.remainingNames<0)throw Error('S60 目录条目超过预算');
      const rows=list.map(ptr=>{
        if(cpu.u32(ptr+28)>256)throw Error('S60 目录条目名称过长');
        const modified=(b&255)===4?(BigInt(cpu.u32(ptr+12)|0)<<32n)+BigInt(cpu.u32(ptr+8)):undefined;
        return {ptr,name:this.des.read16(ptr+28),size:cpu.u32(ptr+4),att:cpu.u32(ptr),modified};
      });
      rows.sort((x,y)=>compare(x,y,b));
      this.lists.set(a,rows.map(row=>row.ptr));
      return 0;
    }
    if(n===141){
      const handle=this.fs.session(a);
      if(!handle||this.managers.size>=32)throw Error('S60 文件管理器会话无效或超过预算');
      const ptr=this.object('CFileMan',8);
      this.managers.set(ptr,{fs:a,handle});
      return ptr;
    }
    const manager=this.managers.get(a);
    if(manager&&(n===137||n===139||n===143||n===145||n===147)){
      if(manager.handle!==this.fs.session(manager.fs))return -8;
      if(n===143)return this.fs.removeTree(manager.handle,b);
      // CFileMan and BaflUtils share validation, open-file exclusions,
      // staging and notifications for single-file operations.
      if(n!==145)return this.fs.fileOperation(n===137?288:n===139?139:260,manager.fs,b,cpu.reg(2),cpu.reg(3));
      if(cpu.reg(2))return -5;
      return this.fs.call(65,manager.fs,b);
    }
    if (n===237||n===238||n===239) { // RFs::GetDir, CDir*& outputs passed on the stack.
      const handle=this.fs.session(a);
      if(!handle)return -8;
      const out=cpu.argument(4),dirs=n===239?cpu.argument(5):0;
      if(n===239&&(!dirs||Math.abs(out-dirs)<4))return -6;
      cpu.u32(out,0);
      if(dirs)cpu.u32(dirs,0);
      const scan:Scan={fs:a,handle,root:'',current:'',pattern:'*',mask:0,sort:0,down:true,stack:[]};
      const filter=n===237?[0,4,8].map(offset=>cpu.u32(cpu.reg(2)+offset)):undefined;
      if(this.setup(scan,b,filter?0:cpu.reg(2),cpu.reg(3),1)!==0)return;
      const entries=this.entries(scan.root,scan.sort);
      if(!entries.length&&!this.drives.hasDirectory(scan.root))
        return -12; // KErrPathNotFound
      // cl_cli.cpp: omitted UIDs are wildcards. Inspect only TCheckedUid
      // after path and filename filtering. Never load the full file here.
      const files=this.list(entries.filter(entry=>{
        if(!wanted(entry,scan))return false;
        if(!filter)return true;
        const bytes=entry.size>=16&&this.drives.read(scan.root+entry.name,0,16);
        if(bytes&&bytes.length===16){
          const header=new DataView(bytes.buffer,bytes.byteOffset,16);
          if(header.getUint32(12,true)===uidCheck(bytes))
            entry.uids=[0,4,8].map(offset=>header.getUint32(offset,true));
        }
        return filter.every((uid,i)=>!uid||entry.uids?.[i]===uid);
      }));
      // The second CDir owns its entries independently. It uses the same
      // path, wildcard and sort order, regardless of the first list's mask.
      if(dirs){
        try{
          const folders=entries.filter(e=>(e.att&directory)&&matches(scan.pattern,e.name.toLowerCase()));
          cpu.u32(dirs,this.list(folders));
        }catch(error){
          this.lists.delete(files);this.free(files);
          throw error;
        }
      }
      cpu.u32(out,files);
      return 0;
    }
    if (n===126 || n===127) {
      const handle=this.fs.session(a);
      if (!handle) throw Error('S60 目录扫描需要有效的 RFs 会话');
      if (this.scans.size>=32) throw Error('S60 目录扫描器超过预算');
      const ptr=this.object('CDirScan',584);
      cpu.u32(ptr+4,a);
      this.des.initBuf16(ptr+32,256); // TParse following the CBase and RFs fields
      this.scans.set(ptr,{fs:a,handle,root:'',current:'',pattern:'*',mask:0,sort:0,down:true,stack:[]});
      if (n===127) push(ptr);
      return ptr;
    }
    if (n>=130 && n<=132 || n>=85 && n<=87) {
      if (!(n>=130 ? this.scans : this.lists).delete(a)) return;
      if (n===130 || n===85) this.free(a);
      return 0;
    }
    if (n===247 || n===248) {
      const list=this.lists.get(a);
      if (!list) return;
      if (n===247) return list.length;
      if (b>=list.length) throw Error('S60 目录下标越界');
      return list[b];
    }
    if (n===110 || n===112 || n===114) {
      const length=cpu.u32(b+28);
      if (length>256) throw Error('S60 目录项名称无效');
      cpu.write(a,cpu.read(b,32+length*2));
      return a;
    }
    if (n!==124 && n!==125 && n!==128 && n!==129) return;
    const path=n===125 || n===129;
    const address=path ? b : a,scan=this.scans.get(address);
    if (!scan) return;
    if (this.fs.session(scan.fs)!==scan.handle) throw Error('S60 目录扫描会话已关闭');
    if (n===124) {
      const result=this.setup(scan,b,cpu.reg(2),cpu.reg(3),cpu.argument(4));
      if (result===0) this.des.write16(a+32,scan.root);
      return result;
    }
    if (n===128) return this.next(scan,a,b);
    // TPtrC16 is returned by value in the hidden r0 destination. Abbreviated
    // paths include both backslashes, including a single slash for the root.
    const offset=n===125 ? Math.max(0,scan.root.length-1) : 0;
    cpu.range(a,8);
    cpu.u32(a,0x10000000|(scan.current.length-offset));
    cpu.u32(a+4,address+40+offset*2);
    return a;
  }
}
