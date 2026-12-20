// SPDX-License-Identifier: MIT
import type { MrpVM } from './vm.js';

// Keep the system text window separate from the application's RGB565 buffer.
export class MrpDialog {
  private page = 0;
  private lines: string[] = [];
  private rows = 1;
  private title = '';
  constructor(readonly id: number, readonly type: number, readonly kind: "dialog" | "text" = "text") {}
  update(vm: MrpVM, title: string, text: string) {
    this.title = title;
    this.page = 0;
    this.rows = Math.max(1, Math.floor((vm.height - 58) / 21));
    const columns = Math.max(1, Math.floor((vm.width - 16) / 16));
    this.lines = [];
    for (const line of text.replaceAll('\r', '').split('\n')) {
      for (let i = 0; i < Math.max(1, line.length); i += columns) this.lines.push(line.slice(i, i + columns));
    }
    vm.redraw();
  }
  key(vm: MrpVM, key: number) {
    const last = Math.max(0, Math.ceil(this.lines.length / this.rows) - 1);
    if (key === 12 || key === 13) {
      this.page = Math.max(0, Math.min(last, this.page + (key === 12 ? -1 : 1)));
      vm.redraw();
    }
    if ((key === 17 || key === 20) && this.type !== 100 && this.type !== 2) return 0;
    if (key === 18 && this.type !== 100 && this.type !== 0) return 1;
    return null;
  }
  render(vm: MrpVM, rgba: Uint8ClampedArray) {
    const { width, height } = vm;
    const pixel = (x: number, y: number, c: number) => {
      const i = (y * width + x) * 4;
      rgba[i] = c >> 16;
      rgba[i + 1] = (c >> 8) & 255;
      rgba[i + 2] = c & 255;
      rgba[i + 3] = 255;
    };
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) pixel(x, y, y < 25 || y >= height - 25 ? 0x185994 : 0xffffff);
    const paint = (s: string, x: number, y: number, c = 0xffffff) => {
      if (!s || y < 0) return;
      const glyph = vm.host.text(s, 16);
      for (let j = 0; j < glyph.height && y + j < height; j++)
        for (let i = 0; i < glyph.width && x + i < width; i++) {
          if (glyph.rgba[(j * glyph.width + i) * 4 + 3] >= 128) pixel(x + i, y + j, c);
        }
    };
    paint(this.title, 6, 3);
    this.lines
      .slice(this.page * this.rows, (this.page + 1) * this.rows)
      .forEach((line, i) => paint(line, 8, 28 + i * 21, 0x102338));
    if (this.type !== 100 && this.type !== 2) paint('确定', 6, height - 22);
    if (this.type !== 100 && this.type !== 0) paint('取消', Math.max(0, width - 40), height - 22);
    if (this.lines.length > this.rows)
      paint(
        this.page + 1 + '/' + Math.ceil(this.lines.length / this.rows),
        Math.max(0, (width >> 1) - 20),
        height - 22
      );
  }
}
