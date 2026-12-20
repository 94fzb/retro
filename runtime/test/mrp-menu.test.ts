// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {MrpDisplayList} from '../src/core/mrp/text-display';
import {MrpVM} from '../src/core/mrp/vm';
import {createMrScript} from '../src/core/mrp/script-host';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));

async function setup() {
  const frames: Uint8ClampedArray[] = [];
  const labels: string[] = [];
  const vm = await MrpVM.create(await wasm, {
    text: (label: string) => {
      labels.push(label);
      return {width: 1, height: 1, rgba: Uint8Array.of(255, 255, 255, 255)};
    },
    frame: ({rgba}: {rgba: Uint8ClampedArray}) => frames.push(rgba)
  });
  vm.width = 128;
  vm.height = 160;
  vm.statePointer = RAM_BASE;
  vm.framebuffer = RAM_BASE + 4096;
  vm.cpu.u16(vm.framebuffer, 0xf800);
  vm.displayList = new MrpDisplayList(vm.cpu, vm.framebuffer, vm.width, vm.height);
  vm.script = createMrScript(vm);
  const seen: number[][] = [];
  vm.script.globals.set('dealevent', (...args: number[]) => {seen.push(args);});
  const api = (offset: number, ...args: number[]) => {
    for (let i = 0; i < 4; i++) vm.cpu.reg(i, args[i] ?? 0);
    return vm.api(offset);
  };
  const ptr = RAM_BASE + 100;
  vm.cpu.write(ptr, Uint8Array.of(0x4e, 0x2d, 0x65, 0x87, 0, 0));
  return {vm, frames, labels, api, ptr, seen};
}

test('SDK menu validates indices and handles, refreshes, and restores the application LCD', async () => {
  const {vm, api, ptr, frames, labels} = await setup();
  for (const n of [0, 257, 0xffff]) assert.equal(await api(0xfc, ptr, n), -1);
  const menu = await api(0xfc, ptr, 2);
  assert.ok(menu > 0);
  assert.equal(await api(0x100, menu, ptr, -1), -1);
  assert.equal(await api(0x100, menu, ptr, 2), -1);
  assert.equal(await api(0x100, menu, ptr, 0), 0);
  assert.equal(frames.length, 0);
  assert.equal(await api(0x104, menu), 0);
  assert.deepEqual(labels.slice(0, 2), ['中文', '中文']);
  assert.equal(vm.cpu.u16(vm.framebuffer), 0xf800);
  assert.equal(await api(0x110, menu), 0);
  assert.equal(frames.length, 2);
  assert.equal(await api(0x10c, menu), 0);
  assert.deepEqual(Array.from(frames.at(-1)!.slice(0, 4)), [255, 0, 0, 255]);
  for (const offset of [0x100, 0x104, 0x10c, 0x110]) assert.equal(await api(offset, menu), -1);
});

test('menu selection is zero-based, consumes keys, wraps, and survives stacked windows', async () => {
  const {vm, api, seen} = await setup();
  const parent = await api(0xfc, 0, 9);
  await api(0x104, parent);
  await vm.event(0, 12);
  await vm.event(1, 12);
  await vm.event(0, 20);
  assert.equal(seen.length, 0);
  await vm.event(1, 20);
  const child = await api(0xfc, 0, 1);
  await api(0x104, child);
  await vm.event(1, 18);
  await api(0x10c, child);
  const prompt = await api(0x114, 0, 0, 1);
  await vm.event(1, 17);
  await api(0x118, prompt);
  await vm.event(1, 17);
  await vm.event(1, 13);
  await vm.event(1, 5);
  assert.deepEqual(seen, [[4,8,0,0],[5,0,0,0],[6,0,0,0],[4,8,0,0],[4,0,0,0]]);
});

test('menu and dialog touch interactions require a matching release, and a drag only scrolls', async () => {
  const {vm, api, seen} = await setup();
  const menu = await api(0xfc, 0, 10);
  await api(0x104, menu);
  await vm.event(2, 30, 85);
  await vm.event(12, 30, 37);
  await vm.event(3, 30, 37);
  assert.equal(seen.length, 0);
  await vm.event(2, 30, 37);
  await vm.event(3, 30, 37);
  await vm.event(2, 110, 150);
  await vm.event(3, 110, 150);
  await api(0x114, 0, 0, 1);
  await vm.event(2, 8, 150);
  await vm.event(3, 110, 150);
  await vm.event(2, 8, 150);
  await vm.event(3, 8, 150);
  assert.deepEqual(seen, [[4,2,0,0],[5,0,0,0],[6,0,0,0]]);
});
