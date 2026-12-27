import {HdImagePack, imageSourceKey} from './hd-image-pack.js';
import {imageDigest} from './hd-bundle.js';
import {HD_MAX_FILE_BYTES, hdPackFile, readHdContainer} from './hd-pack-format.js';

export const HD_GAME_CACHE = 'retro-hd-games-v1';
export const HD_CACHE_TTL = 60 * 60 * 1000;
const ignoreProgress = () => {};

export type HdPackState =
  | {status: 'idle' | 'loading' | 'missing' | 'error'}
  | {status: 'ready'; sha256: string; bytes: number; factor: number; version?: string;
      updatedAt?: string; cached: boolean};

function metadata(manifest: any, modified: string | null) {
  // The outer version belongs to the container format, not the artwork.
  const release = manifest.artwork;
  const version = typeof release?.version === 'string' && /^v?\d{1,6}(?:\.\d{1,6}){0,3}$/.test(release.version)
    ? release.version.replace(/^v/, '') : undefined;
  const date = release?.updatedAt;
  const validDate = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10) === date;
  const timestamp = Date.parse(modified || '');
  const updatedAt = validDate ? date : Number.isFinite(timestamp)
    ? new Date(timestamp + 8 * 3600000).toISOString().slice(0,10) : undefined;
  return {version, updatedAt};
}

export interface RemoteHdPackOptions {
  fetchImpl?: typeof fetch;
  cacheStorage?: CacheStorage | null;
  now?: () => number;
  downloadTimeout?: number;
  onProgress?: (loaded: number, total: number) => void;
  onError?: (reason: string) => void;
  decodeImage?: ConstructorParameters<typeof HdImagePack>[1]['decodeImage'];
}

async function readBytes(response: Response, signal: AbortSignal, onProgress: NonNullable<RemoteHdPackOptions['onProgress']> = ignoreProgress) {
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
      onProgress(size, Math.max(size, total));
    }
  } finally { signal.removeEventListener('abort', abort);await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size);let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset);offset += chunk.length; }
  return bytes;
}

/** Hosts select the same-origin library or relay. Match the exact game file hash. */
export class RemoteHdImagePack {
  async nesAtlases(): Promise<{keys: (string | null)[]; source: ImageBitmap; factor: number; layered?: boolean; left?: [number,number,number][]}[]> {
    if (!await this.preload() || !this.pack) return [];
    const pack = this.pack;
    const entries = pack.entries.filter(e => e.nesTiles);
    if (!entries.length || !await pack.load(new Set(entries.map(e => e.sourceSha256))) || this.disposed) {
      this.publish({status: 'error'});
      return [];
    }
    return entries.map(e => ({keys:e.nesTiles, source:pack.textures.get(e.key).source, factor:pack.factor,...(pack.nesLayers && {layered:true,left:e.nesLeft})}));
  }
  // Send only explicitly tagged, full texture maps to the M3G worker.
  async m3gTextures(): Promise<import('../core/j2me/m3g-texture').M3gTextures> {
    const pack=this.pack;
    const result:import('../core/j2me/m3g-texture').M3gTextures=new Map();
    if(!pack || !this.m3gHD)return result;
    const entries=pack.entries.filter(e=>e.m3g);
    if(!entries.length || entries.reduce((n,e)=>n+e.width*e.height,0)>2097152)return result;
    if(!await pack.load(new Set(entries.map(e=>e.sourceSha256))))return result;
    for(const e of entries){
      const {width:w,height:h}=e;
      const canvas=document.createElement('canvas');
      canvas.width=w;canvas.height=h;
      const ctx=canvas.getContext('2d');
      const texture=pack.textures.get(e.key);
      if(!ctx || !texture)continue;
      ctx.drawImage(texture.source,0,0);
      const rgba=ctx.getImageData(0,0,w,h).data;
      const pixels=new Uint8Array(w*h*3);
      let i=0;
      for(;i<w*h && rgba[i*4+3]===255;i++){
        pixels[3*i]=rgba[4*i];pixels[3*i+1]=rgba[4*i+1];pixels[3*i+2]=rgba[4*i+2];
      }
      result.set(w/pack.factor+'x'+h/pack.factor+':'+e.sourceSha256,
        i===w*h ? {w,h,pixels,channels:3,palette:new Uint8Array()}
          : {w,h,pixels:new Uint8Array(rgba.buffer,rgba.byteOffset,rgba.byteLength),channels:4,palette:new Uint8Array()});
    }
    return result;
  }
  get m3gHD() { return !this.disposed && this.pack?.m3gHD === true; }
  // The NES renderer releases textures after copying them. Retain only the
  // descriptor of the verified file for the lifetime of the settings panel.
  private state: HdPackState = {status: 'idle'};
  private readonly subscribers = new Set<() => void>();
  private refresh = false;
  getSnapshot = (): HdPackState => this.state;
  subscribe = (listener: () => void) => {
    this.subscribers.add(listener);
    return () => { this.subscribers.delete(listener); };
  };
  private publish(state: HdPackState) {
    if (this.disposed) return;
    this.state = state;
    for (const listener of this.subscribers) listener();
  }
  // A check owns a separate request. Its cache entry is for the next launch.
  // Never change the active renderer, tile IDs or in-flight game state.
  createUpdateCheck() {
    const {fetchImpl, cacheStorage, now, downloadTimeout} = this.options;
    const check = new RemoteHdImagePack(this.gameSha256, this.resolveUrl, undefined,
      {fetchImpl, cacheStorage, now, downloadTimeout});
    check.refresh = true;
    return check;
  }
  private readonly resolveUrl: (epoch: number) => string;
  private readonly now: () => number;
  private currentUrl: string;
  private pack: HdImagePack | null = null;
  private pending: Promise<boolean> | null = null;
  private controller?: AbortController;
  private readonly sources = new Map<string, {width: number; height: number}>();
  private unavailable = false;
  private disposed = false;

  constructor(private readonly gameSha256: string, library: URL | ((epoch: number) => string),
    private readonly notify: (message: string) => void = () => {},
    private readonly options: RemoteHdPackOptions = {}) {
    const file = hdPackFile(gameSha256);
    this.resolveUrl = typeof library === 'function' ? library : epoch => {
      const url = new URL(file, library);
      url.searchParams.set('epoch', String(epoch));
      return url.href;
    };
    this.now = options.now ?? Date.now;
    this.currentUrl = this.resolveUrl(Math.floor(this.now() / HD_CACHE_TTL));
  }
  get url() { return this.currentUrl; }
  async identify(bytes: Uint8Array<ArrayBuffer>, width: number, height: number, encoding = 'png') {
    // Once the index is available, keep only matching identities. Dynamic
    // renderers may encounter a different bitmap on every frame.
    if (this.disposed || this.unavailable) return null;
    if (this.pack) {
      const hash = await this.pack.identify(bytes, width, height, encoding);
      if (!hash || this.disposed) return null;
      this.sources.set(hash, {width,height});
      return hash;
    }
    // Identify without fetching HD; switching modes can reuse native images.
    const hash = imageSourceKey(await imageDigest(bytes), encoding);
    if (this.disposed) return null;
    this.sources.set(hash, {width, height});return hash;
  }
  private async validate(bytes: Uint8Array<ArrayBuffer>, signal: AbortSignal, modified: string | null) {
    const {manifest, payload} = readHdContainer(bytes);
    const pack = new HdImagePack(manifest, {gameSha256: this.gameSha256, baseUrl: this.url,
      decodeImage: this.options.decodeImage ?? (png => createImageBitmap(new Blob([png]))),
      onError: reason => {
        if (this.pack === pack) this.publish({status: 'error'});
        this.notify('重绘包不可用，使用原始像素 · ' + reason);
      },
      cacheStorage: null, readBytes: async () => payload});
    if (!await pack.preload()) { pack.dispose();throw new Error('高清素材包校验失败'); }
    if (signal.aborted) { pack.dispose();signal.throwIfAborted(); }
    const sha256 = await imageDigest(bytes);
    const info = {sha256, factor: pack.factor, bytes: bytes.length, ...metadata(manifest, modified)};
    return {pack, info};
  }
  preload() {
    if (this.disposed || this.unavailable) return Promise.resolve(false);
    if (this.pack) return Promise.resolve(true);
    if (this.pending) return this.pending;
    const controller = this.controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.options.downloadTimeout ?? 120000);
    this.publish({status: 'loading'});
    this.pending = this.prepare(controller.signal).catch(error => {
      this.unavailable = true;
      const reason = error instanceof Error ? error.message : String(error);
      if (!this.disposed) {
        this.publish({status: 'error'});
        this.options.onError?.(reason);
        this.notify('重绘包不可用，使用原始像素 · ' + reason);
      }
      return false;
    }).finally(() => { clearTimeout(timer);this.pending = null; });
    return this.pending;
  }
  async prepare(signal: AbortSignal) {
    // HD can be enabled hours after a game was opened in original mode.
    const url = this.currentUrl = this.resolveUrl(Math.floor(this.now() / HD_CACHE_TTL));
    let cache;
    try {
      const storage = this.options.cacheStorage === undefined ? globalThis.caches : this.options.cacheStorage;
      cache = await storage?.open(HD_GAME_CACHE);
    } catch { /* Optional browser storage. */ }
    signal.throwIfAborted();
    if (cache && !this.refresh) {
      let candidate;
      try {
        const response = await cache.match(url);
        const saved = Number(response?.headers.get('x-retro-saved-at'));
        if (response && saved > 0 && this.now() >= saved && this.now() - saved < HD_CACHE_TTL)
          candidate = await this.validate(await readBytes(response, signal), signal, response.headers.get('last-modified'));
        else if (response) await cache.delete(url);
      } catch {
        signal.throwIfAborted();
        try { await cache.delete(url); } catch { /* Ignore unavailable storage. */ }
      }
      if (candidate) {
        if (signal.aborted) { candidate.pack.dispose();signal.throwIfAborted(); }
        this.pack = candidate.pack;
        this.publish({status: 'ready', ...candidate.info, cached: true});
        this.notify('AI 重绘包已就绪');return true;
      }
    }
    signal.throwIfAborted();this.notify('正在读取 AI 重绘包…');
    const onProgress = this.options.onProgress ?? ignoreProgress;
    onProgress(0, 1);
    // A game URL can be replaced, so expired browser copies must revalidate.
    const fetchImpl = this.options.fetchImpl ?? fetch;
    // Preserve literal slashes in relay URLs and keep the hourly cache key.
    const request = this.refresh ? url + (url.includes('?') ? '&' : '?') + 'check=' + this.now() : url;
    const response = await fetchImpl(request, {signal, credentials: 'omit', cache: this.refresh ? 'no-store' : 'no-cache'});
    if (response.status === 404 || response.status === 410) {
      await response.body?.cancel();this.unavailable = true;
      this.publish({status: 'missing'});
      if (!this.disposed) this.notify('此版本没有重绘包，使用原始像素');
      return false;
    }
    const bytes = await readBytes(response, signal, onProgress);
    const modified = response.headers.get('last-modified');
    const {pack, info} = await this.validate(bytes, signal, modified);
    if (signal.aborted) { pack.dispose();signal.throwIfAborted(); }
    let cached = false;
    try {
      if (cache) {
        await cache.put(url, new Response(bytes, {headers: {'Content-Type': 'application/octet-stream',
          'Content-Length': String(bytes.length), 'x-retro-saved-at': String(this.now()),
          ...(modified && {'Last-Modified': modified})}}));
        cached = true;
        const keys = await cache.keys(), older = keys.filter((key) => key.url !== url);
        for (const key of older.slice(0, Math.max(0, keys.length - 3))) await cache.delete(key);
      }
    } catch { /* Quota/private mode: keep the validated bytes for this session. */ }
    if (signal.aborted) { pack.dispose();signal.throwIfAborted(); }
    this.pack = pack;
    this.publish({status: 'ready', ...info, cached});
    onProgress(bytes.length, bytes.length);this.notify('AI 重绘包已就绪');return true;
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
