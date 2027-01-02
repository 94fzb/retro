import {FILE_ROOT,validateFiles} from '../../core/j2me/virtual-files';
import type {PhoneFile,PhoneFiles} from '../j2me';
import {loadSave} from '../storage';
import {openCardFiles} from './card-files';
import {freeCardBytes,entries,readCardFile,setCardTime,writeCardFile} from './card-volume';
import type {FatFsDisk} from 'fatfs-wasm';

const relative=(key:string)=>key.slice(FILE_ROOT.length);
function indexFiles(disk:FatFsDisk) {
  const files:PhoneFiles={[FILE_ROOT]:{directory:true,hidden:false,readable:true,writable:true,modified:0}};
  function visit(directory:string){
    for(const item of entries(disk,directory)){
      const path=directory+'/'+item.name;
      files[FILE_ROOT+path]={directory:item.isDirectory,hidden:item.isHidden,readable:true,writable:!item.isReadOnly,
        modified:item.date.getTime(),...(!item.isDirectory?{size:item.size}:{})};
      // The VM receives metadata first. Read a file only when a JSR-75 stream accesses it.
      if(!item.isDirectory)Object.defineProperty(files[FILE_ROOT+path],'data',{enumerable:true,get:()=>readCardFile(disk,path)});
      if(item.isDirectory)visit(path);
    }
  }
  visit('');
  return files;
}

function putNode(disk:FatFsDisk,path:string,node:PhoneFile,existing=false){
  if(node.directory){if(!existing)disk.mkdir(path);}
  else writeCardFile(disk,path,node.data!,existing);
  if(node.modified>0)setCardTime(disk,path,new Date(node.modified));
  disk.chmod(path,(node.hidden?2:0)|(node.writable?0:1),3);
}

async function migrateJava(id:string,card:Awaited<ReturnType<typeof openCardFiles>>) {
  const marker='java:'+id;
  if(card.storage.migrated.has(marker))return;
  const key='files:'+id;
  const legacy=await loadSave<PhoneFiles>(key);
  if(!Object.keys(legacy).some(k=>k!==FILE_ROOT))return;
  const files=validateFiles(legacy);
  const existing=indexFiles(card.disk);
  const byName=new Map(Object.entries(existing).map(([k,node])=>[k.toUpperCase(),node]));
  const legacyNames=Object.keys(files).map(k=>k.toUpperCase());
  if(new Set(legacyNames).size!==legacyNames.length)throw Error('旧 Java 目录含仅大小写不同的重名文件，无法自动合并到 FAT 卡');
  // Preserve both versions if independently imported MIDlets used the same name.
  const collision=Object.keys(files).some(k=>k!==FILE_ROOT&&byName.has(k.toUpperCase())&&(!files[k].directory||!byName.get(k.toUpperCase())!.directory));
  let prefix='';
  if(collision){
    const base='/Java-'+id.replace(/[^a-zA-Z0-9_-]/g,'_').slice(0,64);
    prefix=base;
    for(let n=2;byName.has((FILE_ROOT+prefix).toUpperCase());n++)prefix=base+'-'+n;
    card.disk.mkdir(prefix);
  }
  for(const [key,node] of Object.entries(files).sort(([a],[b])=>a.length-b.length)){
    if(key===FILE_ROOT||(!prefix&&byName.get(key.toUpperCase())?.directory&&node.directory))continue;
    putNode(card.disk,prefix+relative(key),node);
  }
  await card.storage.flush(false,marker);
}

export async function openJavaCard(id:string){
  const card=await openCardFiles();
  try{
    await migrateJava(id,card);
    const files=indexFiles(card.disk);
    return {files,revision:card.storage.revision,close:card.close,allocatedBytes:card.storage.image.allocatedBytes,
      free(){return freeCardBytes(card.disk,card.storage.image);}};
  }catch(error){card.close();throw error;}
}

export async function persistJavaCard(before:PhoneFiles,after:PhoneFiles,revision:number){
  const target=await openCardFiles();
  try{
    if(target.storage.revision!==revision)throw Error('存储卡已由另一入口修改，请重新打开');
    const onCard=(p:string)=>p.startsWith(FILE_ROOT+'/');
    const removed=Object.keys(before).filter(p=>onCard(p)&&!after[p]).sort((a,b)=>b.length-a.length);
    for(const key of removed)target.disk.unlink(relative(key));
    for(const [key,node] of Object.entries(after).sort(([a],[b])=>a.length-b.length)){
      if(!onCard(key)||before[key]===node)continue;
      const path=relative(key);
      const previous=before[key];
      if(previous&&!previous.writable)target.disk.chmod(path,0,1);
      putNode(target.disk,path,node,!!previous);
    }
    await target.storage.flush();
    return target.storage.revision;
  }finally{target.close();}
}
