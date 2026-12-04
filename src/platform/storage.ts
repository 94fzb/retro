let database: Promise<IDBDatabase> | undefined;
function db(){return database ||= new Promise<IDBDatabase>((resolve,reject)=>{
  const r=indexedDB.open('retro-software',1);
  r.onupgradeneeded=()=>r.result.createObjectStore('saves');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error);
});}
export async function loadSave<T = Record<string,unknown>>(id: string){const d=await db();return new Promise<T>((resolve,reject)=>{const r=d.transaction('saves').objectStore('saves').get(id);r.onsuccess=()=>resolve(r.result||{});r.onerror=()=>reject(r.error);});}
export async function saveData(id: string,stores: unknown){const d=await db();return new Promise<void>((resolve,reject)=>{const tx=d.transaction('saves','readwrite');tx.objectStore('saves').put(stores,id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);tx.onabort=()=>reject(tx.error||new Error('存档未能写入'));});}
// Separate keys preserve the existing RMS format and require no schema migration.
export const loadPhoneFiles=(id: string)=>loadSave<import('./j2me').PhoneFiles>('files:'+id);
export const savePhoneFiles=(id: string,files: any)=>saveData('files:'+id,files);
