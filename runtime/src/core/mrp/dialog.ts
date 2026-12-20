// SPDX-License-Identifier: MIT
import { softkeyAt, systemScreen } from './system-screen.js';
import type { MrpVM } from './vm.js';

// Keep the system text window separate from the application's RGB565 buffer.
export class MrpDialog {
  private page = 0;
  private lines: string[] = [];
  private rows = 1;
  private title = '';
  constructor(readonly id: number, readonly type: number, readonly kind: "dialog" | "text" = "text") {}
  update(vm: MrpVM, title: string, text: string, redraw=true) {
    this.title = title;
    this.page = 0;
    this.rows = Math.max(1, Math.floor((vm.height - 58) / 21));
    const columns = Math.max(1, Math.floor((vm.width - 16) / 16));
    this.lines = [];
    for (const line of text.replaceAll('\r', '').split('\n')) {
      for (let i = 0; i < Math.max(1, line.length); i += columns) this.lines.push(line.slice(i, i + columns));
    }
    if(redraw)vm.redraw();
  }
  private pressed: number | null = null;
  cancelPress() {this.pressed = null;}
  input(vm: MrpVM, event: number, a: number, b: number) {
    if (event === 1) return this.key(vm, a);
    const hit = softkeyAt(vm, a, b);
    if (event === 2) this.pressed = hit;
    if (event === 12 && hit !== this.pressed) this.pressed = null;
    if (event !== 3) return null;
    const accept = hit !== null && hit === this.pressed;
    this.pressed = null;
    return accept ? this.key(vm, hit) : null;
  }
  private key(vm: MrpVM, key: number) {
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
    const { paint } = systemScreen(vm, rgba);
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
