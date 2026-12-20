// SPDX-License-Identifier: MIT
import type {MrpVM} from './vm.js';

// System windows share the phone LCD, but must not modify the guest RGB565
// framebuffer or application drawing history.
export const barHeight = 25;

export function systemScreen(vm: MrpVM, rgba: Uint8ClampedArray) {
  const {width, height} = vm;
  function pixel(x: number, y: number, color: number) {
    const at = (y * width + x) * 4;
    rgba[at] = color >> 16;
    rgba[at + 1] = color >> 8 & 255;
    rgba[at + 2] = color & 255;
    rgba[at + 3] = 255;
  }
  function fill(top: number, bottom: number, color: number) {
    for (let y = Math.max(0, top); y < Math.min(height, bottom); y++)
      for (let x = 0; x < width; x++) pixel(x, y, color);
  }
  function paint(text: string, x: number, y: number, color = 0xffffff, right = width) {
    if (!text || x >= right || y >= height) return;
    const glyph = vm.host.text(text, 16);
    for (let j = Math.max(0, -y); j < glyph.height && y + j < height; j++)
      for (let i = Math.max(0, -x); i < glyph.width && x + i < Math.min(width, right); i++)
        if (glyph.rgba[(j * glyph.width + i) * 4 + 3] >= 128) pixel(x + i, y + j, color);
  }
  fill(0, height, 0x185994);
  fill(barHeight, height - barHeight, 0xffffff);
  return {fill, paint};
}

export function softkeyAt(vm: MrpVM, x: number, y: number) {
  if (x < 0 || x >= vm.width || y < vm.height - barHeight || y >= vm.height) return null;
  if (x < vm.width / 3) return 17;
  if (x >= vm.width * 2 / 3) return 18;
  return null;
}
