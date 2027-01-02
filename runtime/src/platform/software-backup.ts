import {saveBackups,saveKey} from './save-backup';
import {flushSoftwareSaves} from './software-session';
import {loadSave,saveData} from './storage';
import type {SaveTransferOperations} from './player/save-transfer';
import {downloadBlob} from './player/download';

/** File operations for a stopped Java ME or MRP application. Retain its
 * original package hash after exit, independently of any title or filename. */
export function softwareSaveTransfer(platform:'java'|'mrp',sha256:string,name:string):SaveTransferOperations{
  return operations(platform,sha256,name);
}

function operations(platform:'java'|'mrp',sha256:string,name:string,check?:()=>void,stop?:()=>void){
  const kind=platform==='java'?'j2me':'mrp';
  const codec=saveBackups[kind],key=saveKey(kind,sha256);
  return {
    async read(signal?:AbortSignal){
      signal?.throwIfAborted();
      await flushSoftwareSaves();
      signal?.throwIfAborted();
      check?.();
      const data=await loadSave(key);
      signal?.throwIfAborted();
      check?.();
      return codec.blob(sha256,name,data);
    },
    async restore(file:File,signal?:AbortSignal){
      const data=await codec.readFile(sha256,file,signal);
      signal?.throwIfAborted();
      check?.();
      stop?.();
      await flushSoftwareSaves();
      signal?.throwIfAborted();
      check?.();
      await saveData(key,data);
    },
  };
}

/** A live host advances its revision synchronously on stop, launch and disposal.
 * Validate first, drain the stopped guest's writes, then restart only that guest.
 * A superseding launch owns its own status and must never receive an old error. */
export async function transferRunningSave(platform:'java'|'mrp',sha256:string,name:string,host:{
  revision():number;
  stop():void;
  restart():Promise<void>;
},file?:File){
  let revision=host.revision();
  const current=()=>revision===host.revision();
  const transfer=operations(platform,sha256,name,()=>{
    if(!current())throw new DOMException('软件已切换','AbortError');
  },()=>{
    host.stop();
    revision=host.revision();
  });
  try{
    if(!file){
      const blob=await transfer.read();
      if(current())downloadBlob(blob,name+'.save.json');
      return;
    }
    await transfer.restore(file);
    if(!current())return;
    const pending=host.restart();
    revision=host.revision();
    await pending;
    if(current())return 'imported';
  }catch(error){
    if(current())throw error;
  }
}
