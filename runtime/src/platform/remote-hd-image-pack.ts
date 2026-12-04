import {HdImagePack, imageSourceKey} from './hd-image-pack.js';
import {imageDigest} from './hd-bundle.js';
import {HD_MAX_FILE_BYTES, hdPackFile, readHdContainer} from './hd-pack-format.js';

export const HD_GAME_CACHE = 'retro-hd-games-v1';
export const HD_CACHE_TTL = 60 * 60 * 1000;
async function readBytes(response: Response, signal: AbortSignal) {
  if (!response.ok || !response.body) throw new Error('高清素材下载失败（' + response.status + '）');
  const total = Number(response.headers.get('content-length')) || HD_MAX_FILE_BYTES;
  if (total > HD_MAX_FILE_BYTES) { await response.body.cancel();throw new Error('高清素材超过 ' + HD_MAX_FILE_BYTES / 1024 / 1024 + ' MiB'); }
  const reader = response.body.getReader(), chunks = [];let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, {once: true});
  try {
    for (;;) {
      signal.throwIfAborted();const {done, value} = await reader.read();signal.throwIfAborted();
      if (done) break;
      size += value.length;
      if (size > HD_MAX_FILE_BYTES) throw new Error('高清素材超过 ' + HD_MAX_FILE_BYTES / 1024 / 1024 + ' MiB');
      chunks.push(value);
    }
  } finally { signal.removeEventListener('abort', abort);await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size);let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset);offset += chunk.length; }
  return bytes;
}

/** Hosts select the same-origin library or relay. Each game is matched by its exact JAR hash. */
export class RemoteHdImagePack {
  private readonly gameSha256: string;
  private readonly fileUrl: URL;
  private readonly notify: (message: string) => void;
  private pack: HdImagePack | null = null;
  private pending: Promise<boolean> | null = null;
  private controller?: AbortController;
  private readonly sources = new Map<string, {width: number; height: number}>();
  private unavailable = false;
  private disposed = false;

  constructor(gameSha256: string, library: URL, notify: (message: string) => void = () => {}) {
    this.gameSha256 = gameSha256;
    this.fileUrl = new URL(hdPackFile(gameSha256), library);
    this.notify = notify;
  }
  async identify(bytes: Uint8Array<ArrayBuffer>, width: number, height: number, encoding = 'png') {
    // Identify without fetching HD; switching modes can reuse native images.
    const hash = imageSourceKey(await imageDigest(bytes), encoding);
    if (this.disposed) return null;
    this.sources.set(hash, {width, height});return hash;
  }
  async validate(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal) {
    const {manifest, payload} = readHdContainer(bytes);
    const pack = new HdImagePack(manifest, {gameSha256: this.gameSha256, baseUrl: this.fileUrl.href,
      decodeImage: png => createImageBitmap(new Blob([png])),
      onError: reason => this.notify('重绘包不可用，已使用 xBR · ' + reason),
      cacheStorage: null, readBytes: async () => payload});
    if (!await pack.preload()) { pack.dispose();throw new Error('高清素材包校验失败'); }
    if (signal.aborted) { pack.dispose();signal.throwIfAborted(); }
    return pack;
  }
  preload() {
    if (this.disposed || this.unavailable) return Promise.resolve(false);
    if (this.pack) return Promise.resolve(true);
    if (this.pending) return this.pending;
    const controller = this.controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 120000);
    this.pending = this.prepare(controller.signal).catch(error => {
      this.unavailable = true;
      if (!this.disposed) this.notify('重绘包不可用，已使用 xBR · ' + (error.message || String(error)));
      return false;
    }).finally(() => { clearTimeout(timer);this.pending = null; });
    return this.pending;
  }
  async prepare(signal: AbortSignal) {
    // HD can be enabled hours after a game was opened in original mode.
    const url = new URL(this.fileUrl);
    url.searchParams.set('epoch', String(Math.floor(Date.now() / HD_CACHE_TTL)));
    let cache;
    try { cache = await globalThis.caches?.open(HD_GAME_CACHE); } catch { /* Optional browser storage. */ }
    signal.throwIfAborted();
    if (cache) {
      let candidate;
      try {
        const response = await cache.match(url.href);
        const saved = Number(response?.headers.get('x-retro-saved-at'));
        if (response && saved > 0 && Date.now() >= saved && Date.now() - saved < HD_CACHE_TTL)
          candidate = await this.validate(await readBytes(response, signal), signal);
        else if (response) await cache.delete(url.href);
      } catch {
        signal.throwIfAborted();
        try { await cache.delete(url.href); } catch { /* Ignore unavailable storage. */ }
      }
      if (candidate) {
        if (signal.aborted) { candidate.dispose();signal.throwIfAborted(); }
        this.pack = candidate;this.notify('AI 重绘包已就绪');return true;
      }
    }
    signal.throwIfAborted();this.notify('正在读取 AI 重绘包…');
    // A game URL can be replaced, so expired browser copies must revalidate.
    const response = await fetch(url.href, {signal, credentials: 'omit', cache: 'no-cache'});
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();this.unavailable = true;
      if (!this.disposed) this.notify('此版本没有重绘包，已使用 xBR');
      return false;
    }
    const bytes = await readBytes(response, signal);
    const pack = await this.validate(bytes, signal);
    try {
      if (cache) {
        await cache.put(url.href, new Response(bytes, {headers: {'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.length), 'x-retro-saved-at': String(Date.now())}}));
        const keys = await cache.keys(), older = keys.filter((key) => key.url !== url.href);
        for (const key of older.slice(0, Math.max(0, keys.length - 3))) await cache.delete(key);
      }
    } catch { /* Quota/private mode: keep the validated bytes for this session. */ }
    if (signal.aborted) { pack.dispose();signal.throwIfAborted(); }
    this.pack = pack;this.notify('AI 重绘包已就绪');return true;
  }
  async load(hashes: Set<string>) {
    if (hashes && !hashes.size) return true;
    if (!await this.preload()) return false;
    return this.pack?.load(hashes) ?? false;
  }
  get(hash: string, region: any) {
    if (this.disposed || !this.pack) return null;
    const seen = this.sources.get(hash), expected = this.pack.sources.get(hash);
    if (!seen || seen.width !== expected?.width || seen.height !== expected?.height) return null;
    return this.pack.get(hash, region);
  }
  fillSourceHashes(commands: any[]) { return this.pack?.fillSourceHashes(commands) || new Set(); }
  beginFrame(commands: any[]) { if(!this.disposed)this.pack?.beginFrame(commands); }
  getFill(command: any) { return this.disposed ? null : this.pack?.getFill(command); }
  dispose() { this.disposed = true;this.controller?.abort();this.pack?.dispose();this.pack = null;this.sources.clear(); }
}
