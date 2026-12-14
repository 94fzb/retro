// SPDX-License-Identifier: MIT
import { createIliGram, createLcdWordLatch } from './ili-gram.js';

// TRULY_1P6116_ILI9225B on the H888. V1403 uses an 8-bit parallel bus
// and sends each 16-bit register value most significant byte first.
export function createIli9225() {
  const gram = createIliGram(176, 220);
  const registers = new Uint16Array(256);
  const data = createLcdWordLatch();
  let selected = 0, nextReadLow = false;
  function transfer(command: boolean, raw: number, size = 1) {
    if (command) {
      selected = raw & 0xff;
      data.reset();
      nextReadLow = false;
      return;
    }
    const value = data.push(raw, size);
    if (value === undefined) return;
    if (selected === 0x22) {
      gram.write(value);
      return;
    }
    registers[selected] = value;
    // The driver's window routine writes Xmin, Xmax, Ymin and Ymax to
    // R37, R36, R39 and R38 respectively, then writes the GRAM origin.
    switch (selected) {
      case 3: gram.entryMode = value; break;
      case 0x20: gram.x = value; break;
      case 0x21: gram.y = value; break;
      case 0x36: gram.right = value; break;
      case 0x37: gram.left = value; break;
      case 0x38: gram.bottom = value; break;
      case 0x39: gram.top = value; break;
    }
  }
  function read(size = 1) {
    const value = selected === 0 ? 0x9225 : registers[selected];
    if (size === 2) return value;
    const byte = nextReadLow ? value & 0xff : value >>> 8;
    nextReadLow = !nextReadLow;
    return byte;
  }
  return {width: gram.width, height: gram.height, pixels: gram.pixels, transfer, read, get written() { return gram.written; }};
}
