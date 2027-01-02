import {rssDefaults} from './semc-rss.js';
import type {PhoneFiles} from '../../platform/j2me';
interface FileStream {
  path: string;
  pos: number;
  closed: boolean;
  snapshot?: Uint8Array;
  buffer?: Uint8Array;
  writeBytes?: (bytes: ArrayLike<number>) => unknown;
}
type OutputStream = FileStream & {buffer: Uint8Array; length: number; dirty: boolean};
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import {rm303CardBytes} from '../handset/sd-card';
import {nokiaVolume} from './nokia-folders.js';
import {FILE_ROOT,FILE_LIMIT,DISK_LIMIT,ENTRY_LIMIT,fileName,parentPath,validFileName,validateFiles} from './virtual-files.js';

/** JSR-75 card files and the optional read-only Nokia system volume. */
export function installFileSystem(vm: VM,files={},ringtones: any){
  const U='javax/microedition/io/file/',F=U+'FileConnection',R=U+'FileSystemRegistry',IN='retro/io/FileInputStream',OUT='retro/io/FileOutputStream';
  const volume=ringtones?nokiaVolume(ringtones):null;
  const shared=vm.host.sharedCard as {
    open:()=>ReturnType<typeof import('../../platform/handset/java-card').openJavaCard>;
    write:typeof import('../../platform/handset/java-card').persistJavaCard;
  }|undefined;
  const capacity=shared?rm303CardBytes:DISK_LIMIT;
  const maxFile=shared?capacity:FILE_LIMIT;
  vm.fileProperties={'fileconn.dir.music':'file:///MemoryCard/',...volume?.properties};
  vm.files={...validateFiles(files),...volume?.files};let pending: Promise<void> | null=null;const streams=new Set<FileStream | OutputStream>(),listeners=new Set();
  let mounted:Awaited<ReturnType<typeof import('../../platform/handset/java-card').openJavaCard>>|undefined;
  let mounting:Promise<void>|undefined;
  function withCard<T>(fn:()=>T){
    if(!shared||mounted)return fn();
    mounting??=shared.open().then((card:NonNullable<typeof mounted>)=>{
      mounted=card;vm.files={...card.files,...volume?.files};
    }).finally(()=>{mounting=undefined;});
    return mounting!.then(fn);
  }
  const O=(c: string)=>vm.object(c),str=(x: any)=>{vm.nonnull(x);return typeof x==='string'?x:x.value;},io=(message: string)=>vm.raise('java/io/IOException',message);
  const after=<T>(fn: () => T): T | Promise<Awaited<T>> =>pending?pending.catch(()=>{}).then(()=>after(fn)) as Promise<Awaited<T>>:fn();
  const N=(c: string, n: string, d: string, fn: NativeMethod, stat=false)=>vm.native(c,n,d,(s,a,t)=>after(()=>fn(s,a,t)),stat);
  vm.nativeClass(F,'javax/microedition/io/StreamConnection');vm.nativeClass(R);vm.nativeClass(IN,'java/io/InputStream');vm.nativeClass(OUT,'java/io/OutputStream');
  for(const name of ['IllegalModeException','ConnectionClosedException']){
    vm.nativeClass(U+name,'java/lang/RuntimeException');N(U+name,'<init>','()V',()=>{});N(U+name,'<init>','(Ljava/lang/String;)V',(s,[message])=>{s.message=message;});
  }
  const commit=(next: PhoneFiles,done=()=>{})=>{
    const saved=volume?Object.fromEntries(Object.entries(next).filter(([path])=>path===FILE_ROOT||path.startsWith(FILE_ROOT+'/'))):next;
    if(mounted&&shared){
      const current=mounted;
      const task=shared.write(current.files,saved,current.revision).then(async()=>{
        current.close();mounted=undefined;
        await withCard(()=>{});done();
      }).catch((e:unknown)=>{io(String(e));}).finally(()=>{if(pending===task)pending=null;});
      pending=task;return task;
    }
    const used=Object.values(saved).reduce((sum,n)=>sum+(n.data?.length||0),0);
    if(used>DISK_LIMIT||Object.keys(saved).length>ENTRY_LIMIT)io('Virtual memory card is full');
    const failed=(e: any)=>{if(e.object)throw e;io((e instanceof Error ? e.message : String(e))||'Unable to save phone files');};
    let result;try{result=vm.host.files?.(structuredClone(saved));}catch(e){failed(e);}
    if(!result?.then){vm.files=next;return done();}
    const task=Promise.resolve(result).then(()=>{vm.files=next;return done();},failed).finally(()=>{if(pending===task)pending=null;});pending=task;task.catch(()=>{});return task;
  };
  const check=(s: any)=>{if(s.closed)vm.raise(U+'ConnectionClosedException','File connection is closed');};
  const mode=(s: any,write=false)=>{check(s);if(s.mode===(write?1:2))vm.raise(U+'IllegalModeException',write?'Read-only connection':'Write-only connection');};
  const node=(s: any,write=false)=>{mode(s,write);const n=vm.files[s.path];if(!n)io('File does not exist: '+s.path);if(!n[write?'writable':'readable'])io('File access denied');return n;};
  const leaf=(value: any)=>{value=str(value).replace(/\/$/,'');if(!validFileName(value))vm.raise('java/lang/IllegalArgumentException','Invalid filename');return value;};
  function canonical(path:string):string {
    if(!mounted||path===FILE_ROOT||vm.files[path]||!path.startsWith(FILE_ROOT+'/'))return path;
    const match=Object.keys(mounted.files).find(name=>name.toUpperCase()===path.toUpperCase());
    return match??(canonical(parentPath(path))+'/'+fileName(path));
  }
  // SEMC javaapp: is private to the installed MIDlet suite. Never redirect
  // its writes to a handset's shared SD card.
  const appRoot=FILE_ROOT+'/.javaapp';
  // A suite's private root is a separate volume in JSR-75. Even a list
  // including hidden entries must not expose its implementation directory on
  // the regular memory card. A separately mounted FAT card keeps its own names.
  const backing=(path:string)=>!shared&&(path===appRoot||path.startsWith(appRoot+'/'));
  const visible=(drive:string|null,path:string)=>drive==='javaapp:'||!backing(path);
  const parse=(value: string)=>{
    const raw=str(value),query=raw.indexOf('?');
    const preview=volume && ['?drm=preview','?drm=dec+play+preview'].includes(raw.slice(query));
    const locator=preview?raw.slice(0,query):raw;
    const match=/^file:\/\/(?:localhost)?(\/.*)$/i.exec(locator);if(!match)vm.raise('javax/microedition/io/ConnectionNotFoundException','Only local virtual file URLs are supported');
    let parts;try{parts=match[1].replace(/\/{2,}/g,'/').replace(/\/$/,'').slice(1).split('/').map(decodeURIComponent);}catch{vm.raise('java/lang/IllegalArgumentException','Invalid file URL escape');}
    const app=/^javaapp:$/i.test(parts[0]);
    if(app&&shared)io('Private application storage is unavailable on the shared card');
    // Legacy file browsers probe C: and E: before enumerating roots.
    // Missing volumes are I/O failures, not malformed file names.
    if((/^c:$/i.test(parts[0])&&!volume)||(/^e:$/i.test(parts[0])&&!volume&&!shared))
      vm.raise('javax/microedition/io/ConnectionNotFoundException','Drive unavailable');
    const drive=app?'javaapp:':(volume && /^c:$/i.test(parts[0]) || (volume||shared) && /^e:$/i.test(parts[0]))?parts[0].toUpperCase():null;
    if(drive)parts.shift();
    if(/[?#]/.test(match[1])||parts.some(p=>!validFileName(p))||match[1].length>3072)vm.raise('java/lang/IllegalArgumentException','Invalid file URL path');
    const root=app?appRoot:drive==='C:'?'/C:':FILE_ROOT;
    if(app){
      if(vm.files[root]&&!vm.files[root].directory)io('Private application storage is not a directory');
      vm.files[root]??={directory:true,hidden:true,readable:true,writable:true,modified:0};
      // SEMC RSS firmware defaults. Only provision a missing settings file in private storage.
      if(parts.join('/')==='rss/properties.xml' && !vm.files[root+'/rss/properties.xml'] &&
        !vm.files[root+'/rss'] && vm.jar.properties['midlet-vendor']==='Sony Ericsson'){
        const defaults=rssDefaults(root+'/rss');
        validateFiles({...vm.files,...defaults});
        Object.assign(vm.files,defaults);
      }
    }
    const path=drive?[root,...parts].join('/'):'/'+parts.join('/');if(!drive && path!==FILE_ROOT&&!path.startsWith(FILE_ROOT+'/'))vm.raise('javax/microedition/io/ConnectionNotFoundException','Unknown virtual memory card');
    if(!visible(drive,path))io('Private storage has a separate volume');
    if(preview && (drive!=='C:' || !vm.files[path]?.load))io('No unprotected tone at this path');
    if(path.length>1024)vm.raise('java/lang/IllegalArgumentException','File path is too long');return {path:canonical(path),drive,directoryHint:match[1].endsWith('/')};
  };
  vm.openFile=(url: string,access=3)=>after(()=>withCard(()=>{if(![1,2,3].includes(access))vm.raise('java/lang/IllegalArgumentException');return {...O(F),...parse(url),mode:access,closed:false};}));
  const rootOf=(s: any)=>s.drive==='javaapp:'?appRoot:s.drive==='C:'?'/C:':FILE_ROOT;
  const devicePath=(s: any)=>s.drive?'/'+s.drive+s.path.slice(rootOf(s).length):s.path;
  const url=(s: any)=>'file://'+devicePath(s).split('/').map((part: any,i: number)=>i===1 && s.drive?s.drive:encodeURIComponent(part)).join('/')+((vm.files[s.path]?.directory??s.directoryHint)?'/':'');
  const enumerate=(values: any[])=>({...O('java/util/Enumeration'),data:values,pos:0});
  const roots=volume?['C:/','E:/']:shared?['E:/',FILE_ROOT.slice(1)+'/']:[FILE_ROOT.slice(1)+'/'];
  // MIDlets match the private URL against enumerated roots before querying free space.
  if(!shared){
    vm.fileProperties['fileconn.dir.private']='file:///javaapp:/';
    roots.push('javaapp:/');
  }
  N(R,'listRoots','()Ljava/util/Enumeration;',()=>enumerate(roots.slice()),true);
  const L=U+'FileSystemListener';vm.nativeClass(L);vm.abstract(L,'rootChanged','(ILjava/lang/String;)V');
  N(R,'addFileSystemListener',`(L${L};)Z`,(_,[listener])=>{vm.nonnull(listener);if(listeners.has(listener)||listeners.size>=64)return 0;listeners.add(listener);return 1;},true);
  N(R,'removeFileSystemListener',`(L${L};)Z`,(_,[listener])=>{vm.nonnull(listener);return listeners.delete(listener)?1:0;},true);
  N(F,'isOpen','()Z',s=>s.closed?0:1);N(F,'close','()V',s=>{s.closed=true;});
  N(F,'getURL','()Ljava/lang/String;',url);
  N(F,'getName','()Ljava/lang/String;',s=>fileName(devicePath(s))+((vm.files[s.path]?.directory??s.directoryHint)?'/':''));
  N(F,'getPath','()Ljava/lang/String;',s=>parentPath(devicePath(s))+'/');
  for(const [name,field]of [['exists',null],['isDirectory','directory'],['isHidden','hidden'],['canRead','readable'],['canWrite','writable']] as const)N(F,name,'()Z',s=>{mode(s);const n=vm.files[s.path];return n&&(field?n[field]:true)?1:0;});
  N(F,'lastModified','()J',s=>{mode(s);return BigInt(vm.files[s.path]?.modified||0);});
  const used=()=>Object.values(vm.files).reduce((sum,n)=>sum+(n.data?.length||0),0);
  N(F,'totalSize','()J',s=>{mode(s);return BigInt(capacity);});N(F,'usedSize','()J',s=>{mode(s);return BigInt(mounted?capacity-mounted.free():used());});N(F,'availableSize','()J',s=>{mode(s);return BigInt(mounted?mounted.free():DISK_LIMIT-used());});
  N(F,'fileSize','()J',s=>{mode(s);const n=vm.files[s.path];if(!n)return -1n;if(n.directory)io('Target is a directory');return BigInt(n.size??n.data.length);});
  N(F,'directorySize','(Z)J',(s,[recursive])=>{mode(s);if(!vm.files[s.path])return -1n;if(!node(s).directory)io('Target is not a directory');return BigInt(Object.entries(vm.files).reduce((sum,[path,n])=>sum+(!n.directory&&visible(s.drive,path)&&(recursive?path.startsWith(s.path+'/'):parentPath(path)===s.path)?(n.size??n.data.length):0),0));});
  const list=(s: any,filter='*',hidden=false)=>{
    if(!node(s).directory)io('Target is not a directory');filter=str(filter);if(filter.length>255||/[\\/\x00-\x1f\x7f:?"<>|]/.test(filter))vm.raise('java/lang/IllegalArgumentException','Invalid filename filter');
    const matches=(name: string)=>{let i=0,j=0,star=-1,back=0;while(i<name.length){if(filter[j]===name[i]){i++;j++;}else if(filter[j]==='*'){star=j++;back=i;}else if(star>=0){j=star+1;i=++back;}else return false;}while(filter[j]==='*')j++;return j===filter.length;};
    return enumerate(Object.entries(vm.files).filter(([path,n])=>parentPath(path)===s.path&&visible(s.drive,path)&&(hidden||!n.hidden)&&matches(fileName(path))).map(([path,n])=>fileName(path)+(n.directory?'/':'')).sort());
  };
  N(F,'list','()Ljava/util/Enumeration;',s=>list(s));N(F,'list','(Ljava/lang/String;Z)Ljava/util/Enumeration;',(s,a)=>list(s,...a));
  for(const [name,directory]of [['create',false],['mkdir',true]] as const)N(F,name,'()V',s=>{
    mode(s,true);if(vm.files[s.path])io('File already exists');if(!vm.files[parentPath(s.path)]?.directory||!vm.files[parentPath(s.path)]?.writable)io('Parent directory is not writable');if(!directory&&s.directoryHint)io('File URL denotes a directory');
    const n={directory,hidden:false,readable:true,writable:true,modified:Math.max(0,Math.trunc(vm.clock)),...directory?{}:{data:new Uint8Array()}};return commit({...vm.files,[s.path]:n});
  });
  const active=(path: string)=>[...streams].filter(stream=>stream.path===path||stream.path.startsWith(path+'/'));
  const invalidate=(items: any[])=>{for(const stream of items){stream.closed=true;stream.buffer=null;stream.snapshot=null;streams.delete(stream);}};
  const staged=(items: any[])=>{const next={...vm.files};for(const stream of items)if(stream.writeBytes&&stream.dirty){const old=next[stream.path];if(!old||old.directory)io('Output target no longer exists');next[stream.path]={...old,data:stream.buffer.slice(0,stream.length),modified:Math.max(0,Math.trunc(vm.clock))};}return next;};
  N(F,'delete','()V',s=>{
    const n=node(s,true);if(s.path===rootOf(s))io('Cannot delete memory card root');if(n.directory&&Object.keys(vm.files).some(p=>p.startsWith(s.path+'/')))io('Directory is not empty');
    const items=active(s.path),next=staged(items);delete next[s.path];return commit(next,()=>invalidate(items));
  });
  N(F,'rename','(Ljava/lang/String;)V',(s,[name])=>{
    node(s,true);name=leaf(name);if(s.path===rootOf(s))io('Cannot rename memory card root');const dest=parentPath(s.path)+'/'+name;if(!visible(s.drive,dest)||vm.files[dest])io('Destination already exists');
    const items=active(s.path),next=staged(items),original=s.path;
    for(const path of Object.keys(next))if(path===original||path.startsWith(original+'/')){const moved=dest+path.slice(original.length);if(moved.length>1024)io('File path is too long');next[moved]=next[path];delete next[path];}
    return commit(next,()=>{invalidate(items);s.path=dest;});
  });
  N(F,'setFileConnection','(Ljava/lang/String;)V',(s,[name])=>{
    if(!node(s).directory)io('Target is not a directory');name=str(name);const path=name==='..'?parentPath(s.path):s.path+'/'+leaf(name);const root=rootOf(s);if(!visible(s.drive,path)||path!==root&&!path.startsWith(root+'/'))io('Cannot leave volume');if(!vm.files[path])io('File does not exist');s.path=path;s.directoryHint=vm.files[path].directory;
  });
  for(const [method,property]of [['setHidden','hidden'],['setReadable','readable'],['setWritable','writable']] as const)N(F,method,'(Z)V',(s,[value])=>{mode(s,true);const n=vm.files[s.path];if(!n)io('File does not exist');if(mounted&&property==='readable'&&!value)io('FAT does not support a read-deny attribute');return commit({...vm.files,[s.path]:{...n,[property]:!!value}});});
  N(F,'truncate','(J)V',(s,[offset])=>{
    const n=node(s,true);if(n.directory)io('Target is a directory');if(offset<0n)vm.raise('java/lang/IllegalArgumentException');const items=active(s.path),next=staged(items);if(offset>=BigInt(next[s.path].data.length))return;const length=Number(offset);next[s.path]={...next[s.path],data:next[s.path].data.slice(0,length),modified:Math.max(0,Math.trunc(vm.clock))};return commit(next,()=>{for(const stream of items)if("dirty" in stream){stream.buffer=stream.buffer.slice(0,length);stream.length=Math.min(stream.length,length);stream.pos=Math.min(stream.pos,length);stream.dirty=false;}});
  });
  const reserve=(bytes: number,opening=false)=>{if(opening&&streams.size>=64||[...streams].reduce((n,s)=>n+(s.buffer?.length||s.snapshot?.length||0),0)+bytes>capacity)io('Too many open file streams');};
  const contents=async (n: any)=>{
    try{return await n.load();}catch(e){io((e instanceof Error ? e.message : String(e))||'Cannot read phone file');}
  };
  const input=(s: any)=>{
    const n=node(s);if(n.directory)io('Target is a directory');if(s.input&&!s.input.closed)io('Input stream already open');const snapshot=(data: any)=>{check(s);if(s.input&&!s.input.closed)io('Input stream already open');
    reserve(data.length,true);const stream={...O(IN),path:s.path,pos:0,closed:false,snapshot:data.slice()};
    Object.defineProperty(stream,'data',{get(){if(stream.closed)io('File input stream is closed');return stream.snapshot;}});streams.add(stream);s.input=stream;return stream;};
    return n.load?contents(n).then(snapshot):snapshot(n.data);
  };
  const output=(s: any,offset=0n)=>{
    const n=node(s,true);if(n.directory)io('Target is a directory');if(offset<0n)vm.raise('java/lang/IllegalArgumentException');if(active(s.path).some(x=>x.writeBytes))io('Output stream already open');
    const data:Uint8Array=n.data;reserve(data.length,true);const stream: OutputStream={...O(OUT),path:s.path,pos:Number(offset>BigInt(data.length)?BigInt(data.length):offset),buffer:data.slice(),length:data.length,closed:false,dirty:false};
    stream.writeBytes=(bytes: ArrayLike<number>)=>after(()=>{
      if(stream.closed)io('File output stream is closed');if(stream.pos+bytes.length>maxFile)io('File exceeds card capacity');const size=Math.max(stream.length,stream.pos+bytes.length);if(size>stream.buffer.length){const capacity=Math.min(maxFile,Math.max(size,1024,stream.buffer.length*2));reserve(capacity-stream.buffer.length);const next=new Uint8Array(capacity);next.set(stream.buffer);stream.buffer=next;}stream.buffer.set(bytes,stream.pos);stream.pos+=bytes.length;stream.length=size;stream.dirty||=bytes.length>0;
    });streams.add(stream);return stream;
  };
  N(F,'openInputStream','()Ljava/io/InputStream;',input);N(F,'openDataInputStream','()Ljava/io/DataInputStream;',s=>{const stream=input(s),wrap=(value: any)=>({...O('java/io/DataInputStream'),stream:value});return stream instanceof Promise?stream.then(wrap):wrap(stream);});
  N(F,'openOutputStream','()Ljava/io/OutputStream;',s=>output(s));N(F,'openOutputStream','(J)Ljava/io/OutputStream;',(s,[offset])=>output(s,offset));N(F,'openDataOutputStream','()Ljava/io/DataOutputStream;',s=>({...O('java/io/DataOutputStream'),stream:output(s)}));
  N(IN,'close','()V',s=>invalidate([s]));
  N(OUT,'write','(I)V',(s,[value])=>s.writeBytes([value&255]));
  const flush=(s: any,close=false)=>{if(s.closed){if(close)return;io('File output stream is closed');}const done=()=>{s.dirty=false;if(close)invalidate([s]);};return s.dirty?commit(staged([s]),done):done();};
  N(OUT,'flush','()V',s=>flush(s));N(OUT,'close','()V',s=>flush(s,true));
  vm.readFile=(url: string)=>after(()=>withCard(()=>{const s={...parse(url),mode:1,closed:false},n=node(s);if(n.directory)io('Target is a directory');return n.load?contents(n):n.data.slice();}));
}
