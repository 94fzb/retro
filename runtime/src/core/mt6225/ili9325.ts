// SPDX-License-Identifier: MIT
import { createIliGram, createLcdWordLatch } from './ili-gram.js';

// ILI9325 GRAM registers used by the OT-708 portrait fill routine.
export function createIli9325() {
  const gram = createIliGram(240, 320);
  const data = createLcdWordLatch();
  let selected = 0;
  // Driver, waveform, power, gamma and panel timing registers programmed
  // by the KN16Z030 initialization table. Analog voltages are not simulated.
  const setup = new Map([
    0, 1, 2, 4, 7, 8, 9, 10, 12, 13, 15, 0x10, 0x11, 0x12, 0x13, 0x29, 0x2b,
    0x30, 0x31, 0x32, 0x35, 0x36, 0x37, 0x38, 0x39, 0x3c, 0x3d, 0x60, 0x61, 0x6a,
    0x90, 0x92, 0x93, 0x95, 0x97, 0x98, 0xe3, 0xe7, 0xef
  ].map(index => [index, 0]));
  function transfer(command: boolean, value: number, size = 2) {
    if (command) { selected = value; data.reset(); return; }
    const word = data.push(value, size);
    if (word === undefined) return;
    switch (selected) {
      case 3: gram.entryMode = word; break;
      case 0x50: gram.left = word; break;
      case 0x51: gram.right = word; break;
      case 0x52: gram.top = word; break;
      case 0x53: gram.bottom = word; break;
      case 0x20: gram.x = word; break;
      case 0x21: gram.y = word; break;
      case 0x22: gram.write(word); break;
      default:
        if (!setup.has(selected)) throw new Error('未实现的面板寄存器 0x' + selected.toString(16));
        setup.set(selected, word);
    }
  }
  function read() {
    if (selected === 0) return 0x9325;
    // The OT-708 driver probes R00 and then RE6 to select the panel
    // variant. Model the variant with zero readback at RE6.
    if (selected === 0xe6) return 0;
    if (selected === 3) return gram.entryMode;
    if (setup.has(selected)) return setup.get(selected);
    throw new Error('未实现的面板读取 0x' + selected.toString(16));
  }
  return {width: gram.width, height: gram.height, pixels: gram.pixels, transfer, read, get written() { return gram.written; }};
}
