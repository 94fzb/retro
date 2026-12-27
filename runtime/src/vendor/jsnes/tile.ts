// Based on JSNES 2.1.0 tile.js (Apache-2.0). Retro decodes mutable CHR
// patterns and draws just the evaluated row, including HD source coordinates.
import type {NesTileTrace} from '../../core/nes/tiles';

export default class Tile {
  readonly pix = new Uint8Array(64);
  // Retained for 2.1.0 saves. Original tiles always used the transparent path.
  readonly opaque = new Uint8Array(8);
  revision = 0;

  setScanline(row: number, lo: number, hi: number) {
    for (let x = 0; x < 8; x++) {
      this.pix[row * 8 + x] = ((lo >> (7-x)) & 1) | (((hi >> (7-x)) & 1) << 1);
    }
    this.revision++;
  }

  drawSpriteRow(buffer: Uint32Array, priority: Uint32Array, scan: number, x: number,
                row: number, palette: ArrayLike<number>, offset: number, flags: number,
                slot: number, trace?: NesTileTrace) {
    const id = trace?.match(this, palette, offset, true);
    const map = trace?.output;
    const layers = trace?.layers;
    const first = layers?.sprite(scan, slot, x, flags);
    const base = (flags & 128 ? 7-row : row) * 8;
    for (let j = 0; j < 8 && x+j < 256; j++) {
      const src = base + (flags & 64 ? 7-j : j);
      const dest = scan * 256 + x+j;
      const color = this.pix[src], previous = priority[dest];
      if (layers && first) layers.data[first+j] = id ? (id << 8) | (flags & 192) | src
          : color ? palette[offset+color] | 0xff000000 : 0;
      if (!color || slot > (previous & 255)) continue;
      buffer[dest] = palette[offset + color];
      priority[dest] = (previous & 0xf00) | slot;
      // Unmatched sprites also hide any HD background below them.
      if (map) map[dest] = id ? (id << 8) | (flags & 192) | src : 0;
    }
  }

  toJSON() { return {opaque:Array.from(this.opaque), pix:Array.from(this.pix)}; }
  fromJSON(state: {opaque:number[]; pix:number[]}) {
    this.opaque.set(state.opaque);
    this.pix.set(state.pix);
    this.revision++;
  }
}
