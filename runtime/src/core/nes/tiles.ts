import {NesLayers} from './layers';
import type Tile from '../../vendor/jsnes/tile';
import {sha256} from '../sha256';
import {NES_WIDTH, NES_HEIGHT} from './rom';

// JSNES 2.1.0 keeps pixels in pattern space (0..3), colours in 0xBBGGRR.
// Hash the same unflipped, transparent RGBA8 bitmap that pack authors see.
type Pixels = ArrayLike<number>;
export function nesTileRgba(pixels: Pixels, palette: Pixels, offset: number) {
  const rgba = new Uint8Array(8 * 8 * 4);
  for (let i = 0; i < 64; i++) {
    if (!pixels[i]) continue;
    const color = palette[offset + pixels[i]];
    rgba[4*i] = color;
    rgba[4*i+1] = color >>> 8;
    rgba[4*i+2] = color >>> 16;
    rgba[4*i+3] = 255;
  }
  return rgba;
}

type Match = {a: number; b: number; c: number; id: number};
type Pattern = {revision: number; matches: (Match | undefined)[]};
export type NesTileVisitor = (key: string, rgba: Uint8Array) => void;

/** Display metadata only. Low six bits select a source pixel, then two
 * mirror bits for its subpixels. ID zero keeps the native frame. */
export class NesTileTrace {
  private readonly ids = new Map<string, number>();
  private readonly cache = new WeakMap<Tile, Pattern>();
  readonly background = new Uint32Array(NES_WIDTH * NES_HEIGHT);
  output?: Uint32Array<ArrayBuffer>;

  layers?: NesLayers;
  constructor(keys: readonly string[], private readonly visit?: NesTileVisitor, private readonly layered = false) {
    keys.forEach((key, index) => this.ids.set(key, index + 1));
  }

  begin() {
    this.layers = this.layered ? new NesLayers() : undefined;
    this.background.fill(0);
    this.output = undefined;
  }

  match(tile: Tile, pal: Pixels, offset: number, sprite: boolean) {
    // CHR-RAM writes can change an existing pattern in place.
    let pattern = this.cache.get(tile);
    if (!pattern || pattern.revision !== tile.revision) {
      pattern = {revision:tile.revision, matches:[]};
      this.cache.set(tile, pattern);
    }
    const slot = (offset >> 2) + (sprite ? 4 : 0);
    const a = pal[offset+1], b = pal[offset+2], c = pal[offset+3];
    let entry = pattern.matches[slot];
    if (!entry || entry.a !== a || entry.b !== b || entry.c !== c) {
      const rgba = nesTileRgba(tile.pix, pal, offset);
      const hash = Array.from(new Uint8Array(sha256(rgba)), n => n.toString(16).padStart(2, '0')).join('');
      const key = (sprite ? 's:' : 'b:') + hash;
      this.visit?.(key, rgba);
      const id = this.ids.get(key) ?? this.ids.get(hash) ?? 0;
      entry = pattern.matches[slot] = {a, b, c, id};
    }
    if (entry.id) this.output ??= new Uint32Array(NES_WIDTH * NES_HEIGHT);
    return entry.id;
  }
}
