import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createLcdCommandPort} from '../src/core/mt6225/lcd.js';
import {createMt6225Panel} from '../src/core/mt6225/panels.js';

test('LCD source key replaces matching pixels with the ROI background only while enabled', () => {
  const pixels = [];
  const source = [0x001f, 0x07e0];
  const lcd = createLcdCommandPort((command, value) => pixels.push(value), undefined,
    address => source[(address - 0x1000) / 2]);
  lcd.write(0x50, 4, 0x80000050);
  lcd.write(0x5c, 4, 0x90004100);
  lcd.write(0x60, 4, 0x10002);
  lcd.write(0x68, 4, 0xf800);
  lcd.write(0x78, 4, 0x1000);
  lcd.write(0x7c, 4, 0x10002);
  lcd.write(0x70, 4, 0x001f4000);
  lcd.write(0x0c, 4, 0x8000);
  lcd.write(0x70, 4, 0x001f0000);
  lcd.write(0x0c, 4, 0x8000);
  assert.deepEqual(pixels, [0xf800, 0x07e0, 0x001f, 0x07e0]);
});

test('LCD overlays the enabled higher layer within its window, preserving lower pixels at its source key', () => {
  const pixels = [];
  const source = new Map([[0x1000, 1], [0x1002, 2], [0x1004, 3], [0x2000, 4], [0x2002, 0x001f]]);
  const lcd = createLcdCommandPort((command, value) => pixels.push(value), undefined, address => source.get(address));
  lcd.write(0x50, 4, 0xc0000050);
  lcd.write(0x5c, 4, 0x90004100);
  lcd.write(0x60, 4, 0x10003);
  lcd.write(0x78, 4, 0x1000);
  lcd.write(0x7c, 4, 0x10003);
  lcd.write(0x80, 4, 0x001f4000);
  lcd.write(0x84, 4, 1);
  lcd.write(0x88, 4, 0x2000);
  lcd.write(0x8c, 4, 0x10002);
  lcd.write(0x0c, 4, 0x8000);
  assert.deepEqual(pixels, [1, 4, 3]);
});

test('LCD detection replays setup and pixel writes once; read-first guests use the board ID', () => {
  assert.throws(() => createMt6225Panel().read(2), /屏幕 ID/);
  for (const [id, window] of [
    [0x47, Array.from({length: 12}, (_, i) => 0x46 + i)],
    [0x9225, [0x36, 0x37, 0x38, 0x39, 0x20, 0x21]],
    [0x9325, [0x50, 0x51, 0x52, 0x53, 0x20, 0x21]],
  ]) {
    const panel = createMt6225Panel();
    const known = createMt6225Panel(id);
    for (const display of [panel, known]) {
      for (const register of window) {
        display.transfer(true, register, 2);
        display.transfer(false, 0, 2);
      }
      display.transfer(true, 0x22, 2);
      display.transfer(false, 0xf800, 2);
    }
    assert.equal(panel.written, 1);
    assert.equal(panel.width, known.width);
    assert.deepEqual(panel.pixels, known.pixels);
  }
});

test('LCD writes an RGB565 ROI into RAM with optional main-window stride and panel output', () => {
  const memory = [], panel = [];
  const lcd = createLcdCommandPort((_, value) => panel.push(value), undefined, () => 0, undefined,
    (address, pixel) => memory.push([address, pixel]));
  lcd.write(0x40, 4, 6);
  lcd.write(0x44, 4, 0x10002);
  lcd.write(0x4c, 4, 0x1000);
  lcd.write(0x50, 4, 0x4050);
  lcd.write(0x5c, 4, 0x90004100);
  lcd.write(0x60, 4, 0x20002);
  lcd.write(0x68, 4, 0x7e0);
  lcd.write(12, 2, 0x8000);
  assert.deepEqual(memory.map(([address]) => address), [0x1000, 0x1002, 0x1004, 0x1006]);
  assert.deepEqual(panel, []);
  memory.length = 0;
  lcd.write(0x48, 2, 5);
  lcd.write(12, 2, 0x8000);
  assert.deepEqual(memory.map(([address]) => address), [0x1010, 0x1012, 0x101c, 0x101e]);
  assert.deepEqual(panel, [0x7e0, 0x7e0, 0x7e0, 0x7e0]);
});

for (const id of [0x47, 0x9225, 0x9325]) {
  test('LCD panel 0x' + id.toString(16) + ' keeps RGB565 pixel boundaries on 8-bit scanout', () => {
    const panel = createMt6225Panel(id);
    const source = [0xf800, 0x07e0, 0x001f];
    const lcd = createLcdCommandPort(panel.transfer, undefined, address => source[address / 2]);
    // Three pixels from layer 0 at (1, 2). HX uses byte registers,
    // the ILI panels use a pair of cursor registers.
    const registers = id === 0x47 ? [[3, 1], [5, 3], [7, 2], [9, 2]] : [[0x20, 1], [0x21, 2]];
    for (const [index, word] of registers) {
      lcd.write(0x4000, 1, index);
      if (id !== 0x47) lcd.write(0x4100, 1, 0);
      lcd.write(0x4100, 1, word);
    }
    lcd.write(0x4000, 1, 0x22);
    lcd.write(0x4100, 1, 0xaa);
    assert.equal(panel.written, 0);
    lcd.write(0x4000, 1, 0x22); // Abandon the incomplete pixel.
    lcd.write(0x50, 4, 0x80000010);
    lcd.write(0x5c, 4, 0x90004100);
    lcd.write(0x60, 4, 0x10003);
    lcd.write(0x7c, 4, 0x10003);
    lcd.write(12, 2, 0x8000);
    const start = (2 * panel.width + 1) * 4;
    assert.equal(panel.written, 3);
    assert.deepEqual(Array.from(panel.pixels.slice(start, start + 12)),
      [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]);
    assert.equal(lcd.read(8, 2), 1);
  });
}
