import { loadSave, saveData } from './storage.js';
// Keep writes ordered even when React unmounts the NES view during a platform switch.
let writes:Promise<unknown>=Promise.resolve();
export async function loadNesData(kind:'battery'|'state',id:string){await writes;return loadSave('nes:'+kind+':'+id);}
export function saveNesData(kind:'battery'|'state',id:string,value:unknown){
  const pending=writes.then(()=>saveData('nes:'+kind+':'+id,value));
  writes=pending.catch(()=>{});return pending;
}
