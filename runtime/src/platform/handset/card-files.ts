import {openSharedCard} from './shared-card';
import {freeCardBytes,entries,mountVolume,readCardFile,setCardTime,writeCardFile} from './card-volume';
import {validFileName} from '../../core/j2me/virtual-files';

/** @internal The FatFs handle stays in the runtime. Hosts use manageCard and exportCardFile. */
export async function openCardFiles() {
  const storage=await openSharedCard();
  try {
    const disk=await mountVolume(storage.image);
    return {storage,disk,close(){try{disk.unmount();}finally{storage.close();}}};
  }catch(error){storage.close();throw error;}
}

function checkedPath(path:string) {
  if(path!==''&&(!path.startsWith('/')||!path.slice(1).split('/').every(name=>validFileName(name)&&!/[. ]$/.test(name)))) {
    throw Error('存储卡路径无效');
  }
  return path;
}

/** Each host operation sees a fresh snapshot. A failed mutation never commits partial FAT updates. */
export async function manageCard(path:string, action?:{type:'import';file:File}|{type:'mkdir';name:string}|{type:'delete';name:string}) {
  checkedPath(path);
  const card=await openCardFiles();
  try {
    if(action){
      const name=action.type==='import'?action.file.name:action.name;
      if(!validFileName(name)||/[. ]$/.test(name))throw Error('无效的 FAT 文件名');
      const dest=path+'/'+name;
      if(action.type==='import'){
        if(action.file.size>card.storage.image.length)throw Error('文件超过存储卡容量');
        writeCardFile(card.disk,dest,new Uint8Array(await action.file.arrayBuffer()));
        setCardTime(card.disk,dest,new Date(action.file.lastModified));
      }else if(action.type==='mkdir')card.disk.mkdir(dest);
      else card.disk.unlink(dest);
      await card.storage.flush();
    }
    return {capacity:card.storage.image.length,free:freeCardBytes(card.disk,card.storage.image),
      entries:entries(card.disk,path).map(e=>({name:e.name,size:e.size,directory:e.isDirectory}))};
  }finally{card.close();}
}

export async function exportCardFile(path:string,limit?:{bytes:number;message:string}){
  checkedPath(path);
  const card=await openCardFiles();
  try{
    // A different window may have replaced the file since enumeration.
    if(limit&&card.disk.stat(path).size>limit.bytes)throw Error(limit.message);
    return readCardFile(card.disk,path);
  }finally{card.close();}
}
