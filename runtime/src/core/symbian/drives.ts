import type {SisPackage} from './sis';
import {readResource} from './resources';
import {Reader} from './setting-resources';

const MAX_FILE = 8 * 1024 * 1024, MAX_TOTAL = 32 * 1024 * 1024, MAX_FILES = 512, MAX_DIRS = 512;
type File = {path:string; bytes:Uint8Array};
type Files = Map<string,File>;
export class DriveFullError extends Error {}
export interface SymbianCard {
  capacity:number;
  free:number;
  entries:{path:string;directory:boolean;size:number;readOnly:boolean}[];
  read(path:string,offset:number,length:number):Uint8Array;
  commit(changes:{removed:string[];directories:string[];files:File[]}):Promise<void>;
}
type CardEntry=SymbianCard['entries'][number];
type Changes=Map<string,File|CardEntry>;
// Preserve per-package private paths and never mount executables from FAT.
function sharedPath(key:string){
  return key.startsWith('e:\\')&&!/^e:\\(sys|resource|private)(?:\\|$)/.test(key);
}
interface DriveOptions {
  /** The selected executable's secure ID can differ from the SIS package UID. */
  sid?:number;
  rom?:ReadonlyMap<string,Uint8Array>;
  /** Original, already parsed installer. Never a host filesystem path. */
  installer?:Uint8Array;
}
export interface SymbianDriveSnapshot {
  version:1;
  uid:number;
  files:{path:string; base64:string}[];
  directories?:string[];
}

// Only absolute guest paths. Never pass these strings to URL or host filesystem APIs.
function resolve(input:string, directory=false) {
  if (typeof input !== 'string' || input.length > 256 || !/^[!cdez]:[\\/]/i.test(input))
    throw Error('S60 盘符或路径无效');
  const drive = input[0] === '!' ? 'C' : input[0].toUpperCase();
  const parts = input.slice(3).normalize('NFC').split(/[\\/]/);
  if (directory && parts.at(-1) === '') parts.pop();
  if (parts.some(p=>!p || /[\x00-\x1f\x7f:*?"<>|\ud800-\udfff]|[. ]$/u.test(p)))
    throw Error('S60 文件路径无效');
  const path = [drive+':',...parts].join('\\');
  if (path.length>256) throw Error('S60 文件路径过长');
  return {path,key:path.toLowerCase()};
}

function hasFileParent(files:ReadonlyMap<string,unknown>, key:string) {
  for (let i=key.indexOf('\\'); i>=0; i=key.indexOf('\\',i+1))
    if (files.has(key.slice(0,i))) return true;
  return false;
}

function hasChildren(entries:ReadonlyMap<string,unknown>,key:string) {
  for (const other of entries.keys()) if (other.startsWith(key+'\\')) return true;
  return false;
}

// Keep file names rather than decompressed records for optional metadata.
type Registration={uid:number; file:string; hidden?:boolean; localized?:boolean};
function registeredApps(installed:Files){
  const registrations=new Map<string,Registration[]>();
  for(const [key,{bytes}] of installed){
    if(!/^[ce]:\\private\\10003a3f\\import\\apps\\[^\\]+_reg(?:_0x[\da-f]{8})?\.r(sc|zh|en|tc|\d{2,3})$/.test(key)||bytes.length<24)continue;
    const header=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    if(header.getUint32(4,true)!==0x101f8021)continue;
    const uid=header.getUint32(8,true);
    if(!uid)continue;
    try{
      const info=new Reader(readResource(bytes,1));
      info.link();info.link();
      const name=info.text();
      info.link(); // attributes
      if(!name||/[\\/:]/.test(name))continue;
      const path=key.slice(0,2)+'\\sys\\bin\\'+name.toLowerCase().replace(/\.exe$/,'')+'.exe';
      const entry:Registration={uid,file:key};
      try{
        // APP_REGISTRATION_INFO: localisable_resource_file, resource_id, hidden.
        const resource=info.text().replaceAll('/','\\').toLowerCase(),id=info.link();
        entry.hidden=!!info.byte();
        // A numeric registration can be the only one. Confirm the same
        // locale's application resource and RSS_SIGNATURE before considering
        // it as evidence for an EOpRun.
        const suffix=/\.r\d{2,3}$/.exec(key)?.[0];
        const stem=path.slice(path.lastIndexOf('\\')+1,-4),base='\\resource\\apps\\'+stem;
        if(suffix&&!entry.hidden&&key.endsWith('\\'+stem+'_reg'+suffix)&&resource===base&&(id>>>12)){
          const local=installed.get(key.slice(0,2)+base+suffix);
          if(local){
            const caption=new Reader(readResource(local.bytes,id));
            caption.link();caption.link();
            const short=caption.text();
            caption.link();caption.link();
            entry.localized=!!(caption.text()||short);
          }
        }
      }catch{ /* Short records still establish the EXE name and UID. */ }
      if(!registrations.has(path))registrations.set(path,[]);
      registrations.get(path)!.push(entry);
    }catch{ /* An unreadable optional registration must not hide normal installed EXEs. */ }
  }
  return registrations;
}

function applicationUid(bytes:Uint8Array){
  if(bytes.length<156)return;
  const image=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  if(image.getUint32(0,true)===0x1000007a&&image.getUint32(16,true)===0x434f5045)
    return image.getUint32(8,true);
}

// An installer may omit the default AppUi resource and offer only language
// pairs as checkboxes. Verify the exact localisable resource link and GUI
// UID in isolation. Nothing here enters RFs or the set of launch candidates.
function optionalView(pkg:SisPackage,program:File){
  if(!pkg.viewOption||applicationUid(program.bytes)!==pkg.uid||
    new DataView(program.bytes.buffer,program.bytes.byteOffset).getUint32(4,true)!==0x100039ce)return;
  const pair:Files=new Map();
  try{
    for(const file of pkg.viewOption){
      const {key,path}=resolve(file.path);
      pair.set(key,{path,bytes:file.bytes});
    }
  }catch{return;}
  const exe=program.path.toLowerCase(),reg=registeredApps(pair).get(exe)?.[0];
  if(!reg?.localized||reg.uid!==pkg.uid)return;
  const path=exe.replace('\\sys\\bin\\','\\resource\\apps\\').slice(0,-4)+'.r'+String(pkg.language).padStart(2,'0');
  const resource=pair.get(path);
  if(resource)return {path:exe,bytes:new Uint8Array(resource.bytes)};
}

function encode(bytes:Uint8Array) {
  let binary = '';
  for (let i=0; i<bytes.length; i+=32768)
    binary += String.fromCharCode(...bytes.subarray(i,i+32768));
  return btoa(binary);
}

function decode(value:unknown) {
  if (typeof value !== 'string' || value.length > 4*Math.ceil(MAX_FILE/3) || value.length%4)
    throw Error('S60 存档文件大小或编码无效');
  let binary:string;
  try { binary = atob(value); }
  catch { throw Error('S60 存档编码无效'); }
  if (btoa(binary) !== value) throw Error('S60 存档编码无效');
  const bytes = new Uint8Array(binary.length);
  for (let i=0; i<bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** One isolated volume set per package. The optional ROM is supplied by the
 * runtime only. The SIS cannot populate Z: or trigger installer actions. */
export class SymbianDrives {
  static readonly platformVersion='3.1'; // 3rd Edition FP1, also used by SIS EFuncExists.
  static readonly maxFileSize = MAX_FILE;
  static readonly capacity = MAX_TOTAL;
  get freeSpace(){
    let remaining=MAX_TOTAL;
    for(const [key,file] of this.changes)if('bytes' in file&&!this.shared(key))remaining-=file.bytes.length;
    if(this.card)for(const file of this.card.local.values())remaining-=file.bytes.length;
    return remaining;
  }
  readonly executables:string[];
  readonly mainExecutable?:string;
  readonly applications=new Map<number,string>();
  readonly warnings:string[];
  readonly privatePath:string;
  private romBytes?:number;
  get romSize(){return this.romBytes;}
  private readonly uid:number;
  private readonly installed:Files = new Map();
  private readonly registrations:Map<string,Registration[]>;
  private readonly viewOption?:File;
  private changes:Changes = new Map();
  private directories = new Map<string,string>();
  private card?:{device:SymbianCard;initial:Map<string,CardEntry>;local:Files;dirs:Map<string,string>};

  private shared(key:string){return !!this.card&&sharedPath(key);}
  get hasCard(){return !!this.card;}

  /** System-provided data only. Installed resources are never serialized
   * in a private save or exposed as files on the user's shared card. */
  private mountRomFile(name:string,bytes:Uint8Array){
    const {path,key}=resolve(name);
    if(!key.startsWith('z:')||this.installed.has(key)||hasFileParent(this.installed,key)||
       hasChildren(this.installed,key))throw Error('S60 ROM 路径无效');
    this.installed.set(key,{path,bytes:new Uint8Array(bytes)});
    this.romBytes=(this.romBytes??0)+bytes.length;
  }

  installSystemFont(bytes:Uint8Array){
    this.mountRomFile('Z:/resource/fonts/Sans.ttf',bytes);
  }

  // Some E32 programs determine the OS edition by enumerating this ROM
  // filename. It is a read-only presence marker, never an installable SIS.
  installVersionMarker(){
    this.mountRomFile('Z:/system/install/Series60v'+SymbianDrives.platformVersion+'.sis',new Uint8Array());
  }

  /** Mount after linking and restoring saves. The old per-package E: is
   * shadowed for this session only. Never copy its files to the shared FAT. */
  mountCard(device:SymbianCard){
    if(this.card)throw Error('S60 存储卡已挂载');
    const local:Files=new Map(),dirs=new Map<string,string>(),initial=new Map<string,CardEntry>();
    const changes=new Map(this.changes),directories=new Map(this.directories);
    for(const [key,file] of changes)if(sharedPath(key)&&'bytes' in file){
      local.set(key,file);changes.delete(key);
    }
    for(const [key,path] of directories)if(sharedPath(key)){
      dirs.set(key,path);directories.delete(key);
    }
    for(const entry of device.entries){
      const {path,key}=resolve(entry.path,entry.directory);
      if(!sharedPath(key)||this.installed.has(key)||hasFileParent(this.installed,key)||
         (!entry.directory&&hasChildren(this.installed,key)))continue;
      if(path!==entry.path||initial.has(key))throw Error('S60 存储卡路径冲突');
      initial.set(key,entry);
      if(entry.directory)directories.set(key,path);
      else changes.set(key,entry);
    }
    this.card={device,initial,local,dirs};
    this.changes=changes;this.directories=directories;
  }

  private cardFree(files:Changes){
    const {device,initial}=this.card!;
    let remaining=device.free;
    for(const [key,entry] of initial)if(!entry.directory&&!files.has(key))remaining+=entry.size;
    for(const [key,file] of files)if('bytes' in file&&sharedPath(key))
      remaining+=(initial.get(key)?.size??0)-file.bytes.length;
    return remaining;
  }
  volume(drive:number){
    if(drive===25)return {capacity:this.romSize??0,free:0};
    if(this.card&&drive===4)return {capacity:this.card.device.capacity,free:this.cardFree(this.changes)};
    return {capacity:MAX_TOTAL,free:this.freeSpace};
  }

  /** Only successful guest exit can commit the pending FAT delta. */
  async commitCard(){
    if(!this.card)return;
    const {device,initial}=this.card;
    const removed:string[]=[],directories:string[]=[],files:File[]=[];
    for(const [key,entry] of initial){
      if(!(entry.directory?this.directories:this.changes).has(key))removed.push(entry.path);
    }
    for(const [key,path] of this.directories)
      if(sharedPath(key)&&!initial.get(key)?.directory)directories.push(path);
    for(const [key,file] of this.changes)if(sharedPath(key)&&'bytes' in file)files.push(file);
    if(removed.length||directories.length||files.length)
      await device.commit({removed:removed.sort((a,b)=>b.length-a.length),
        directories:directories.sort((a,b)=>a.length-b.length),files});
  }

  readonly language:number;
  constructor(pkg:SisPackage, {sid=pkg.uid,rom,installer}:DriveOptions = {}) {
    this.language=pkg.language??31;
    if (!Number.isInteger(sid) || sid<0 || sid>0xffffffff) throw Error('S60 SID 无效');
    this.uid = pkg.uid;
    this.privatePath = 'C:\\private\\'+sid.toString(16).padStart(8,'0')+'\\';
    this.warnings = [...pkg.warnings];
    for(const [name,bytes] of rom??[])this.mountRomFile(name,bytes);
    let conditional=0, actions=0, system=0;
    const ambiguous = new Set<string>();
    const legacyRegistrations=new Set<string>();
    const runFiles:File[]=[];
    const mount=({key,path}:{key:string;path:string},bytes:Uint8Array)=>{
      if (this.installed.has(key)) {
        this.installed.delete(key);
        ambiguous.add(key);
      } else if (!ambiguous.has(key)) {
        this.installed.set(key,{path,bytes:new Uint8Array(bytes)});
      }
    };
    for (const file of pkg.files) {
      if (file.conditional && file.condition!=='match') { conditional++; continue; }
      // Older MakeSIS packages such as OggPlay 1.72 leave the operation
      // unset on language-specific app resources. Mount only data in that
      // location for a resolved branch. Never infer an executable action.
      let legacyResource=false;
      if(file.operation===0&&file.conditional&&file.condition==='match'){
        legacyResource=/^[!cde]:[\\/](?:resource[\\/]apps|system[\\/]apps[\\/][^\\/]+|private[\\/]10003a3f[\\/]import[\\/]apps)[\\/][^\\/]+\.r(sc|\d{2,3})$/i.test(file.path);
        // A localized layout can also accompany its MBM under this app's
        // import folder. Only admit parsed resources from explicit LANG
        // equality branches. Never promote an installer action or binary.
        const local=file.languageVariant&&/^[!cde]:[\\/]private[\\/]([\da-f]{8})[\\/]import[\\/][^\\/]+\.rsc$/i.exec(file.path);
        if(local&&parseInt(local[1],16)===sid){
          try{readResource(file.bytes,1);legacyResource=true;}
          catch{ /* Unrecognized data stays unmounted. */ }
        }
      }
      if (file.operation !== 1 && !legacyResource) {
        actions++;
        if(file.operation===2&&/^[!ce]:[\\/]sys[\\/]bin[\\/][^\\/]+\.exe$/i.test(file.path))runFiles.push(file);
        continue;
      }
      // Some plug-in registrations contain a trailing space in the filename.
      // Do not alias it to the clean name, nor discard the application itself.
      if(/^[!ce]:[\\/]resource[\\/]plugins[\\/][\w.-]+\.rsc +$/i.test(file.path)){
        this.warnings.push('已跳过文件名带尾随空格的插件资源。');
        continue;
      }
      const {path,key} = resolve(file.path);
      if (key.startsWith('z:')) { system++; continue; }
      if(legacyResource&&key.includes('\\private\\10003a3f\\'))legacyRegistrations.add(key);
      mount({key,path},file.bytes);
    }
    this.registrations=registeredApps(this.installed);
    // Non-neutral registrations require a second source of evidence:
    // matching locales or an independently linked localized resource.
    const registered=(key:string,bytes:Uint8Array)=>{
      const entries=this.registrations.get(key);
      if(!entries?.length)return false;
      const uid=applicationUid(bytes);
      if(!uid||!entries.every(entry=>entry.uid===uid))return false;
      if(entries.some(entry=>entry.file.endsWith('.rsc')&&!legacyRegistrations.has(entry.file)))return true;
      const locales=new Set(entries.filter(entry=>/\.r(zh|en|tc)$/.test(entry.file)).map(entry=>entry.file.slice(-3)));
      const localized=entries.every(entry=>entry.hidden===false)&&
        entries.some(entry=>entry.localized&&!legacyRegistrations.has(entry.file));
      return (locales.size>=2||localized)&&uid===pkg.uid&&
        new DataView(bytes.buffer,bytes.byteOffset).getUint32(4,true)===0x100039ce;
    };
    // An EOpRun payload can also be the registered application. Keep that
    // file for manual launch, but never invoke setup/backup programs.
    for(const file of runFiles){
      const target=resolve(file.path);
      if(registered(target.key,file.bytes))mount(target,file.bytes);
    }
    // Some SIS packages install ShareDemo and request a BackupSis helper.
    // Reproduce its read-only installer copy without executing setup code,
    // exposing a host filename or writing the installer into saved data.
    if(installer?.length&&installer.length<=MAX_FILE){
      for(const helper of runFiles){
        const {key}=resolve(helper.path);
        if(key.slice(2)!=='\\sys\\bin\\backupsis.exe')continue;
        const folder=key.slice(0,2)+'\\sharedemo';
        if(!this.installed.has(folder+'\\explainfile.txt')||
            [...this.installed.keys()].some(k=>k.startsWith(folder+'\\')&&/\.sisx?$/.test(k)))continue;
        const path=folder[0].toUpperCase()+':\\ShareDemo\\'+pkg.uid.toString(16)+'.sisx';
        mount(resolve(path),installer);
      }
    }
    for (const key of this.installed.keys())
      if (hasFileParent(this.installed,key)) throw Error('S60 安装文件与目录冲突');
    if (hasFileParent(this.installed,this.privatePath.toLowerCase()))
      throw Error('S60 安装文件与私有目录冲突');
    if (conditional) this.warnings.push('已跳过 '+conditional+' 条条件安装记录。');
    if (actions) this.warnings.push('已跳过 '+actions+' 条非文件安装操作。');
    if (system) this.warnings.push('已跳过 '+system+' 条只读 Z 盘安装记录。');
    if (ambiguous.size) this.warnings.push('已跳过 '+ambiguous.size+' 个有多份文件的目标路径。');
    this.executables = [...this.installed.values()].map(f=>f.path)
      .filter(path=>/^[cde]:\\sys\\bin\\[^\\]+\.exe$/i.test(path)).sort();
    const apps=this.executables.filter(path=>{
      const key=path.toLowerCase(),file=this.installed.get(key)!;
      const uid=applicationUid(file.bytes),entries=this.registrations.get(key);
      if(!uid||!entries||!entries.every(e=>e.uid===uid))return false;
      // Localized registration can distinguish a front-end from an autorun
      // helper bearing the SIS UID. Only rank programs already mounted above.
      const visibleGui=entries.every(e=>e.hidden===false)&&
        new DataView(file.bytes.buffer,file.bytes.byteOffset).getUint32(4,true)===0x100039ce;
      if(!registered(key,file.bytes)&&(this.executables.length<2||!(uid===pkg.uid||visibleGui)))return false;
      this.applications.set(uid,path);
      return this.executables.length===1||!entries.some(e=>e.hidden);
    });
    const candidates=this.applications.size?apps:this.executables.filter(path=>{
      const key=path.toLowerCase(),file=this.installed.get(key)!;
      if(this.executables.length<2||!applicationUid(file.bytes)||this.registrations.has(key))return false;
      // Without registration never promote an installer action. A single
      // installed GUI program with its own matching resource and app icon
      // can still be distinguished from launch helpers.
      const base=key.replace('\\sys\\bin\\','\\resource\\apps\\').slice(0,-4);
      return new DataView(file.bytes.buffer,file.bytes.byteOffset).getUint32(4,true)===0x100039ce&&
        this.installed.has(base+'.rsc')&&['_aif.mif','_icon.mif','.mif','_aif.mbm','_icon.mbm'].some(s=>this.installed.has(base+s));
    });
    const primary=candidates.length===1?candidates:candidates.filter(path=>
      applicationUid(this.installed.get(path.toLowerCase())!.bytes)===pkg.uid);
    if(primary.length===1){
      this.mainExecutable=primary[0];
      this.executables.splice(this.executables.indexOf(primary[0]),1);
      this.executables.unshift(primary[0]);
    }
    if (this.executables.length>1) this.warnings.push(this.mainExecutable?
      '有多个可执行文件，已优先选择应用入口。':'有多个可执行文件，请选择启动入口。');
    if(pkg.viewOption&&this.executables.length===1){
      const exe=this.executables[0].toLowerCase();
      if(!this.registrations.has(exe)&&!this.installedView(exe)){
        this.viewOption=optionalView(pkg,this.installed.get(exe)!);
        if(this.viewOption)this.warnings.push('已为应用界面读取匹配语言的资源，未安装可选组件。');
      }
    }
  }

  /** Only an installed EXE and its matching UID3 may supply app metadata. */
  applicationRegistration(exe:string){
    const {key}=resolve(exe);
    const file=this.installed.get(key);
    if(!file||!this.executables.includes(file.path))return;
    const uid=applicationUid(file.bytes);
    if(!uid)return;
    const entries=this.registrations.get(key);
    if(!entries)return {exe:file.path,uid:undefined,files:[]};
    if(entries.some(entry=>entry.uid!==uid))return;
    return {exe:file.path,uid,files:entries.map(entry=>entry.file)};
  }

  /** Resolve the AppUi resource on the EXE drive, preferring the selected
   * locale to a neutral or English fallback. */
  appResource(exe:string){
    const {key}=resolve(exe);
    const resource=this.installedView(key)??(this.viewOption?.path===key?this.viewOption:undefined);
    return resource?.bytes.slice();
  }

  appLanguage(exe:string){
    const resource=this.installedView(resolve(exe).key);
    const suffix=resource?.path.match(/\.r(\d{2,3})$/i);
    return suffix?Number(suffix[1]):this.language;
  }

  private installedView(key:string){
    const stem=key.split('\\').at(-1)!.slice(0,-4);
    const prefix=key[0]+':\\resource\\apps\\'+stem+'.r';
    for(const suffix of [String(this.language).padStart(2,'0'),'sc','01']){
      const file=this.installed.get(prefix+suffix);
      if(file)return file;
    }
    const localized=[...this.installed.keys()].filter(path=>
      path.startsWith(prefix)&&/^\d{2,3}$/.test(path.slice(prefix.length)));
    if(localized.length===1)return this.installed.get(localized[0]);
    // Some early ports kept the pre-3rd-Edition resource directory.
    if(!localized.length)return this.installed.get(key[0]+':\\system\\apps\\'+stem+'\\'+stem+'.rsc');
  }

  isInstalled(name:string){return this.installed.has(resolve(name).key);}

  /** Resolve a guest name without copying the file, including for creation. */
  stat(name:string) {
    const {path,key} = resolve(name);
    const file = this.changes.get(key) ?? this.installed.get(key);
    if(file&&'size' in file)return {path:file.path,size:file.size,readOnly:file.readOnly||file.size>MAX_FILE};
    return {path:file?.path ?? path,size:file?.bytes.length,readOnly:this.installed.has(key)};
  }

  read(name:string, offset=0, length?:number) {
    const {key} = resolve(name);
    if (!Number.isSafeInteger(offset) || offset<0 ||
        (length!==undefined && (!Number.isSafeInteger(length) || length<0)))
      throw Error('S60 读取范围无效');
    const file = this.changes.get(key) ?? this.installed.get(key);
    if(file&&'size' in file){
      const count=Math.max(0,Math.min(file.size-offset,length??file.size));
      return count?this.card!.device.read(file.path,offset,count):new Uint8Array();
    }
    return file?.bytes.slice(offset,length===undefined ? undefined : offset+length);
  }

  remove(name:string) {
    return !this.stat(name).readOnly&&this.changes.delete(resolve(name).key);
  }

  private writable(key:string,directory=false) {
    if(this.shared(key)){
      for(let i=key.indexOf('\\',3);i>=0;i=key.indexOf('\\',i+1))
        if(this.card!.initial.get(key.slice(0,i))?.readOnly)return false;
    }
    const [drive,top] = key.split('\\');
    return drive!=='z:' && !!top && top!=='sys' && top!=='resource' &&
      (top!=='private' || (key.slice(2)+(directory ? '\\' : '')).startsWith(this.privatePath.slice(2)));
  }

  private fixedDirectory(key:string) {
    return key.length===2 || this.privatePath.toLowerCase().startsWith(key+'\\') || hasChildren(this.installed,key);
  }

  private directoryExists(key:string) {
    return this.directories.has(key) || this.fixedDirectory(key) ||
      hasChildren(this.directories,key) || hasChildren(this.changes,key);
  }

  /** Roots and the parents of mounted files exist without explicit creation. */
  hasDirectory(name:string):boolean {
    return this.directoryExists(resolve(name,true).key);
  }

  // CFileMan::RmDir is recursive. Validate the entire virtual subtree
  // before touching any entry, including files currently held by EFSRV.
  removeTree(name:string,open:Iterable<string>){
    let key:string;
    try{key=resolve(name,true).key;}catch{return -28;}
    if(!this.writable(key,true)||this.fixedDirectory(key))return -21;
    if(!this.directoryExists(key))return -12;
    const prefix=key+'\\';
    if(this.card)for(const [name,item] of this.card.initial)
      if((name===key||name.startsWith(prefix))&&(item.readOnly||item.size>MAX_FILE))return -21;
    for(const path of open)if(path.toLowerCase().startsWith(prefix))return -14;
    for(const path of this.changes.keys())if(path.startsWith(prefix))this.changes.delete(path);
    for(const path of this.directories.keys())if(path===key||path.startsWith(prefix))this.directories.delete(path);
    return 0;
  }

  makeDirectory(name:string,recursive:boolean):number {
    let target;
    try { target=resolve(name,true); }
    catch { return -28; }
    const {key,path}=target;
    if (key.length===2) return -11;
    if (!this.writable(key,true)) return -21;
    if (this.installed.has(key) || this.changes.has(key) || this.directoryExists(key)) return -11;
    if (hasFileParent(this.installed,key) || hasFileParent(this.changes,key)) return -12;
    const pending=[path];
    for (let parent=path.slice(0,path.lastIndexOf('\\'));parent.length>2;
         parent=parent.slice(0,parent.lastIndexOf('\\'))) {
      const parentKey=parent.toLowerCase();
      if (this.directoryExists(parentKey)) break;
      if (!recursive) return -12;
      // On E: or D: the private container is implied by the SID directory.
      if (parentKey.slice(2)==='\\private') break;
      pending.push(parent);
    }
    let count=this.shared(key)?0:this.card?.dirs.size??0;
    for(const name of this.directories.keys())if(this.shared(key)===this.shared(name)&&
      !this.card?.initial.get(name)?.directory)count++;
    if(count+pending.length>MAX_DIRS)return -21;
    for (const item of pending.reverse()) this.directories.set(item.toLowerCase(),item);
    return 0;
  }

  /** Immediate child names, preserving the spelling of the first directory entry. */
  list(directory:string) {
    const {key} = resolve(directory,true);
    const depth = key.split('\\').length;
    const children = new Map<string,string>();
    function visit(path:string) {
      if (!path.toLowerCase().startsWith(key+'\\')) return;
      const name = path.split('\\')[depth];
      if (name && !children.has(name.toLowerCase())) children.set(name.toLowerCase(),name);
    }
    for (const file of this.installed.values()) visit(file.path);
    visit(this.privatePath);
    for (const path of this.directories.values()) visit(path);
    for (const file of this.changes.values()) visit(file.path);
    return [...children.values()].sort();
  }

  private put(files:Changes, name:string, bytes:Uint8Array, restoring:boolean, directories=this.directories) {
    const {path,key} = resolve(name);
    // Each package has its own maps. A matching private ID never grants
    // access to another installation's storage.
    if (!this.writable(key)) throw Error('S60 系统或私有目录不可写');
    if (directories.has(key) || hasChildren(directories,key)) throw Error('S60 目标是目录');
    if (this.installed.has(key)) throw Error('S60 安装文件只读');
    const existing = files.get(key);
    if (restoring && (key.startsWith('d:') || existing)) throw Error('S60 存档包含临时盘或重复路径');
    const entry=this.card?.initial.get(key);
    if(entry&&(entry.readOnly||entry.size>MAX_FILE))throw Error('S60 存储卡文件只读');
    if (!(bytes instanceof Uint8Array) || bytes.length>MAX_FILE)
      throw Error('S60 文件大小或数量超过上限');
    const shared=this.shared(key);
    let size=bytes.length,count=1;
    if(!shared&&this.card)for(const item of this.card.local.values()){size+=item.bytes.length;count++;}
    for (const layer of [this.installed,files]) {
      if (hasFileParent(layer,key)) throw Error('S60 父路径是文件');
      for (const [other,file] of layer) {
        if (other.startsWith(key+'\\')) throw Error('S60 目标是目录');
        if(layer===files&&other!==key&&'bytes' in file&&this.shared(other)===shared){
          size+=file.bytes.length;count++;
        }
      }
    }
    if(count>MAX_FILES||size>MAX_TOTAL)throw new DriveFullError('S60 存档容量或文件数量超过上限');
    if(shared&&this.cardFree(files)+(existing?('bytes' in existing?existing.bytes.length:existing.size):0)<bytes.length)
      throw new DriveFullError('S60 存储卡空间不足');
    files.set(key,{path:existing?.path??entry?.path??path,bytes:new Uint8Array(bytes)});
  }

  write(name:string, bytes:Uint8Array) {
    this.put(this.changes,name,bytes,false);
  }

  updateFiles(entries:Iterable<[string,Uint8Array|null]>) {
    const next=new Map(this.changes);
    for(const [name,bytes] of entries){
      if(bytes===null){
        if(this.stat(name).readOnly)throw Error('S60 文件只读');
        next.delete(resolve(name).key);
      }
      else this.put(next,name,bytes,false);
    }
    this.changes=next;
  }

  /** C: and E: persist. D: is a RAM disk. Do not serialize ROM or installed files. */
  snapshot():SymbianDriveSnapshot {
    const files = [];
    for(const [key,file] of this.changes)
      if(!key.startsWith('d:')&&!this.shared(key)&&'bytes' in file)files.push({path:file.path,base64:encode(file.bytes)});
    const directories=[...this.directories].filter(([key])=>!key.startsWith('d:')&&!this.shared(key)).map(([,path])=>path);
    if(this.card){
      for(const {path,bytes} of this.card.local.values())files.push({path,base64:encode(bytes)});
      directories.push(...this.card.dirs.values());
    }
    return {version:1,uid:this.uid,files,...(directories.length ? {directories} : {})};
  }

  /** Replace the entire writable layer only once all entries have passed validation. */
  restore(value:unknown) {
    if(this.card)throw Error('请在挂载共享卡前恢复存档');
    if (!value || typeof value !== 'object' || !('version' in value) || value.version!==1 ||
        !('uid' in value) || value.uid!==this.uid || !('files' in value) ||
        !Array.isArray(value.files) || value.files.length>MAX_FILES)
      throw Error('S60 存档格式、条目数量或 UID 无效');
    const next:Files = new Map();
    const directories=new Map<string,string>();
    if ('directories' in value) {
      if (!Array.isArray(value.directories) || value.directories.length>MAX_DIRS)
        throw Error('S60 存档目录列表无效或超过上限');
      for (const name of value.directories) {
        const {key,path}=resolve(name,true);
        if (!this.writable(key,true) || key.startsWith('d:') || directories.has(key) ||
            this.fixedDirectory(key) || this.installed.has(key) || hasFileParent(this.installed,key))
          throw Error('S60 存档目录无效或路径冲突');
        directories.set(key,path);
      }
    }
    for (const file of value.files) {
      if (!file || typeof file !== 'object') throw Error('S60 存档条目无效');
      this.put(next,file.path,decode(file.base64),true,directories);
    }
    this.changes = next;
    this.directories = directories;
  }
}
