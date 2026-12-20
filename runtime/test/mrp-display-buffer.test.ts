// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {MrpVM} from '../src/core/mrp/vm';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));

async function setup() {
  const vm = await MrpVM.create(await wasm);
  vm.width = 16;
  vm.height = 24;
  vm.heap = new Heap(vm.cpu, RAM_BASE, RAM_BASE + 65536);
  vm.framebuffer = vm.allocate(vm.width * vm.height * 2);
  return vm;
}

test('an SDK resource returned from the LCD scratch space keeps the complete LCD reserved', async () => {
  for (const bigEndian of [false,true]) {
    const vm = await setup();
    vm.cpu.setBigEndian(bigEndian);
    const left = vm.heap.left;
    const lcd = vm.framebuffer;
    for (const n of [190, 512, 768]) {
      vm.cpu.u32(lcd, n-4);
      vm.cpu.reg(0, lcd);
      vm.cpu.reg(1, n);
      assert.equal(await vm.api(4), 0);
      assert.equal(vm.heap.left, left);
      vm.cpu.fill(lcd, 0, 768);
      const block = vm.allocate(512, true);
      assert.ok(block >= lcd + 768);
      vm.free(block, 512);
      assert.equal(vm.heap.left, left);
    }
  }
});

test('LCD ownership does not allow arbitrary returns or reallocations', async () => {
  const vm = await setup();
  const lcd = vm.framebuffer;
  const left = vm.heap.left;
  vm.cpu.u32(lcd, 186);
  for (const n of [undefined, 0, 3, 188, 191, 769]) assert.throws(() => vm.free(lcd, n), /屏幕缓冲区/);
  assert.throws(() => vm.realloc(lcd, 1024, true, 768), /屏幕缓冲区/);
  vm.cpu.u32(lcd, 768);
  assert.throws(() => vm.free(lcd, 772), /屏幕缓冲区/);
  assert.throws(() => vm.free(lcd+4, 190), /未知内存/);
  assert.equal(vm.heap.left, left);
});
