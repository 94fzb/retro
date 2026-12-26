// SPDX-License-Identifier: MIT
import type {SplitPak} from './split-pak.js';
const MAX_FILE=8*1024*1024,MAX_TOTAL=32*1024*1024,MAX_ENTRIES=512;
let gbkCharacters: Map<any, any>;
export function encodeMrpFilename(text: string){
  if(/^[\x00-\x7f]*$/.test(text))return Uint8Array.from(text,c=>c.charCodeAt(0));
  if(!gbkCharacters){
    const decoder=new TextDecoder('gbk');gbkCharacters=new Map();
    for(let i=0;i<=128;i++)gbkCharacters.set(decoder.decode(Uint8Array.of(i)),[i]);
    for(let hi=0x81;hi<=0xfe;hi++)for(let lo=0x40;lo<=0xfe;lo++){
      if(lo===0x7f)continue;const bytes=[hi,lo],char=decoder.decode(Uint8Array.from(bytes));
      if(char.length===1&&char!=='\ufffd'&&!gbkCharacters.has(char))gbkCharacters.set(char,bytes);
    }
  }
  const bytes=[];for(const char of text){const encoded=gbkCharacters.get(char);if(!encoded)throw new Error('MRP 文件名无法编码为 GBK');bytes.push(...encoded);}return Uint8Array.from(bytes);
}
export function mrpPath(path: string){
  if(typeof path!=='string'||path.length>1024||/[\x00-\x1f]/.test(path))throw new Error('MRP 文件路径无效');
  // SDK web views also pass local drive paths as file://E:\... . These still
  // address only the VM's virtual files; no host filesystem/URL is accessed.
  const parts=path.replace(/^file:\/\/(?=[a-z]:[\\/])/i,'').replaceAll('\\','/').replace(/^(?:[a-z]:)?\/?(?:mythroad(?:\/|$))?/i,'').split('/').filter(x=>x&&x!=='.');
  if(parts.some(x=>x==='..'||x.length>255||x.includes(':')))throw new Error('MRP 文件路径越界');
  return parts.join('/');
}
export function validateMrpSave(value: Record<string, any> = {}): {version:number;files:Record<string,number[]>;directories:string[]}{
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('MRP 存档格式无效');
  if(!Object.keys(value).length)return {version:1,files:{},directories:[]};
  if(value.version!==1||!value.files||typeof value.files!=='object'||Array.isArray(value.files)||!Array.isArray(value.directories))throw new Error('MRP 存档格式无效');
  if(Object.keys(value.files).length+value.directories.length>MAX_ENTRIES)throw new Error('MRP 存档条目超过上限');
  const files: Record<string, number[]>=Object.create(null),directories=[],seen=new Set<string>();let total=0;
  for(const dir of value.directories){if(typeof dir!=='string'||!dir||mrpPath(dir)!==dir||seen.has(dir))throw new Error('MRP 目录无效');seen.add(dir);directories.push(dir);}
  for(const [name,data]of Object.entries(value.files)){
    if(!name||mrpPath(name)!==name||seen.has(name)||!(data instanceof Uint8Array)&&(!Array.isArray(data)||!data.every(x=>Number.isInteger(x)&&x>=0&&x<=255)))throw new Error('MRP 存档文件无效');
    if(data.length>MAX_FILE)throw new Error('MRP 单文件超过 8 MiB');total+=data.length;seen.add(name);files[name]=Array.from(data);
  }
  if(total>MAX_TOTAL||seen.size>MAX_ENTRIES)throw new Error('MRP 存档容量超过上限');
  for(const name of seen){const p=name.lastIndexOf('/');if(p>=0&&!directories.includes(name.slice(0,p)))throw new Error('MRP 存档缺少父目录');}
  return {version:1,files,directories};
}
export class MrpFiles {
  declare data: ReturnType<typeof validateMrpSave>;
  declare store: (saved: ReturnType<typeof validateMrpSave>) => Promise<void> | void;
  declare log: (message: string) => void;
  declare handles: Map<any, any>;
  declare searches: Map<any, any>;
  declare mounted: Map<any, any>;
  declare next: number;
  declare cwd: string;
  private readonly resourceDirectories = new Set<string>();
  private get directories() {
    return this.resourceDirectories.size ? [...this.data.directories, ...this.resourceDirectories] : this.data.directories;
  }

  constructor(saved: any,store: MrpFiles['store']=async()=>{},log: MrpFiles['log']=()=>{}){this.data=validateMrpSave(saved);this.store=store;this.log=log;this.handles=new Map();this.searches=new Map();this.mounted=new Map();this.next=1;this.cwd='';}
  resolve(name: string){
    const path=mrpPath(name),absolute=/^(?:(?:file:\/\/)?[a-z]:|[\\/]|mythroad[\\/])/i.test(name);
    const full=mrpPath(!absolute&&this.cwd?this.cwd+(path?'/'+path:''):path);
    // FAT-style lookup. Keep existing spelling on disk and leave the archive
    // index, script strings and non-ASCII characters untouched.
    if(!full||this.mounted.has(full)||Object.hasOwn(this.data.files,full)||this.directories.includes(full))return full;
    const fold=(s:string)=>s.replace(/[A-Z]/g,c=>c.toLowerCase());
    let resolved='';
    for(const component of full.split('/')){
      const candidate=resolved?resolved+'/'+component:component;
      if(this.directories.includes(candidate)||Object.hasOwn(this.data.files,candidate)||this.mounted.has(candidate)){
        resolved=candidate;
        continue;
      }
      const prefix=resolved?resolved+'/':'';
      const key=fold(component);
      const matches=new Set([...this.directories,...Object.keys(this.data.files),...this.mounted.keys()]
        .filter(name=>name.startsWith(prefix)&&fold(name.slice(prefix.length))===key));
      if(matches.size>1)throw new Error('MRP 文件名大小写不唯一');
      resolved=matches.values().next().value??candidate;
    }
    return resolved;
  }
  get currentDirectory(){return 'C:/mythroad/'+(this.cwd?this.cwd+'/':'');}
  changeDirectory(name: string){
    if(/^[a-z](?::|$)/i.test(name)&&!/^c(?::|$)/i.test(name))return -1;
    const path=/^c:?$/i.test(name)?'':this.resolve(name);
    if(path&&!this.directories.includes(path))return -1;this.cwd=path;return 0;
  }
  get diskSpace(){const used=Object.values(this.data.files).reduce((total,bytes)=>total+bytes.length,0);return {total:MAX_TOTAL,free:MAX_TOTAL-used};}
  list(name: string){
    const directory=this.resolve(name);if(directory&&!this.directories.includes(directory))return null;
    const prefix=directory?directory+'/':'';
    return [...new Set([...this.directories,...Object.keys(this.data.files),...this.mounted.keys()].filter(p=>p.startsWith(prefix)&&p!==directory).map(p=>p.slice(prefix.length).split('/')[0]))].sort();
  }
  findStart(name: string){const entries=this.list(name);if(!entries?.length||this.searches.size>=64)return -1;const id=this.next++;this.searches.set(id,{entries,index:0});return id;}
  findName(id: number){const search=this.searches.get(id);return search?.entries[search.index]??null;}
  findAdvance(id: number){const search=this.searches.get(id);if(search)search.index++;}
  findStop(id: number){return this.searches.delete(id)?0:-1;}
  mount(name: string,bytes: Uint8Array<ArrayBuffer>){name=mrpPath(name);if(!name||this.directories.includes(name))throw new Error("MRP 挂载路径无效");this.mounted.set(name,new Uint8Array(bytes));}
  mountResource({folder, name, bytes}: SplitPak) {
    if (!/^[a-z0-9_-]{1,8}$/i.test(folder) || !/^[a-z0-9_-]{1,8}\.pak$/i.test(name) ||
        mrpPath(folder) !== folder) return false;
    return this.mountReadOnly(folder,name,bytes);
  }
  mountSmsPlugin(bytes: Uint8Array<ArrayBuffer>) {
    return this.mountReadOnly('plugins','netpay.mrp',bytes);
  }
  private mountReadOnly(folder: string, name: string, bytes: Uint8Array<ArrayBuffer>) {
    if (!bytes.length || bytes.length > MAX_FILE) return false;
    const same = (a: string, b: string) => a.replace(/[A-Z]/g, c => c.toLowerCase()) === b.toLowerCase();
    const dirs = this.directories.filter(d => same(d, folder));
    if (dirs.length > 1) return false;
    const target = (dirs[0] ?? folder) + '/' + name;
    // Existing saves, directories and mounted files always win, including
    // a conflicting parent file and ambiguous legacy FAT spellings.
    if ([...Object.keys(this.data.files), ...this.mounted.keys()].some(x => same(x, folder) || same(x, target)) ||
        this.data.directories.some(x => same(x, target))) return false;
    this.mount(target, bytes);
    if (!dirs.length) this.resourceDirectories.add(folder);
    return true;
  }
  async commit(next: any){
    try{
      // Materialize a virtual parent only when a real save needs it. The
      // archive itself never enters the save, even on unrelated writes.
      const materialized = [...this.resourceDirectories].filter(dir =>
        [...next.directories,...Object.keys(next.files)].some(x=>x.startsWith(dir+'/')));
      if(materialized.length)next={...next,directories:[...next.directories,...materialized]};
      const valid=validateMrpSave(next);await this.store(valid);this.data=valid;
      for(const dir of materialized)this.resourceDirectories.delete(dir);
      return true;
    }
    catch(e){this.log('MRP 文件保存失败：'+((e instanceof Error ? e.message : String(e))||e));return false;}
  }
  async rename(from: string,to: string){
    const source=this.resolve(from),target=this.resolve(to);
    if(!target||!Object.hasOwn(this.data.files,source)||this.mounted.has(source)||this.mounted.has(target)
      ||this.directories.includes(target)||[...this.handles.values()].some(h=>h.name===source||h.name===target))return -1;
    if(source===target)return 0;
    if(Object.hasOwn(this.data.files,target))return -1;
    const files={...this.data.files,[target]:this.data.files[source]};
    delete files[source];
    return await this.commit({...this.data,files})?0:-1;
  }
  async open(name: string,mode: number){
    name=this.resolve(name);if(!name||this.handles.size>=64||this.directories.includes(name)||![1,2,4].includes(mode&7)||mode&~63)return 0;
    if(this.mounted.has(name)){if((mode&7)!==1)return 0;const id=this.next++;this.handles.set(id,{name,position:0,read:true,write:false,mounted:this.mounted.get(name)});return id;}
    // Some SDKs alias SHARD and RECREATE to bit 16. Never truncate
    // a read-only open, mounted package or file held by another handle.
    const recreate=!!(mode&16)&&!!(mode&6);
    if(recreate&&[...this.handles.values()].some(h=>h.name===name))return 0;
    if(recreate||!Object.hasOwn(this.data.files,name)){
      if(!recreate&&!(mode&8))return 0;
      if(!await this.commit({...this.data,files:{...this.data.files,[name]:[]}}))return 0;
    }
    const id=this.next++;this.handles.set(id,{name,position:0,read:!!(mode&5),write:!!(mode&6)});return id;
  }
  read(id: number,length: number){const h=this.handles.get(id);if(!h?.read||!Number.isInteger(length)||length<0||length>MAX_FILE)return null;const data=h.mounted||this.data.files[h.name];if(!data)return null;const out=Uint8Array.from(data.slice(h.position,h.position+length));h.position+=out.length;return out;}
  async write(id: number,bytes: Uint8Array<ArrayBuffer>){
    const h=this.handles.get(id);if(!h?.write||h.position+bytes.length>MAX_FILE)return -1;
    const previous=this.data.files[h.name];if(!previous)return -1;
    const next=new Uint8Array(Math.max(previous.length,h.position+bytes.length));next.set(previous);next.set(bytes,h.position);
    if(!await this.commit({...this.data,files:{...this.data.files,[h.name]:Array.from(next)}}))return -1;
    h.position+=bytes.length;return bytes.length;
  }
  seek(id: number,offset: number,whence: number){const h=this.handles.get(id);if(!h||!Number.isInteger(offset)||!Number.isInteger(whence)||whence<0||whence>2)return -1;const pos=(whence===0?0:whence===1?h.position:h.mounted?.length||this.data.files[h.name]?.length||0)+offset;if(pos<0||pos>Math.max(MAX_FILE,h.mounted?.length||0))return -1;h.position=pos;return 0;}
  close(id: number){return this.handles.delete(id)?0:-1;}
  info(name: string){name=this.resolve(name);return !name||this.directories.includes(name)?2:this.mounted.has(name)||Object.hasOwn(this.data.files,name)?1:8;}
  length(name: string){name=this.resolve(name);return this.mounted.get(name)?.length??this.data.files[name]?.length??-1;}
  async remove(name: string,directory=false){
    name=this.resolve(name);if(this.mounted.has(name))return -1;if([...this.handles.values()].some(h=>h.name===name))return -1;
    if(directory){if(!name||this.cwd===name||this.cwd.startsWith(name+'/')||!this.data.directories.includes(name)||[...Object.keys(this.data.files),...this.data.directories,...this.mounted.keys()].some(x=>x.startsWith(name+'/')))return -1;return await this.commit({...this.data,directories:this.data.directories.filter((x)=>x!==name)})?0:-1;}
    if(!Object.hasOwn(this.data.files,name))return -1;
    const files={...this.data.files};delete files[name];return await this.commit({...this.data,files})?0:-1;
  }
  async mkdir(name: string){if(this.info(name)!==8)return -1;name=this.resolve(name);if(!name)return -1;return await this.commit({...this.data,directories:[...this.data.directories,name]})?0:-1;}
}
