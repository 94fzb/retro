// PNGs are already compressed. Concatenate them in manifest order without another
// compression layer; the manifest's byte lengths supply the slice boundaries.
import {sha256Digest} from '../core/sha256';
export const HD_BUNDLE_CACHE = 'retro-hd-bundles-v1';
export type DownloadProgress = (loaded:number,total:number)=>void;
const CACHE_PACKS = 3;
export const imageDigest = async (bytes: Uint8Array<ArrayBuffer>) => Array.from(new Uint8Array(await sha256Digest(bytes)),
  b => b.toString(16).padStart(2, '0')).join('');

async function responseBytes(response: Response, expected: number, signal: AbortSignal, onProgress: DownloadProgress = () => {}) {
  if (!response.ok || !response.body) throw new Error('高清素材下载失败（' + response.status + '）');
  const reader = response.body.getReader(), bytes = new Uint8Array(expected);
  let length = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal?.addEventListener('abort', abort, {once: true});
  try {
    for (;;) {
      signal?.throwIfAborted();
      const {done, value} = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (length + value.length > expected) throw new Error('高清素材超过声明大小');
      bytes.set(value, length);length += value.length;onProgress(length, expected);
    }
  } finally {
    signal?.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {});
  }
  if (length !== expected) throw new Error('高清素材大小不符');
  return bytes;
}

export async function fetchImageBytes(url: URL|RequestInfo, expected: number, signal: AbortSignal, onProgress?: DownloadProgress) {
  return responseBytes(await fetch(url, {signal, credentials: 'same-origin'}), expected, signal, onProgress);
}

export class HdBundle {
  declare url: string;
  declare readBytes: typeof fetchImageBytes;
  declare bytes: number;
  declare sha256: string;
  declare cacheStorage: CacheStorage | null;
  declare onProgress: DownloadProgress;
  declare timeout: number;
  declare data: any;
  declare pending: null | Promise<any>;
  declare disposed: boolean;
  declare controller: AbortController;

  constructor(descriptor: any, {baseUrl, readBytes = fetchImageBytes, cacheStorage = globalThis.caches,
    onProgress = () => {}, timeout = 120000}: {baseUrl?:string;readBytes?:typeof fetchImageBytes;cacheStorage?:CacheStorage|null;onProgress?:DownloadProgress;timeout?:number} = {}) {
    Object.assign(this, descriptor, {url: new URL(descriptor.file, baseUrl).href, readBytes, cacheStorage, onProgress, timeout});
    this.data = null;this.pending = null;this.disposed = false;
  }
  async verified(bytes: Uint8Array<ArrayBuffer>) {
    if (bytes.byteLength !== this.bytes || await imageDigest(bytes) !== this.sha256) throw new Error('高清素材包校验失败');
    return bytes;
  }
  load() {
    if (this.disposed) return Promise.reject(new Error('高清素材加载已取消'));
    if (this.data) return Promise.resolve(this.data);
    if (this.pending) return this.pending;
    const controller = this.controller = new AbortController(), {signal} = controller;
    const timer = setTimeout(() => controller.abort(), this.timeout);
    this.pending = this.read(signal).then(bytes => {
      signal.throwIfAborted();this.data = bytes;this.onProgress(this.bytes, this.bytes);return bytes;
    }).finally(() => { clearTimeout(timer);this.pending = null; });
    return this.pending;
  }
  async read(signal: AbortSignal) {
    let cache;
    try { cache = await this.cacheStorage?.open(HD_BUNDLE_CACHE); } catch { /* Private mode/quota: networking still works. */ }
    signal.throwIfAborted();
    if (cache) {
      try {
        const response = await cache.match(this.url);
        if (response) return await this.verified(await responseBytes(response, this.bytes, signal));
      } catch {
        signal.throwIfAborted();
        try { await cache.delete(this.url); } catch { /* Ignore unavailable storage. */ }
      }
    }
    signal.throwIfAborted();
    this.onProgress(0, this.bytes);
    const bytes = await this.verified(await this.readBytes(this.url, this.bytes, signal, (loaded: number, total: number) => {
      if (!signal.aborted) this.onProgress(loaded, total);
    }));
    signal.throwIfAborted();
    if (cache) {
      try {
        await cache.put(this.url, new Response(bytes, {headers: {'Content-Type': 'application/octet-stream'}}));
        // Bound persistent storage independently of decoded texture memory.
        const keys = await cache.keys();
        const older = keys.filter((key: any) => key.url !== this.url);
        for (const key of older.slice(0, Math.max(0, keys.length - CACHE_PACKS))) await cache.delete(key);
      } catch { /* Cache is an optimization, never a requirement to play. */ }
    }
    return bytes;
  }
  dispose() { this.disposed = true;this.controller?.abort();this.data = null; }
}
