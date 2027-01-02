let database: Promise<IDBDatabase> | undefined;

function db(){
  if(database)return database;
  function invalidate(){
    if(database===pending)database=undefined;
  }
  const pending=new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('retro-software',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('saves');
    request.onblocked=()=>reject(Error('请关闭占用存档数据库的其他页面后重试'));
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const connection=request.result;
      // A blocked open can finish after its caller has already retried.
      if(database!==pending){connection.close();return;}
      connection.onversionchange=()=>{invalidate();connection.close();};
      connection.onclose=invalidate;
      resolve(connection);
    };
  });
  database=pending;
  pending.catch(invalidate);
  return pending;
}

async function access(mode:'readonly'|'readwrite',operation:(store:IDBObjectStore)=>IDBRequest){
  const connection=await db();
  return new Promise<unknown>((resolve,reject)=>{
    const tx=connection.transaction('saves',mode);
    const request=operation(tx.objectStore('saves'));
    request.onerror=()=>reject(request.error);
    tx.onabort=tx.onerror=()=>reject(tx.error??Error(mode==='readonly'?'存档未能读取':'存档未能写入'));
    tx.oncomplete=()=>resolve(request.result);
  });
}

export async function loadSave<T = Record<string,unknown>>(id:string){
  return (await access('readonly',store=>store.get(id))??{}) as T;
}
export async function saveData(id:string,stores:unknown){
  await access('readwrite',store=>store.put(stores,id));
}
export async function deleteSave(id:string|IDBKeyRange){
  await access('readwrite',store=>store.delete(id));
}
// Separate keys preserve the existing RMS format and require no schema migration.
export const loadPhoneFiles=(id: string)=>loadSave<import('./j2me').PhoneFiles>('files:'+id);
export const savePhoneFiles=(id: string,files: any)=>saveData('files:'+id,files);
