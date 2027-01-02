import {createCardImage,formatCard,rm303CardBytes,legacyCardBytes,type CardStorage} from '../../core/handset/sd-card';

const blockSize=32768;
const store='blocks';
export const sharedCardId='RM-303';

// Allocate only populated blocks. Once handed to a queued transaction, a
// block stays immutable until copied by the first write of the next batch.
export class CardImage implements CardStorage {
  readonly length=rm303CardBytes;
  readonly byteLength=this.length;
  private blocks=new Map<number,Uint8Array>();
  private dirty=new Map<number,Uint8Array>();
  constructor(){
    formatCard(this);
    this.dirty.clear();
  }
  get allocatedBytes(){return this.blocks.size*blockSize;}
  get changed(){return this.dirty.size>0;}
  restore(at:number,block:Uint8Array){
    if(!Number.isSafeInteger(at)||at<0||at%blockSize||at+blockSize>this.length||
       !(block instanceof Uint8Array)||block.length!==blockSize)throw Error('存储卡块损坏');
    this.blocks.set(at,block);
  }
  takeChanges(){
    const changes=this.dirty;
    this.dirty=new Map();
    return changes;
  }
  private range(start:number,end:number,visit:(at:number,index:number,offset:number,count:number)=>void){
    if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||end>this.length)
      throw RangeError('存储卡读写范围无效');
    for(let pos=start;pos<end;){
      const offset=pos%blockSize,count=Math.min(blockSize-offset,end-pos);
      visit(pos-offset,pos-start,offset,count);
      pos+=count;
    }
  }
  set(data:ArrayLike<number>,start=0){
    const bytes=data instanceof Uint8Array?data:Uint8Array.from(data);
    this.range(start,start+bytes.length,(at,index,offset,count)=>{
      let block=this.dirty.get(at);
      if(!block){
        block=this.blocks.get(at)?.slice()??new Uint8Array(blockSize);
        this.blocks.set(at,block);
        this.dirty.set(at,block);
      }
      block.set(bytes.subarray(index,index+count),offset);
    });
  }
  subarray(start=0,end=this.length){
    if(start<0||end>this.length||end<start)throw RangeError('存储卡读取范围无效');
    const bytes=new Uint8Array(end-start);
    this.range(start,end,(at,index,offset,count)=>{
      const block=this.blocks.get(at);
      if(block)bytes.set(block.subarray(offset,offset+count),index);
    });
    return bytes;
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
    const image=new CardImage();
    const migrated=new Set<string>();
    let revision=0, legacy:Uint8Array<ArrayBuffer>|undefined;
    const tx=db.transaction([store,'sectors']);
    scan(tx,store,(key,value)=>{
      if(typeof key==='string'&&key.startsWith('java:')&&value===true){migrated.add(key);return;}
      if(key===-1 && typeof value==='number' && Number.isSafeInteger(value)){revision=value;return;}
      if(typeof key!=='number'||!(value instanceof Uint8Array))throw Error('存储卡块损坏');
      image.restore(key,value);
    });
    scan(tx,'sectors',(key,value)=>{
      if(key===-1)return;
      if(typeof key!=='number'||key<0||key%512||key+512>legacyCardBytes||
        !(value instanceof Uint8Array)||value.length!==512)throw Error('旧卡扇区损坏');
      legacy??=createCardImage();
      legacy.set(value,key);
    });
    await transactionDone(tx);
    let queue=Promise.resolve();
    function flush(migration=false,javaKey?:string) {
      if(!image.changed&&!migration&&!javaKey)return queue;
      const changes=image.takeChanges();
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
