// Precomputed display textures. Guest images, coordinates and pixels stay native.
import {HdBundle, fetchImageBytes, imageDigest as digest} from './hd-bundle.js';
import {HD_MAX_FILE_BYTES} from './hd-pack-format.js';
import {fillMatches, validateFillRules} from './hd-fill.js';
const keyOf = (hash: string, region: any) => [hash, ...region].join(':');
export const imageSourceKey = (hash: string, encoding = 'png') => encoding === 'png' ? hash : encoding + ':' + hash;

export type HdTexturePack = Pick<HdImagePack, 'identify' | 'preload' | 'load' | 'get' | 'dispose'>;

// A normal 8x8 RGBA entry can be used by either NES layer. Larger sheets
// opt in with one layer-qualified RGBA digest per cell, in row-major order.
function nesCells(item: any, seen: Set<string>): (string | null)[] | undefined {
  const {sourceEncoding, sourceWidth, sourceHeight, sourceSha256, nesTiles64} = item;
  let {nesTiles} = item;
  // An optional dense atlas encodes each layer byte ('b' or 's') and its
  // complete 32-byte digest as 44 Base64 characters. No padding or aliases.
  // Expand once at load time and reuse the normal grid and identity checks.
  if (nesTiles64 !== undefined) {
    if (nesTiles !== undefined || typeof nesTiles64 !== 'string' ||
        nesTiles64.length !== sourceWidth * sourceHeight / 64 * 44 ||
        !/^[A-Za-z0-9+/]+$/.test(nesTiles64)) throw new Error('NES 紧凑图集索引无效');
    const raw = atob(nesTiles64);
    const hex = Array.from({length:256},(_,i)=>i.toString(16).padStart(2,'0'));
    nesTiles = [];
    for (let pos=0; pos<raw.length; pos+=33) {
      let key = raw[pos] + ':';
      for (let i=1; i<=32; i++) key += hex[raw.charCodeAt(pos+i)];
      nesTiles.push(key);
    }
  }
  if (nesTiles === undefined) {
    if (sourceEncoding === 'rgba8' && sourceWidth === 8 && sourceHeight === 8 &&
        item.region[2] === 8 && item.region[3] === 8) return [sourceSha256];
    return;
  }
  if (sourceEncoding !== 'rgba8' || item.atlas !== true || sourceWidth % 8 || sourceHeight % 8 ||
      !Array.isArray(nesTiles) || nesTiles.length !== sourceWidth * sourceHeight / 64) {
    throw new Error('NES 高清图集尺寸不符');
  }
  for (const key of nesTiles) {
    if (key === null) continue;
    if (typeof key !== 'string' || !/^[bs]:[a-f0-9]{64}$/.test(key) || seen.has(key)) {
      throw new Error('NES 图块标识无效或重复');
    }
    seen.add(key);
  }
  // Variants occupy otherwise unused cells. The base and its left neighbour
  // are 1-based non-null IDs in pack order, independent of atlas boundaries.
  if (item.nesLeft !== undefined) {
    const used = new Set();
    if (!Array.isArray(item.nesLeft) || item.nesLeft.length > nesTiles.length) throw new Error('NES 邻接索引无效');
    for (const rule of item.nesLeft) {
      if (!Array.isArray(rule) || rule.length !== 3 || !rule.every(Number.isInteger) ||
          nesTiles[rule[0]] !== null || used.has(rule[0]) ||
          rule[1] < 1 || rule[2] < 1 || rule[1] > seen.size || rule[2] > seen.size)
        throw new Error('NES 邻接图块无效');
      used.add(rule[0]);
    }
  }
  return nesTiles;
}

// Immutable Java RGB images and MRP sprite snapshots have the same identity.
// Hash just the view, including its alpha channel, without serializing a PNG.
export function identifyRgba(pack: HdTexturePack, pixels: Uint8Array<ArrayBuffer> | Uint8ClampedArray<ArrayBuffer>, width: number, height: number) {
  if (pixels.byteLength !== width * height * 4) throw new Error('高清素材原图尺寸不符');
  return pack.identify(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength), width, height, 'rgba8');
}

export class HdImagePack {
  readonly nesLayers: boolean;
  readonly m3gHD: boolean;
  declare decodeImage: any;
  declare readBytes: typeof fetchImageBytes;
  declare onError: (message:string) => void;
  declare timeout: number;
  declare factor: any;
  declare entries: any[];
  declare sources: Map<any, any>;
  declare textures: Map<any, any>;
  declare atlases: Map<any, any>;
  declare bytes: number;
  declare loadedBytes: number;
  declare hits: number;
  declare disposed: boolean;
  declare failed: boolean;
  declare fillReplacements: any[];
  declare fillOffsets: Map<any, any>;
  declare bundle: HdBundle;
  declare pending: any;
  declare controller: AbortController;

  constructor(manifest: any, {gameSha256, baseUrl, decodeImage, readBytes = fetchImageBytes,
    onError = () => {}, maxBytes = 64 * 1024 * 1024, timeout = 10000,
    cacheStorage = globalThis.caches, onProgress = (loaded: number, total: number) => {}, downloadTimeout = 120000}: {gameSha256:string;baseUrl:string;decodeImage:(bytes: Uint8Array<ArrayBuffer>)=>Promise<ImageBitmap>;readBytes?:typeof fetchImageBytes;onError?:(message:string)=>void;maxBytes?:number;timeout?:number;cacheStorage?:CacheStorage|null;onProgress?:import("./hd-bundle").DownloadProgress;downloadTimeout?:number}) {
    if (manifest?.version !== 1 || manifest.gameSha256 !== gameSha256 ||
        !/^[a-f0-9]{64}$/.test(gameSha256) || ![2, 3, 4].includes(manifest.factor) ||
        !Array.isArray(manifest.entries) || manifest.entries.length > 512) throw new Error('高清素材包版本不匹配');
    this.nesLayers = manifest.nesLayers === true;
    this.m3gHD = manifest.m3gHD === true;
    this.factor = manifest.factor;this.entries = [];this.sources = new Map();this.textures = new Map();this.atlases = new Map();
    this.bytes = 0;this.loadedBytes = 0;this.hits = 0;this.disposed = false;this.failed = false;
    Object.assign(this, {decodeImage, readBytes, onError, timeout});
    let compressed = 0;
    const keys = new Set();
    const tileKeys = new Set<string>();
    for (const item of manifest.entries) {
      const {sourceSha256, sourceWidth, sourceHeight, region, sha256, file, bytes} = item;
      const encoding = item.sourceEncoding ?? 'png';
      if (!/^[a-f0-9]{64}$/.test(sourceSha256) || !/^[a-f0-9]{64}$/.test(sha256) || file !== sha256 + '.png' ||
          !['png', 'rgba8'].includes(encoding) ||
          ![sourceWidth, sourceHeight].every(n => Number.isInteger(n) && n > 0 && n <= 2048) ||
          !Array.isArray(region) || region.length !== 4 || !region.every(Number.isInteger) ||
          region[0] < 0 || region[1] < 0 || region[2] < 1 || region[3] < 1 ||
          region[0] + region[2] > sourceWidth || region[1] + region[3] > sourceHeight ||
          !Number.isInteger(bytes) || bytes < 24 || bytes > 2 * 1024 * 1024) throw new Error('高清素材包图片信息无效');
      const width = region[2] * this.factor, height = region[3] * this.factor;
      if (item.atlas && (region[0] !== 0 || region[1] !== 0 || region[2] !== sourceWidth || region[3] !== sourceHeight)) throw new Error('高清图集必须覆盖完整原图');
      const sourceKey = imageSourceKey(sourceSha256, encoding), key = keyOf(sourceKey, region);
      if (keys.has(key) || width > 4096 || height > 4096) throw new Error('高清素材包裁剪信息无效');
      const previous = this.sources.get(sourceKey);
      if (previous && (previous.width !== sourceWidth || previous.height !== sourceHeight)) throw new Error('高清素材包原图尺寸冲突');
      keys.add(key);this.sources.set(sourceKey, {width: sourceWidth, height: sourceHeight});
      this.bytes += width * height * 4;compressed += bytes;
      if (this.bytes > maxBytes || compressed > HD_MAX_FILE_BYTES) throw new Error('高清素材包超过内存或下载上限');
      this.entries.push({nesTiles:nesCells(item,tileKeys),nesLeft:item.nesLeft,m3g:item.m3g===true && item.atlas===true && encoding==="rgba8",key, sourceSha256: sourceKey, atlas: item.atlas === true, width, height, bytes, sha256, offset: compressed - bytes, url: new URL(file, baseUrl).href});
      if (item.atlas) this.atlases.set(sourceKey,key);
    }
    this.fillReplacements=validateFillRules(manifest.fillReplacements,manifest.entries);
    this.fillOffsets=new Map();
    if (manifest.bundle !== undefined) {
      const {format, file, sha256, bytes} = manifest.bundle || {};
      if (format !== 'png-concat-v1' || !/^[a-f0-9]{64}$/.test(sha256) || file !== sha256 + '.bin' ||
          !Number.isInteger(bytes) || bytes < 24 || bytes !== compressed) throw new Error('高清素材包索引无效');
      this.bundle = new HdBundle(manifest.bundle, {baseUrl, readBytes, cacheStorage, onProgress, timeout: downloadTimeout});
    }
  }
  async preload() {
    if (this.disposed || this.failed) return false;
    try { await this.bundle?.load();return !this.disposed && !this.failed; }
    catch (error) { this.fail(error);return false; }
  }
  fail(error: any) {
    if (this.failed || this.disposed) return;
    this.failed = true;this.bundle?.dispose();this.clear();
    this.onError(error.message || String(error));
  }
  async identify(bytes: Uint8Array<ArrayBuffer>, width: number, height: number, encoding = 'png') {
    if (this.disposed || ![...this.sources.values()].some(s => s.width === width && s.height === height)) return null;
    const key = imageSourceKey(await digest(bytes), encoding), source = this.sources.get(key);
    return !this.disposed && source?.width === width && source?.height === height ? key : null;
  }
  load(sourceHashes: any) {
    if (this.disposed || this.failed) return Promise.resolve(false);
    const selected = sourceHashes ? this.entries.filter((e) => sourceHashes.has(e.sourceSha256)) : this.entries;
    if (selected.every((e) => this.textures.has(e.key))) return Promise.resolve(true);
    // Serialize decode batches; bundled packs download once and decode on demand.
    return this.pending = (this.pending || Promise.resolve()).then(() => this.loadAll(selected));
  }
  async loadAll(selected: any) {
    if (this.disposed || this.failed) return false;
    const entries = selected.filter((e: any) => !this.textures.has(e.key));
    if (!entries.length) return true;
    if (!await this.preload()) return false;
    const controller = this.controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeout);
    let index = 0, failure;
    const loadNext = async () => {
      while (index < entries.length && !controller.signal.aborted) {
        const entry = entries[index++];
        const bytes = this.bundle ? this.bundle.data.subarray(entry.offset, entry.offset + entry.bytes) :
          await this.readBytes(entry.url, entry.bytes, controller.signal);
        if (bytes.byteLength !== entry.bytes || await digest(bytes) !== entry.sha256) throw new Error('高清图片校验失败');
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        if (view.getUint32(0) !== 0x89504e47 || view.getUint32(4) !== 0x0d0a1a0a ||
            view.getUint32(16) !== entry.width || view.getUint32(20) !== entry.height) throw new Error('高清 PNG 尺寸不符');
        if (controller.signal.aborted) return;
        const source = await this.decodeImage(bytes);
        if (this.disposed || controller.signal.aborted || source.width !== entry.width || source.height !== entry.height) {
          source.close?.();
          if (!controller.signal.aborted) throw new Error('高清图片解码尺寸不符');
          return;
        }
        this.textures.set(entry.key, {source, factor: this.factor, atlas: entry.atlas});
        this.loadedBytes += entry.width * entry.height * 4;
      }
    };
    try {
      // Wait for every in-flight decoder before releasing textures on failure.
      await Promise.all(Array.from({length: Math.min(4, entries.length)}, () => loadNext().catch(error => {
        failure ??= error;controller.abort();
      })));
      if (failure || controller.signal.aborted || this.disposed) throw failure || new Error('高清素材加载已取消或超时');
      return true;
    } catch (error) {
      this.fail(error);
      return false;
    } finally { clearTimeout(timer); }
  }
  get(hash: string, region: any) {
    if (this.disposed || this.failed || !hash) return null;
    const original = this.sources.get(hash);
    if (!original || !Array.isArray(region) || region.length !== 4 || !region.every(Number.isInteger) ||
        region[0] < 0 || region[1] < 0 || region[2] < 1 || region[3] < 1 ||
        region[0] + region[2] > original.width || region[1] + region[3] > original.height) return null;
    const texture = this.textures.get(keyOf(hash, region)) || this.textures.get(this.atlases.get(hash));
    if (texture) this.hits++;
    return texture || null;
  }
  fillSourceHashes(commands: any) {
    return new Set(this.fillReplacements.filter((rule)=>commands.some((command: any)=>fillMatches(rule,command)))
      .map((rule)=>imageSourceKey(rule.sourceSha256,rule.sourceEncoding)));
  }
  beginFrame(commands: any) {
    for(const rule of this.fillReplacements){
      if(!rule.scroll||!commands.some((command: any)=>fillMatches(rule,command)))continue;
      const period=rule.region[3]*(rule.scroll.mirror?2:1),previous=this.fillOffsets.get(rule);
      this.fillOffsets.set(rule,previous===undefined?0:((previous+rule.scroll.yPerFrame)%period+period)%period);
    }
  }
  getFill(command: any) {
    const rule=this.fillReplacements.find((rule)=>fillMatches(rule,command));
    const texture=rule ? this.get(imageSourceKey(rule.sourceSha256,rule.sourceEncoding),rule.region) : null;
    return texture&&rule.scroll?{...texture,offsetY:this.fillOffsets.get(rule)||0,mirror:rule.scroll.mirror}:texture;
  }
  clear() { for (const {source} of this.textures.values()) source.close?.();this.textures.clear();this.fillOffsets.clear();this.loadedBytes = 0; }
  dispose() { this.disposed = true;this.controller?.abort();this.bundle?.dispose();this.clear(); }
}
