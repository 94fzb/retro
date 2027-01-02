import {SymbianDrives,type SymbianDriveSnapshot} from '../core/symbian/drives';
import {linkS60} from '../core/symbian/linker';
import type {SisPackage} from '../core/symbian/sis';
import {loadSave,saveData} from './storage';
import {formatV1,record} from './save-format';

/** Undefined selection and explicitly selecting no optional components
 * are distinct SIS installations. Retain existing IndexedDB keys. */
export function symbianSaveKey(hash:string,sid:number,selected?:readonly number[]){
  const suffix=selected?':options:'+Array.from(new Set(selected)).sort((a,b)=>a-b).join(','):'';
  return 'symbian:'+hash+':'+sid.toString(16)+suffix;
}

export type SaveTransfer={action:'export'}|{action:'import';backup:File};

/** Only the installed EXE and the user's selected components determine the
 * destination. Validate the entire volume in isolation before writing it. */
export async function transferSymbianSave(pkg:SisPackage,installer:Uint8Array,exe:string,hash:string,
                                          selected:readonly number[]|undefined,task:SaveTransfer){
  const drives=new SymbianDrives(pkg,{installer});
  const sid=linkS60(undefined,drives,exe).main.image.sid;
  const key=symbianSaveKey(hash,sid,selected);
  const volume=sid===pkg.uid?drives:new SymbianDrives(pkg,{sid,installer});
  const codec=formatV1('retro-software-symbian','data',value=>{
    if(!record(value)||value.key!==key)throw Error('存档与当前启动程序或可选组件不匹配');
    volume.restore(value.volume);
    return {key,volume:volume.snapshot()};
  });
  if(task.action==='export'){
    const current=await loadSave<{volume?:SymbianDriveSnapshot}>(key);
    if(!current.volume)throw Error('当前应用还没有本地存档');
    const backup=codec.create(hash,pkg.name,{key,volume:current.volume});
    return new Blob([JSON.stringify(backup)],{type:'application/json'});
  }
  // 32 MiB of private files, base64, paths and JSON metadata.
  if(task.backup.size>48*1024*1024)throw Error('存档文件超过 48 MiB');
  let parsed:unknown;
  try{parsed=JSON.parse(await task.backup.text());}catch{throw Error('无法读取 JSON 存档');}
  const checked=codec.read(hash,parsed);
  await saveData(key,{volume:checked.volume});
}
