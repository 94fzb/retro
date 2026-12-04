// SPDX-License-Identifier: MIT
import {createCardImage, createSdCard} from '../../core/handset/sd-card';

import {openSharedCard,sharedCardId} from './shared-card';

export async function openSdStorage(id: string, warn: (message: string) => void) {
  if(id===sharedCardId){
    const storage=await openSharedCard();
    let scheduled=false,failed=false;
    function changed(){
      if(scheduled||failed)return;
      scheduled=true;
      queueMicrotask(()=>{
        scheduled=false;
        void storage.flush().catch(error=>{if(!failed)warn('microSD 保存失败：'+error.message);failed=true;});
      });
    }
    return {card:createSdCard(storage.image,changed),async close(){
      try{await storage.flush();}catch(error){if(!failed)warn('microSD 保存失败：'+String(error));}finally{storage.close();}
    }};
  }
  const image = createCardImage();
  let db: IDBDatabase | undefined, version = 0, failed = false;
  let lastWrite = Promise.resolve();
  let pending: Map<number, Uint8Array> | undefined;
  try {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('retro-handset-sd-' + id, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('sectors');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    db = database;
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction('sectors');
      const cursor = tx.objectStore('sectors').openCursor();
      cursor.onsuccess = () => {
        const row = cursor.result;
        if (!row) return;
        if (row.key === -1 && Number.isSafeInteger(row.value)) version = row.value;
        else if (typeof row.key === 'number' && Number.isInteger(row.key) && row.key >= 0 && row.key % 512 === 0 &&
          row.key + 512 <= image.length && row.value instanceof Uint8Array && row.value.length === 512) {
          image.set(row.value, row.key);
        } else { tx.abort(); return; }
        row.continue();
      };
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('存储卡数据无效'));
    });
  } catch (error) {
    db?.close();
    db = undefined;
    warn('无法读取已保存的 microSD，本次使用临时卡。' + (error instanceof Error ? error.message : String(error)));
  }
  function changed(offset: number) {
    if (!db || failed) return;
    // Group sectors written in the same CPU slice into one transaction.
    if (!pending) {
      const changes = pending = new Map<number, Uint8Array>();
      const tx = db.transaction('sectors', 'readwrite');
      const store = tx.objectStore('sectors');
      const revision = store.get(-1);
      queueMicrotask(() => { pending = undefined; });
      revision.onsuccess = () => {
        if (failed || (revision.result ?? 0) !== version) { tx.abort(); return; }
        for (const [at, bytes] of changes) store.put(bytes, at);
        store.put(version + 1, -1);
      };
      // Read/write transactions on this store finish in creation order.
      lastWrite = new Promise<void>(resolve => {
        tx.oncomplete = () => { version++; resolve(); };
        tx.onabort = () => {
          if (!failed) warn('microSD 保存失败或另一窗口已写入，当前页面仍可读取本次修改。');
          failed = true;
          resolve();
        };
      });
    }
    pending.set(offset, image.slice(offset, offset + 512));
  }
  return {
    card: createSdCard(image, changed),
    close() {
      db?.close();
      db = undefined;
      return lastWrite;
    },
  };
}
