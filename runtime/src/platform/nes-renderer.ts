import {NES_WIDTH, NES_HEIGHT} from '../core/nes/rom';
import type {DisplayPreferences} from './handset/settings';
import type {RemoteHdImagePack} from './remote-hd-image-pack';

export interface NesDisplay {
  canvas: HTMLCanvasElement;
  imageMode?: DisplayPreferences['imageMode'];
  imagePack?: Pick<RemoteHdImagePack, 'nesAtlases' | 'dispose'>;
  onStatus?: (message: string) => void;
  onPaint?: () => void;
}

interface Cell {
  pixels: Uint32Array;
  bytes: Uint8ClampedArray;
  stride: number;
  origin: number;
  coverage: Uint8Array;
}

const TRANSPARENT=1, OPAQUE=2, MIXED=TRANSPARENT|OPAQUE;

// A native pixel may map to an entirely opaque, transparent or mixed
// square. Inspect alpha once at load time, including fractional edges.
function coverage(bytes:Uint8ClampedArray,origin:number,stride:number,scale:number) {
  const result=new Uint8Array(64);
  for(let pos=0;pos<64;pos++){
    const base=origin+((pos>>3)*stride+(pos&7))*scale;
    let flags=0;
    for(let y=0;y<scale;y++)for(let x=0;x<scale;x++){
      const alpha=bytes[4*(base+y*stride+x)+3];
      flags |= alpha===0 ? TRANSPARENT : alpha===255 ? OPAQUE : MIXED;
    }
    result[pos]=flags;
  }
  return result;
}

// Textures never enter the emulator. Native pixels determine the silhouette,
// priority and clipping. Transparent HD samples keep the exact native colour.
function composite(frame: Uint8ClampedArray, map: Uint32Array, cells: Cell[], scale: number, output: ImageData,
                   previous?:Uint8ClampedArray, previousMap?:Uint32Array) {
  const native = new Uint32Array(frame.buffer, frame.byteOffset, map.length);
  const prior = previous && previous!==frame && previousMap!==map && new Uint32Array(previous.buffer,previous.byteOffset,map.length);
  const out = new Uint32Array(output.data.buffer), width=output.width;
  let matched = false;
  for (let y = 0, pos = 0; y < NES_HEIGHT; y++) {
    for (let x = 0; x < NES_WIDTH; x++, pos++) {
      const code = map[pos];
      if (prior && previousMap && previousMap[pos]===code && prior[pos]===native[pos]) continue;
      const cell = code ? cells[(code >>> 8) - 1] : undefined;
      const start = (y * width + x) * scale;
      const flags = cell?.coverage[code & 63];
      if (!cell || flags===TRANSPARENT) {
        if(scale===4){
          const color=native[pos];
          for(let j=0,d=start;j<4;j++,d+=width)out[d]=out[d+1]=out[d+2]=out[d+3]=color;
          continue;
        }
        for (let j = 0, dest = start; j < scale; j++, dest += width) {
          for (let i = 0; i < scale; i++) out[dest+i] = native[pos];
        }
        continue;
      }
      const sx = (code & 7) * scale, sy = ((code >> 3) & 7) * scale;
      if(scale===4 && flags===OPAQUE){
        matched=true;
        const pixels=cell.pixels, dx=code & 64 ? -1 : 1, dy=code & 128 ? -cell.stride : cell.stride;
        let src=cell.origin+(sy+(dy<0?3:0))*cell.stride+sx+(dx<0?3:0);
        for(let j=0,d=start;j<4;j++,src+=dy,d+=width){
          out[d]=pixels[src];out[d+1]=pixels[src+dx];
          out[d+2]=pixels[src+2*dx];out[d+3]=pixels[src+3*dx];
        }
        continue;
      }
      for (let j = 0; j < scale; j++) {
        const row = cell.origin + (sy + (code & 128 ? scale-1-j : j)) * cell.stride + sx;
        for (let i = 0; i < scale; i++) {
          const src = row + (code & 64 ? scale-1-i : i);
          const dest = start + j * width + i;
          const alpha = cell.bytes[4*src+3];
          if (alpha) matched = true;
          if (alpha === 255) out[dest] = cell.pixels[src];
          else if (!alpha) out[dest] = native[pos];
          else {
            for (let c = 0; c < 3; c++) {
              output.data[4*dest+c] = (cell.bytes[4*src+c]*alpha + frame[4*pos+c]*(255-alpha))/255;
            }
            output.data[4*dest+3] = 255;
          }
        }
      }
    }
  }
  return matched;
}

/** One renderer owns one ROM and its pack. No network or image decoding on
 * the frame path, and no PPU tracing until validated artwork is ready. */
export class NesRenderer {
  private readonly context: CanvasRenderingContext2D;
  private readonly keys: string[] = [];
  private readonly cells: Cell[] = [];
  private scale = 1;
  private image?: ImageData;
  private last?: Uint8ClampedArray;
  private lastMap?: Uint32Array;
  private pending?: {rgba:Uint8ClampedArray; tiles:Uint32Array; handle:number};
  private hd = false;
  private disposed = false;
  private loadState: 'idle' | 'loading' | 'done' = 'idle';
  private status = '';
  readonly prepared?: Promise<void>;
  private bootMap?: Uint32Array;

  constructor(private display: NesDisplay, private select: (keys:string[]) => void) {
    // Each update replaces the entire opaque screen. Allow browsers with
    // low-latency canvas support to present it without an extra queued frame.
    this.context = display.canvas.getContext('2d',{alpha:false,desynchronized:true})!;
    this.prepared = this.setImageMode(display.imageMode ?? 'original');
  }

  setImageMode(mode: DisplayPreferences['imageMode']) {
    const hd = mode === 'hd' && !!this.display.imagePack;
    if (this.disposed || hd === this.hd) return;
    this.hd = hd;
    if (!hd) {
      this.select([]);
      this.report('');
      const latest=this.pending?.rgba ?? this.last;
      if (latest) this.frame(latest);
    } else if (this.keys.length) {
      this.enable();
    } else if (this.loadState === 'done') {
      this.report('没有可用的 NES 高清素材，使用原始像素。');
    } else {
      this.report('正在读取 NES 高清素材…');
      if (this.loadState === 'idle') return this.load();
    }
  }

  private report(text: string) {
    if (this.status === text) return;
    this.status = text;
    this.display.onStatus?.(text);
  }

  private enable() {
    this.select(this.keys);
    this.report('高清素材已加载，等待匹配图块。');
  }

  private async load() {
    this.loadState = 'loading';
    try {
      const sheets = await this.display.imagePack!.nesAtlases();
      if (this.disposed) return;
      for (const {source, keys, factor} of sheets) {
        const canvas = document.createElement('canvas');
        canvas.width = source.width;
        canvas.height = source.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(source, 0, 0);
        const bytes = ctx.getImageData(0, 0, source.width, source.height).data;
        const pixels = new Uint32Array(bytes.buffer);
        const size = factor * 8, columns = source.width / size;
        this.scale = factor;
        keys.forEach((key, i) => {
          if (!key) return;
          this.keys.push(key);
          const origin=(Math.floor(i / columns) * source.width + i % columns) * size;
          this.cells.push({pixels,bytes,stride:source.width,origin,coverage:coverage(bytes,origin,source.width,factor)});
        });
      }
    } catch {
      this.keys.length = this.cells.length = 0;
    } finally {
      // Cells now own the RGBA data. Release the PNG payload and ImageBitmaps.
      if (!this.disposed) this.display.imagePack?.dispose();
      this.loadState = 'done';
    }
    if (!this.hd || this.disposed) return;
    if (this.keys.length) {
      // Size blank boot frames for HD until the first traced frame arrives.
      if (!this.last) this.bootMap = new Uint32Array(NES_WIDTH * NES_HEIGHT);
      this.enable();
    }
    else this.report('没有可用的 NES 高清素材，使用原始像素。');
  }

  flush() {
    if (this.pending) this.frame(this.pending.rgba,this.pending.tiles);
  }

  private cancelPending() {
    if (!this.pending) return;
    cancelAnimationFrame(this.pending.handle);
    this.pending=undefined;
  }

  frame(rgba: Uint8ClampedArray, tiles?: Uint32Array, producedAt?:number) {
    // If input or rendering stalled the main thread, collapse the backlog
    // to one picture. Live frames bypass this queue, as do save restores.
    if (this.hd && tiles && producedAt!==undefined && typeof requestAnimationFrame==='function' &&
        performance.timeOrigin+performance.now()-producedAt>1000/60) {
      const handle=this.pending?.handle ?? requestAnimationFrame(()=>this.flush());
      this.pending={rgba,tiles,handle};
      return;
    }
    this.cancelPending();
    const {canvas} = this.display;
    if (tiles || !this.hd) this.bootMap = undefined;
    else tiles = this.bootMap;
    const scale = this.hd && tiles ? this.scale : 1;
    const w = NES_WIDTH * scale, h = NES_HEIGHT * scale;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (this.image?.width !== w) this.image = this.context.createImageData(w, h);
    if (scale === 1 || !tiles) this.image.data.set(rgba);
    else if (composite(rgba, tiles, this.cells, scale, this.image, this.last, this.lastMap)) this.report('已启用 NES 高清素材。');
    this.last = rgba;
    this.lastMap = scale===1 ? undefined : tiles;
    this.context.putImageData(this.image, 0, 0);
    this.display.onPaint?.();
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.cancelPending();
    if (this.loadState !== 'done') this.display.imagePack?.dispose();
    this.last = this.lastMap = this.image = undefined;
    this.bootMap = undefined;
    this.cells.length = this.keys.length = 0;
  }
}
