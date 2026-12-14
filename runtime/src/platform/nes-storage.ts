import { loadSave, saveData } from './storage.js';
import { saveBackups, saveKey } from './save-backup.js';
import type {NesSnapshot} from './nes';

export const NES_SAVE_SLOTS = [1,2,3] as const;
export type NesSaveSlot = typeof NES_SAVE_SLOTS[number];

function key(kind:'battery'|'state',id:string,slot:NesSaveSlot){
  if(!NES_SAVE_SLOTS.includes(slot)||kind==='battery'&&slot!==1)throw Error('NES 存档槽位无效');
  const base=saveKey(`nes:${kind}`,id);
  // Slot 1 is the single save used by earlier hosts.
  return slot===1?base:base+':'+slot;
}

// Keep writes ordered even when React unmounts the NES view during a platform switch.
let writes:Promise<unknown>=Promise.resolve();
export async function loadNesData(kind:'battery'|'state',id:string,slot:NesSaveSlot=1){
  await writes;
  return loadSave(key(kind,id,slot));
}
export function saveNesData(kind:'battery'|'state',id:string,value:unknown,slot:NesSaveSlot=1){
  const pending=writes.then(()=>saveData(key(kind,id,slot),value));
  writes=pending.catch(()=>{});return pending;
}

export async function saveNesState(id:string,name:string,snapshot:NesSnapshot,slot:NesSaveSlot=1){
  const backup={...saveBackups.nes.create(id,name,snapshot),savedAt:Date.now()};
  await saveNesData('state',id,backup,slot);
  return {savedAt:backup.savedAt};
}

export async function loadNesState(id:string,slot:NesSaveSlot=1){
  const backup=await loadNesData('state',id,slot);
  if(!Object.keys(backup).length)return undefined;
  const snapshot=saveBackups.nes.read(id,backup);
  const time=backup.savedAt;
  const savedAt=typeof time==='number'&&Number.isSafeInteger(time)&&time>0&&time<=8640000000000000?time:null;
  return {snapshot,savedAt};
}
