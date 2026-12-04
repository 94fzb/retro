import {createCardImage,rm303CardBytes,legacyCardBytes} from '../../core/handset/sd-card';

const blockSize=32768;
const store='blocks';
export const sharedCardId='RM-303';

// Both FatFs and the SD controller write via set(). Only changed blocks go to IndexedDB.
class CardImage extends Uint8Array<ArrayBuffer> {
  static get [Symbol.species]() {return Uint8Array;}
  readonly dirty=new Set<number>();
  override set(data:ArrayLike<number>,offset=0) {
    super.set(data,offset);
    for(let at=offset-offset%blockSize;at<offset+data.length;at+=blockSize)this.dirty.add(at);
  }
}

function transactionDone(tx:IDBTransaction) {
  return new Promise<void>((resolve,reject)=>{
    tx.oncomplete=()=>resolve();
    tx.onabort=()=>reject(tx.error??Error('另一窗口已写入存储卡，请重新打开后再试'));
  });
}

function scan(tx:IDBTransaction,name:string,visit:(key:IDBValidKey,value:unknown)=>void) {
  const cursor=tx.objectStore(name).openCursor();
  cursor.onsuccess=()=>{
    const row=cursor.result;
    if(!row)return;
    try {visit(row.key,row.value);row.continue();} catch {tx.abort();}
  };
}

export async function openSharedCard() {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('retro-handset-sd-'+sharedCardId,2);
    let blocked=false;
    request.onblocked=()=>{blocked=true;reject(Error('请关闭仍使用旧版存储卡的页面，再打开存储卡'));};
    request.onupgradeneeded=()=>{
      if(!request.result.objectStoreNames.contains('sectors'))request.result.createObjectStore('sectors');
      request.result.createObjectStore(store);
    };
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{if(blocked)request.result.close();else resolve(request.result);};
  });
  db.onversionchange=()=>db.close();
  try {
    const image=new CardImage(new ArrayBuffer(rm303CardBytes));
    createCardImage(image);
    const migrated=new Set<string>();
    let revision=0, legacy:Uint8Array<ArrayBuffer>|undefined;
    const tx=db.transaction([store,'sectors']);
    scan(tx,store,(key,value)=>{
      if(typeof key==='string'&&key.startsWith('java:')&&value===true){migrated.add(key);return;}
      if(key===-1 && typeof value==='number' && Number.isSafeInteger(value)){revision=value;return;}
      if(typeof key!=='number'||key<0||key%blockSize||key+blockSize>image.length||
        !(value instanceof Uint8Array)||value.length!==blockSize)throw Error('存储卡块损坏');
      image.set(value,key);
    });
    scan(tx,'sectors',(key,value)=>{
      if(key===-1)return;
      if(typeof key!=='number'||key<0||key%512||key+512>legacyCardBytes||
        !(value instanceof Uint8Array)||value.length!==512)throw Error('旧卡扇区损坏');
      legacy??=createCardImage();
      legacy.set(value,key);
    });
    await transactionDone(tx);
    image.dirty.clear();
    let queue=Promise.resolve();
    function flush(migration=false,javaKey?:string) {
      if(!image.dirty.size&&!migration&&!javaKey)return queue;
      const changes=Array.from(image.dirty,at=>[at,image.slice(at,at+blockSize)] as const);
      image.dirty.clear();
      queue=queue.then(async()=>{
        const tx=db.transaction(migration?[store,'sectors']:store,'readwrite');
        const blocks=tx.objectStore(store), check=blocks.get(-1);
        check.onsuccess=()=>{
          if((check.result??0)!==revision){tx.abort();return;}
          for(const [at,bytes] of changes)blocks.put(bytes,at);
          blocks.put(revision+1,-1);
          if(javaKey)blocks.put(true,javaKey);
          if(migration)tx.objectStore('sectors').clear();
        };
        await transactionDone(tx);
        revision++;
      });
      return queue;
    }
    if(legacy){
      const {expandLegacyCard}=await import('./card-volume');
      await expandLegacyCard(legacy,image);
      await flush(true);
    }
    return {image,flush,migrated,get revision(){return revision;},close:()=>db.close()};
  } catch(e){db.close();throw e;}
}
