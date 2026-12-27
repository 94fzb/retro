import {BG_SIZE, HEADER, ROW_WORDS, LINE_WORDS} from '../core/nes/layers';
import {NES_WIDTH, NES_HEIGHT} from '../core/nes/rom';
import type {DisplayPreferences} from './handset/settings';
import type {RemoteHdImagePack} from './remote-hd-image-pack';

export interface NesDisplay {
  canvas: HTMLCanvasElement;
  imageMode?: DisplayPreferences['imageMode'];
  imagePack?: Pick<RemoteHdImagePack, 'nesAtlases' | 'dispose'>;
  onStatus?: (message: string) => void;
}

interface Cell {
  pixels: Uint32Array;
  bytes: Uint8ClampedArray;
  stride: number;
  origin: number;
  left?: Map<number,Cell>;
}

// Textures never enter the emulator. Native pixels determine the silhouette,
// priority and clipping. Transparent HD samples keep the exact native colour.
function composite(frame: Uint8ClampedArray, map: Uint32Array, cells: Cell[], scale: number, output: ImageData) {
  const native = new Uint32Array(frame.buffer, frame.byteOffset, map.length);
  const out = new Uint32Array(output.data.buffer);
  let matched = false;
  for (let y = 0, pos = 0; y < NES_HEIGHT; y++) {
    for (let x = 0; x < NES_WIDTH; x++, pos++) {
      const code = map[pos], cell = code ? cells[(code >>> 8) - 1] : undefined;
      const start = (y * output.width + x) * scale;
      if (!cell) {
        for (let j = 0, dest = start; j < scale; j++, dest += output.width) {
          for (let i = 0; i < scale; i++) out[dest+i] = native[pos];
        }
        continue;
      }
      const sx = (code & 7) * scale, sy = ((code >> 3) & 7) * scale;
      for (let j = 0; j < scale; j++) {
        const row = cell.origin + (sy + (code & 128 ? scale-1-j : j)) * cell.stride + sx;
        for (let i = 0; i < scale; i++) {
          const src = row + (code & 64 ? scale-1-i : i);
          const dest = start + j * output.width + i;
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
  private layered = false;
  private savedRendering?: string;
  private image?: ImageData;
  private last?: Uint8ClampedArray;
  private hd = false;
  private disposed = false;
  private loadState: 'idle' | 'loading' | 'done' = 'idle';
  private status = '';
  readonly prepared?: Promise<void>;
  private bootMap?: Uint32Array;

  constructor(private display: NesDisplay, private select: (keys:string[], layered?:boolean) => void) {
    this.context = display.canvas.getContext('2d')!;
    this.prepared = this.setImageMode(display.imageMode ?? 'original');
  }

  setImageMode(mode: DisplayPreferences['imageMode']) {
    const hd = mode === 'hd' && !!this.display.imagePack;
    if (this.disposed || hd === this.hd) return;
    this.hd = hd;
    if (!hd) {
      this.select([]);
      this.report('');
      if (this.last) this.frame(this.last);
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
    this.select(this.keys, this.layered);
    this.report('高清素材已加载，等待匹配图块。');
  }

  private async load() {
    this.loadState = 'loading';
    try {
      const sheets = await this.display.imagePack!.nesAtlases();
      if (this.disposed) return;
      for (const {source, keys, factor, layered, left} of sheets) {
        this.layered = layered === true;
        const canvas = document.createElement('canvas');
        canvas.width = source.width;
        canvas.height = source.height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(source, 0, 0);
        const bytes = ctx.getImageData(0, 0, source.width, source.height).data;
        const pixels = new Uint32Array(bytes.buffer);
        const size = factor * 8, columns = source.width / size;
        this.scale = factor;
        const cell = (i:number):Cell => ({pixels, bytes, stride:source.width,
          origin:(Math.floor(i / columns) * source.width + i % columns) * size});
        keys.forEach((key, i) => {
          if (!key) return;
          this.keys.push(key);
          this.cells.push(cell(i));
        });
        if (layered && left) for (const [slot, id, neighbor] of left) {
          if (!this.keys[id-1]?.startsWith('b:') || !this.keys[neighbor-1]?.startsWith('b:'))
            throw new Error('NES 邻接规则需要背景图块');
          const variants = this.cells[id-1].left ??= new Map();
          if (variants.has(neighbor)) throw new Error('重复的 NES 邻接规则');
          variants.set(neighbor, cell(slot));
        }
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

  frame(rgba: Uint8ClampedArray, tiles?: Uint32Array, layers?: Uint32Array) {
    this.last = rgba;
    const {canvas} = this.display;
    if (tiles || !this.hd) this.bootMap = undefined;
    else tiles = this.bootMap;
    const scale = this.hd && tiles ? this.scale : 1;
    const w = NES_WIDTH * scale, h = NES_HEIGHT * scale;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (canvas.style && this.layered) {
      if (scale > 1 && layers) {
        this.savedRendering ??= canvas.style.imageRendering;
        if (canvas.style.imageRendering !== 'auto') canvas.style.imageRendering = 'auto';
      } else this.restoreRendering();
    }
    if (this.image?.width !== w) this.image = this.context.createImageData(w, h);
    if (scale === 1 || !tiles) this.image.data.set(rgba);
    else if (layers && this.layered) {
      if (paintLayers(layers, this.cells, scale, this.image)) this.report('已启用 NES 高清素材。');
    } else if (composite(rgba, tiles, this.cells, scale, this.image)) this.report('已启用 NES 高清素材。');
    this.context.putImageData(this.image, 0, 0);
  }

  private restoreRendering() {
    if (this.savedRendering === undefined) return;
    this.display.canvas.style.imageRendering = this.savedRendering;
    this.savedRendering = undefined;
  }

  dispose() {
    this.restoreRendering();
    if (this.disposed) return;
    this.disposed = true;
    if (this.loadState !== 'done') this.display.imagePack?.dispose();
    this.last = this.image = undefined;
    this.bootMap = undefined;
    this.cells.length = this.keys.length = 0;
  }
}

// Straight RGBA over an opaque destination. A transparent HD texel reveals
// the layer below it, never the low resolution version of the same sprite.
function over(src:number, dst:number) {
  const a = src >>> 24;
  if (a === 255) return src;
  if (!a) return dst;
  const b = 255-a;
  const r = ((src&255)*a + (dst&255)*b + 127)/255;
  const g = (((src>>>8)&255)*a + ((dst>>>8)&255)*b + 127)/255;
  const blue = (((src>>>16)&255)*a + ((dst>>>16)&255)*b + 127)/255;
  return 0xff000000 | (blue<<16) | (g<<8) | r;
}

function texel(code:number, cell:Cell|undefined, i:number, j:number, scale:number) {
  if (!cell) return code;
  const y = ((code >> 3) & 7) * scale + (code & 128 ? scale-1-j : j);
  const x = (code & 7) * scale + (code & 64 ? scale-1-i : i);
  return cell.pixels[cell.origin + y*cell.stride + x];
}

function backgroundCell(data:Uint32Array,cells:Cell[],code:number,x:number,y:number) {
  if (!code || code >= 0xff000000) return;
  const cell = cells[(code>>>8)-1];
  if (!cell?.left) return cell;
  const previous = x - (code&7) - 1;
  if (previous < 0) return cell;
  return cell.left.get(data[y*NES_WIDTH+previous]>>>8) ?? cell;
}

export function paintLayers(data:Uint32Array, cells:Cell[], scale:number, image:ImageData) {
  const out = new Uint32Array(image.data.buffer, image.data.byteOffset, image.data.length/4);
  const base = data[BG_SIZE], clip = data[BG_SIZE+1];
  const left = clip ? 8 : 0, top = clip === 2 ? 8 : 0, right = NES_WIDTH-top;
  const stride = image.width;
  let matched = false;
  if (clip) out.fill(0xff000000);
  for (let y=top; y<NES_HEIGHT-top; y++) {
    for (let x=left; x<right; x++) {
      const code = data[y*NES_WIDTH+x];
      const cell = backgroundCell(data,cells,code,x,y);
      if (cell) matched = true;
      let dest = (y*stride+x)*scale;
      for (let j=0; j<scale; j++, dest+=stride) {
        for (let i=0; i<scale; i++) {
          out[dest+i] = cell ? over(texel(code,cell,i,j,scale),base) : code || base;
        }
      }
    }
    // Paint low priorities first. A higher priority behind-BG sprite
    // suppresses lower OAM entries even where the background wins.
    const start = HEADER+y*LINE_WORDS;
    for (let row=start+7*ROW_WORDS; row>=start; row-=ROW_WORDS) {
      const flags = data[row];
      if (!flags) continue;
      const origin = flags & 255;
      for (let x=Math.max(origin,left); x<Math.min(right,origin+8); x++) {
        const code = data[row+1+x-origin];
        if (!code) continue;
        const cell = code < 0xff000000 ? cells[(code>>>8)-1] : undefined;
        if (cell) matched = true;
        const bg = flags & 256 ? data[y*NES_WIDTH+x] : 0;
        const back = backgroundCell(data,cells,bg,x,y);
        let dest = (y*stride+x)*scale;
        for (let j=0; j<scale; j++, dest+=stride) {
          for (let i=0; i<scale; i++) {
            const src = texel(code,cell,i,j,scale);
            if (!(src>>>24)) continue;
            const color = bg ? over(texel(bg,back,i,j,scale),src | 0xff000000) : src;
            out[dest+i] = over((src&0xff000000)|(color&0xffffff),out[dest+i]);
          }
        }
      }
    }
  }
  return matched;
}
