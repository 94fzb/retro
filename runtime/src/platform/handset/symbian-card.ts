import {FatFsMode,type FatFsDisk} from 'fatfs-wasm';
import type {SymbianCard} from '../../core/symbian/drives';
import {openCardFiles} from './card-files';
import {freeCardBytes,writeCardFile} from './card-volume';

type Entry=SymbianCard['entries'][number];
const maxEntries=16384;
const encoder=new TextEncoder();
const fatPath=(path:string)=>path.slice(2).replaceAll('\\','/');

// FatFs may enumerate only the 8.3 alias when an LFN exceeds its UTF-8
// output buffer. stat() can also echo an alias supplied by the caller.
function validName(name:string){
  if(!name||name.length>255||name.normalize('NFC')!==name||/[. ]$/.test(name)||
     /[\x00-\x1f\x7f\\/:*?"<>|\ud800-\udfff\ufffd\ufeff]/u.test(name))return false;
  if(/^[^ .]{0,6}~[\da-f]{1,7}(?:\.[^ .]{1,3})?$/i.test(name)&&name.split('.')[0].length<=8)return false;
  return encoder.encode(name).length<=255;
}

function validPath(path:string){
  if(typeof path!=='string'||path.length>256||!path.startsWith('E:\\'))return false;
  const parts=path.slice(3).split('\\');
  return !/^(sys|resource|private)$/i.test(parts[0])&&parts.every(validName);
}

function indexCard(disk:FatFsDisk){
  const nodes=new Map<string,Entry>();
  const pending=[{path:'E:',readOnly:false}];
  let count=0;
  while(pending.length){
    const parent=pending.pop()!;
    const dir=disk.openDir(fatPath(parent.path));
    try{
      for(const item of dir){
        if(++count>maxEntries)throw Error('存储卡目录项超过上限');
        const path=parent.path+'\\'+item.name;
        if(!validName(item.name)||!validPath(path))continue;
        const readOnly=parent.readOnly||item.isReadOnly||item.isSystem;
        const directory=item.isDirectory;
        const key=path.toLowerCase();
        if(nodes.has(key))throw Error('存储卡存在重名路径');
        nodes.set(key,{path,directory,size:directory?0:item.size,readOnly});
        if(directory)pending.push({path,readOnly});
      }
    }finally{dir.close();}
  }
  // Reserve space for skipped entries as well, so this volume can always
  // be indexed again after a successful commit.
  return {nodes,limit:maxEntries-count+nodes.size};
}

function exact(nodes:Map<string,Entry>,path:string){
  if(!validPath(path))throw Error('S60 存储卡路径无效');
  const node=nodes.get(path.toLowerCase());
  if(node&&node.path!==path)throw Error('S60 存储卡路径与原名不符');
  return node;
}

function readRange(disk:FatFsDisk,node:Entry,offset:number,length:number){
  if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<0)
    throw Error('S60 存储卡读取范围无效');
  if(offset>=node.size||!length)return new Uint8Array();
  const file=disk.open(fatPath(node.path),FatFsMode.READ);
  try{
    const bytes=new Uint8Array(Math.min(length,node.size-offset));
    file.lseek(offset);
    if(file.tell()!==offset)throw Error('存储卡文件定位失败');
    for(let at=0;at<bytes.length;at+=65536){
      const part=bytes.subarray(at,at+65536);
      if(file.read(part)!==part.length)throw Error('存储卡文件读取不完整');
    }
    return bytes;
  }finally{file.close();}
}

// The disk is a private snapshot until shared-card.flush checks the revision
// and commits its dirty blocks in one IndexedDB transaction.
type MountedCard=SymbianCard & {readonly allocatedBytes:number;close():void};
export async function openSymbianCard():Promise<MountedCard>{
  const volume=await openCardFiles();
  const {disk,storage}=volume;
  let closed=false,busy=false;
  function close(){
    if(!closed){closed=true;volume.close();}
  }
  function ready(){
    if(closed||busy)throw Error('S60 存储卡已关闭或正在写入');
  }
  try{
    const {nodes,limit}=indexCard(disk);
    const list=()=>Array.from(nodes.values(),node=>({...node}));
    function target(path:string,directory=false){
      if(!validPath(path))throw Error('S60 存储卡路径无效');
      const names=path.slice(3).split('\\');
      const leaf=directory?'':names.pop()!;
      let parent='E:';
      for(const name of names){
        const proposed=parent+'\\'+name;
        const key=proposed.toLowerCase(),node=nodes.get(key);
        if(node){
          if(!node.directory||node.readOnly)throw Error('存储卡路径不是可写目录');
          parent=node.path; // Only pass the enumerated spelling to FatFs.
          continue;
        }
        // Never treat FR_EXIST as success. A FAT alias may resolve to an
        // unlisted parent, even if the final filename is brand new.
        disk.mkdir(fatPath(proposed));
        nodes.set(key,{path:proposed,directory:true,size:0,readOnly:false});
        parent=proposed;
      }
      return directory?parent:parent+'\\'+leaf;
    }
    const card:MountedCard={
      get allocatedBytes(){return storage.image.allocatedBytes;},
      capacity:storage.image.length,
      free:freeCardBytes(disk,storage.image),
      entries:list(),
      read(path,offset,length){
        ready();
        const node=exact(nodes,path);
        if(!node||node.directory||node.size>storage.image.length)throw Error('存储卡文件无效');
        return readRange(disk,node,offset,length);
      },
      async commit({removed,directories,files}){
        ready();
        busy=true;
        try{
          for(const path of removed){
            const node=exact(nodes,path);
            if(!node||node.readOnly)throw Error('存储卡文件不存在或只读');
            disk.unlink(fatPath(node.path));
            nodes.delete(path.toLowerCase());
          }
          for(const path of directories)target(path,true);
          for(const {path:requested,bytes} of files){
            const path=target(requested);
            const node=exact(nodes,path);
            if(node?.directory||node?.readOnly)throw Error('存储卡文件为目录或只读');
            // Only the original enumerated name can use CREATE_ALWAYS.
            // A new name, including any alternate FAT spelling, uses CREATE_NEW.
            const name=fatPath(path);
            const hidden=node&&disk.stat(name).isHidden;
            writeCardFile(disk,name,bytes,!!node);
            // FatFs resets hidden when truncating via CREATE_ALWAYS.
            if(hidden)disk.chmod(name,2,2);
            nodes.set(path.toLowerCase(),{path,directory:false,size:bytes.length,readOnly:false});
          }
          if(nodes.size>limit)throw Error('存储卡目录项超过上限');
          const free=freeCardBytes(disk,storage.image);
          await storage.flush();
          card.entries=list();
          card.free=free;
        }catch(error){
          // A failed batch may already have dirty FAT blocks. Discard this
          // snapshot entirely so no later flush can commit part of it.
          close();
          throw error;
        }finally{busy=false;}
      },
      close,
    };
    return card;
  }catch(error){close();throw error;}
}
