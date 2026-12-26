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
  private image?: ImageData;
  private last?: Uint8ClampedArray;
  private hd = false;
  private disposed = false;
  private loadState: 'idle' | 'loading' | 'done' = 'idle';
  private status = '';

  constructor(private display: NesDisplay, private select: (keys:string[]) => void) {
    this.context = display.canvas.getContext('2d')!;
    this.setImageMode(display.imageMode ?? 'original');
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
      if (this.loadState === 'idle') void this.load();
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
          this.cells.push({pixels, bytes, stride:source.width,
            origin:(Math.floor(i / columns) * source.width + i % columns) * size});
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
    if (this.keys.length) this.enable();
    else this.report('没有可用的 NES 高清素材，使用原始像素。');
  }

  frame(rgba: Uint8ClampedArray, tiles?: Uint32Array) {
    this.last = rgba;
    const {canvas} = this.display;
    const scale = this.hd && tiles ? this.scale : 1;
    const w = NES_WIDTH * scale, h = NES_HEIGHT * scale;
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    if (this.image?.width !== w) this.image = this.context.createImageData(w, h);
    if (scale === 1 || !tiles) this.image.data.set(rgba);
    else if (composite(rgba, tiles, this.cells, scale, this.image)) this.report('已启用 NES 高清素材。');
    this.context.putImageData(this.image, 0, 0);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.loadState !== 'done') this.display.imagePack?.dispose();
    this.last = this.image = undefined;
    this.cells.length = this.keys.length = 0;
  }
}
