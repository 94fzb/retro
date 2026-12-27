// Optional display list. No texture, animation or collision state in the PPU.
// A code is a matched tile sample, 0 for transparency, or 0xffBBGGRR for
// an unmatched opaque native sample. Retain the eight evaluated OAM slots.
import {NES_WIDTH, NES_HEIGHT} from './rom';
export const BG_SIZE = NES_WIDTH * NES_HEIGHT;
export const HEADER = BG_SIZE + 2;
export const ROW_WORDS = 9;
export const LINE_WORDS = 8 * ROW_WORDS;
export class NesLayers {
  readonly data = new Uint32Array(HEADER + LINE_WORDS * NES_HEIGHT);
  start(color: number) { this.data[BG_SIZE] = color | 0xff000000; }
  clip(tv: boolean, left: boolean) { this.data[BG_SIZE+1] = tv ? 2 : left ? 1 : 0; }
  sprite(scan: number, slot: number, x: number, flags: number) {
    const start = HEADER + scan * LINE_WORDS + slot * ROW_WORDS;
    this.data[start] = 512 | ((flags & 32) << 3) | x;
    return start + 1;
  }
}
