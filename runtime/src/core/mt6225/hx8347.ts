// SPDX-License-Identifier: MIT
import {createIliGram} from './ili-gram.js';

// XUFU LCD variant 8 (initializer 0x26c520), HX8347-style register map.
// The driver selects this panel when the LCD ID differs from 0x4532.
export function createHx8347Panel() {
  const gram = createIliGram(240, 320);
  const registers = new Uint8Array(256);
  let selected = 0;
  function bound(high: number) { return (registers[high] << 8) | registers[high + 1]; }
  function transfer(command: boolean, value: number, size: number) {
    if (command) {
      selected = value;
      if (selected === 0x22) {
        gram.left = bound(2); gram.right = bound(4);
        gram.top = bound(6); gram.bottom = bound(8);
        gram.x = gram.left; gram.y = gram.top;
      }
    } else if (selected === 0x22) {
      if (size !== 2) throw new Error('HX8347 暂不支持此像素传输宽度');
      gram.write(value);
    } else {
      registers[selected] = value;
    }
  }
  function read(size?: number, lane = 0) {
    const value = selected === 0 ? 0x47 : registers[selected];
    return size === 1 && lane ? value >>> 8 : value;
  }
  return {width: gram.width, height: gram.height, pixels: gram.pixels,
    transfer, read, get written() { return gram.written; }};
}
