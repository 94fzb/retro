// SPDX-License-Identifier: MIT
import type {MrpVM} from './vm.js';
import {barHeight, softkeyAt, systemScreen} from './system-screen.js';

const rowHeight = 24;
const maxMenus = 16;
const maxItems = 256;
const maxLabel = 256;
type Choice = [4 | 5, number];
type Menu = {
  title: string;
  labels: string[];
  selected: number;
  first: number;
};

function pageSize(vm: MrpVM) {
  return Math.max(1, Math.floor((vm.height - barHeight * 2) / rowHeight));
}

export class MrpMenus {
  private readonly menus = new Map<number, Menu>();
  private visible: number[] = [];
  private next = 1;
  private press?: {index: number; key: number | null; y: number; first: number; dragged: boolean};

  get active() {return this.visible.length > 0;}

  create(title: string, count: number) {
    if (this.menus.size >= maxMenus || !Number.isInteger(count) || count < 1 || count > maxItems || title.length > maxLabel) return -1;
    const id = this.next++;
    this.menus.set(id, {title, labels: Array(count).fill(''), selected: 0, first: 0});
    return id;
  }

  setItem(id: number, text: string, index: number) {
    const menu = this.menus.get(id);
    if (!menu || !Number.isInteger(index) || index < 0 || index >= menu.labels.length || text.length > maxLabel) return -1;
    menu.labels[index] = text;
    return 0;
  }

  show(vm: MrpVM, id: number) {
    if (!this.menus.has(id)) return -1;
    this.visible = this.visible.filter(handle => handle !== id);
    this.visible.push(id);
    this.press = undefined;
    vm.redraw();
    return 0;
  }

  refresh(vm: MrpVM, id: number) {
    if (!this.menus.has(id)) return -1;
    if (this.visible.at(-1) === id) vm.redraw();
    return 0;
  }

  release(vm: MrpVM, id: number) {
    if (!this.menus.delete(id)) return -1;
    const current = this.visible.at(-1) === id;
    this.visible = this.visible.filter(handle => handle !== id);
    if (current) {
      this.press = undefined;
      vm.redraw();
    }
    return 0;
  }

  cancelPress() {this.press = undefined;}

  private move(vm: MrpVM, menu: Menu, index: number) {
    const rows = pageSize(vm);
    menu.selected = index;
    menu.first = Math.max(index - rows + 1, Math.min(menu.first, index));
    vm.redraw();
  }

  private key(vm: MrpVM, menu: Menu, key: number): Choice | null {
    const count = menu.labels.length;
    if (key === 18) return [5, 0];
    if (key === 17 || key === 20 || key === 5) return [4, menu.selected];
    if (key === 12 || key === 13 || key === 2 || key === 8) {
      const delta = key === 12 || key === 2 ? -1 : 1;
      this.move(vm, menu, (menu.selected + delta + count) % count);
    } else if (key === 14 || key === 15) {
      const delta = key === 14 ? -pageSize(vm) : pageSize(vm);
      this.move(vm, menu, Math.min(count - 1, Math.max(0, menu.selected + delta)));
    }
    return null;
  }

  input(vm: MrpVM, type: number, x: number, y: number): Choice | null {
    const menu = this.menus.get(this.visible.at(-1)!);
    if (!menu) return null;
    if (type === 0 || type === 1) {
      this.cancelPress();
      return type === 1 ? this.key(vm, menu, x) : null;
    }
    const key = softkeyAt(vm, x, y);
    const rows = pageSize(vm);
    const row = Math.floor((y - barHeight) / rowHeight);
    const index = x >= 0 && x < vm.width && row >= 0 && row < rows &&
      menu.first + row < menu.labels.length ? menu.first + row : -1;
    if (type === 2) {
      this.press = {index, key, y, first: menu.first, dragged: false};
      if (index >= 0) this.move(vm, menu, index);
      return null;
    }
    const down = this.press;
    if (!down) return null;
    if (type === 12) {
      if (key !== down.key || index !== down.index || Math.abs(y - down.y) > rowHeight / 2) down.dragged = true;
      if (down.index >= 0 && down.dragged) {
        const first = down.first + Math.round((down.y - y) / rowHeight);
        menu.first = Math.max(0, Math.min(menu.labels.length - rows, first));
        menu.selected = Math.max(menu.first, Math.min(menu.first + rows - 1, menu.selected));
        vm.redraw();
      }
      return null;
    }
    this.cancelPress();
    if (type !== 3 || down.dragged) return null;
    if (key !== null && key === down.key) return this.key(vm, menu, key);
    return index >= 0 && index === down.index ? [4, index] : null;
  }

  render(vm: MrpVM, rgba: Uint8ClampedArray) {
    const menu = this.menus.get(this.visible.at(-1)!);
    if (!menu) return;
    const {fill, paint} = systemScreen(vm, rgba);
    const rows = pageSize(vm);
    const end = Math.min(menu.first + rows, menu.labels.length);
    paint(menu.title, 6, 3);
    for (let i = menu.first; i < end; i++) {
      const y = barHeight + (i - menu.first) * rowHeight;
      const current = i === menu.selected;
      if (current) fill(y, y + rowHeight, 0xb1d8ff);
      paint(menu.labels[i], 8, y + 2, current ? 0x102338 : 0x185994, vm.width - 5);
    }
    paint('选择', 6, vm.height - 22);
    paint('返回', Math.max(0, vm.width - 40), vm.height - 22);
    if (menu.labels.length > rows && vm.width >= 128)
      paint((menu.selected + 1) + '/' + menu.labels.length, Math.floor(vm.width / 2) - 22, vm.height - 22, 0xffffff, vm.width - 42);
  }
}
