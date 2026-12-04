// SPDX-License-Identifier: MIT
import type {LcdFrame} from '../handset/devices';
import {createHx8347Panel} from './hx8347.js';
import {createIli9225} from './ili9225.js';
import {createIli9325} from './ili9325.js';

type Panel = ReturnType<typeof createHx8347Panel> | ReturnType<typeof createIli9225> | ReturnType<typeof createIli9325>;
const controllers = new Map<number, () => Panel>([[0x47, createHx8347Panel], [0x9225, createIli9225], [0x9325, createIli9325]]);

// A read-first driver needs a physical controller ID supplied by the board.
// For write-first drivers, identify the HX8347 gamma sequence or the ILI
// address window and cursor registers before replaying buffered bus cycles.
export function createMt6225Panel(controllerId?: number) {
  if (controllerId !== undefined) {
    const create = controllers.get(controllerId);
    if (!create) throw new Error('未知的 LCD 控制器 ID 0x' + controllerId.toString(16));
    return create();
  }
  let panel: any, gammaCount = 0;
  const pending: any[][] = [], selected = new Set();
  function detect(index: number) {
    gammaCount = index === 0x46 + gammaCount ? gammaCount + 1 : Number(index === 0x46);
    if (gammaCount === 12) return 0x47;
    selected.add(index);
    if (index !== 0x22 || !selected.has(0x20) || !selected.has(0x21)) return;
    const ili9225 = [0x36, 0x37, 0x38, 0x39].every(r => selected.has(r));
    const ili9325 = [0x50, 0x51, 0x52, 0x53].every(r => selected.has(r));
    if (ili9225 !== ili9325) return ili9225 ? 0x9225 : 0x9325;
  }
  return {
    get width() { return panel?.width ?? 0; },
    get height() { return panel?.height ?? 0; },
    get written() { return panel?.written ?? 0; },
    get pixels() { return panel?.pixels; },
    read(size = 1, lane = 0) {
      if (!panel) throw new Error('固件在识别 LCD 初始化序列前读屏，请在主板配置中指定屏幕 ID');
      return panel.read(size, lane);
    },
    transfer(command: any, value: number, size: number) {
      if (panel) return panel.transfer(command, value, size);
      if (pending.length >= 512) throw new Error('LCD 初始化序列未识别，请在主板配置中指定屏幕 ID');
      pending.push([command, value, size]);
      const id = command ? detect(value) : undefined;
      if (id === undefined) return;
      panel = controllers.get(id)!();
      for (const cycle of pending) panel.transfer(...cycle);
      pending.length = 0;
    },
  };
}

// The worker transfers these snapshots. Panel GRAM stays owned by the controller.
export function snapshotPanel({width, height, pixels, written}: LcdFrame & {written: number}, rotateLeft = false) {
  if (!rotateLeft) return {width, height, pixels: pixels.slice(), written};
  const source = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
  const rotated = new Uint32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) rotated[(width - 1 - x) * height + y] = source[y * width + x];
  }
  return {width: height, height: width, pixels: new Uint8ClampedArray(rotated.buffer), written};
}
