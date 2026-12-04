import {sha256Digest} from '../sha256.js';
import type {PaRoot} from '../s40/crypto.js';
// SPDX-License-Identifier: MIT
// Save completed NOR writes and the virtual handset's key.
// Each distinct factory flash image starts a separate handset.
interface ClockState {seconds: number; wall: number; alarm?: number; calibration?: number}
interface FlashMetadata {page: number; key: PaRoot; version: number; rtc?: ClockState}

export async function openFlashStore(factory: BufferSource, bytes: Uint8Array<ArrayBuffer>, proposedKey: PaRoot, warn: (message: string) => void) {
  const digest = new Uint8Array(await sha256Digest(factory));
  const id = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('retro-rm303-' + id, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('flash', { keyPath: 'page' });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const pageSize = 4096;
  let meta!: FlashMetadata;
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('flash', 'readwrite');
      const store = tx.objectStore('flash');
      const all = store.getAll();
      all.onsuccess = () => {
        meta = all.result.find((record) => record.page === -1);
        if (!meta && all.result.length === 0) {
          meta = { page: -1, key: proposedKey, version: 0 };
          store.add(meta);
        }
        const pages = all.result.filter((record) => record.page !== -1);
        if (!meta?.key || (meta.key instanceof Uint8Array ? meta.key.length !== 32 : !crypto.subtle) || !Number.isSafeInteger(meta.version) ||
            pages.some(({ page, data }) => !Number.isInteger(page) || page < 0 || page >= bytes.length / pageSize ||
              !(data instanceof Uint8Array) || data.length !== pageSize)) { tx.abort(); return; }
        tx.oncomplete = () => {
          for (const { page, data } of pages) bytes.set(data, page * pageSize);
          resolve();
        };
      };
      tx.onabort = () => reject(tx.error || new Error('保存的闪存格式无法读取'));
    });
  } catch (error) { db.close(); throw error; }
  const dirty = new Set<number>();
  let timer: ReturnType<typeof setTimeout>|undefined, writing = false, closed = false, failed = false;
  let rtc = meta.rtc, rtcDirty = false;
  function schedule() {
    if (!writing && timer === undefined) timer = setTimeout(flush, 150);
  }
  function flush() {
    clearTimeout(timer);
    timer = undefined;
    if (failed || writing) return;
    if (!dirty.size && !rtcDirty) { if (closed) db.close(); return; }
    const checkpoint = { ...meta, version: meta.version + 1, rtc };
    rtcDirty = false;
    const writes = Array.from(dirty, page => ({ page, data: bytes.slice(page * pageSize, (page + 1) * pageSize) }));
    dirty.clear();
    writing = true;
    const tx = db.transaction('flash', 'readwrite');
    const store = tx.objectStore('flash'), read = store.get(-1);
    let conflict = false;
    read.onsuccess = () => {
      if (read.result?.version !== meta.version) { conflict = true; tx.abort(); return; }
      for (const record of writes) store.put(record);
      store.put(checkpoint);
    };
    tx.oncomplete = () => {
      writing = false;
      meta = checkpoint;
      if (closed) flush();
      else if (dirty.size || rtcDirty) schedule();
    };
    tx.onabort = () => {
      failed = true;
      dirty.clear();
      db.close();
      warn(conflict ? '另一窗口已保存这部手机，本窗口的后续进度仅在当前页面保留。' : '浏览器保存失败，本次进度仅在当前页面保留。');
    };
  }
  return {
    key: meta.key,
    get rtc() { return rtc; },
    saveRtc(state: ClockState) {
      if (closed || failed) return;
      rtc = state;
      rtcDirty = true;
      schedule();
    },
    changed(address: number, size: number) {
      if (failed || closed) return;
      const last = Math.floor((address + size - 1) / pageSize);
      for (let page = Math.floor(address / pageSize); page <= last; page++) dirty.add(page);
      schedule();
    },
    flush,
    close() { closed = true; flush(); },
  };
}
