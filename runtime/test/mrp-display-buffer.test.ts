// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {MrpVM} from '../src/core/mrp/vm';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));

async function setup(size=65536) {
  const vm = await MrpVM.create(await wasm);
  vm.width = 16;
  vm.height = 24;
  vm.heap = new Heap(vm.cpu, RAM_BASE, RAM_BASE + size);
  vm.framebuffer = vm.allocate(vm.width * vm.height * 2);
  return vm;
}

function screenApi(vm: MrpVM) {
  const sp = RAM_BASE + vm.cpu.size - 64;
  const out = sp + 16;
  vm.cpu.reg(13, sp);
  const call = (code: number, data: number, size: number, result=0, length=0, cb=0) => {
    for (const [i,v] of [code,data,size,result].entries()) vm.cpu.reg(i,v);
    vm.cpu.u32(sp,length);
    vm.cpu.u32(sp+4,cb);
    return vm.api(0x98);
  };
  return {out,call};
}

test('platform screen memory is zeroed, exclusive and separate from the LCD on both ARM byte orders', async () => {
  for (const big of [false,true]) {
    const vm = await setup(2*1024*1024);
    const c = vm.cpu;
    c.setBigEndian(big);
    const {out,call} = screenApi(vm);
    const before = vm.heap.left;
    c.fill(out,255,12);
    c.u32(vm.framebuffer,42);
    assert.equal(await call(1014,0,312320,out,out+4,out+8),0);
    const p = c.u32(out);
    assert.ok(p && p !== vm.framebuffer);
    assert.equal(c.u32(out+4),312320);
    assert.equal(c.u32(out+8),0);
    c.fill(p,17,312320);
    assert.equal(await call(1014,0,313344,out),0);
    const q = c.u32(out);
    assert.notEqual(p,q);
    assert.equal(c.u32(q),0);
    assert.equal(c.u32(vm.framebuffer),42);
    assert.throws(()=>vm.free(p,312320),/临时屏幕/);
    assert.throws(()=>vm.realloc(q,16),/临时屏幕/);
    for (const ptr of [0,p+4,vm.framebuffer]) assert.equal(await call(1015,ptr,4),-1);
    assert.equal(await call(1015,p,0),-1);
    assert.equal(await call(1014,0,512*1024,out),-1);
    assert.equal(await call(1015,p,4),0);
    assert.equal(await call(1015,p,4),-1);
    assert.equal(await call(1015,q,4),0);
    assert.equal(vm.heap.left,before);
    assert.equal(await call(1014,0,312320,out),0);
    assert.equal(c.read(c.u32(out),312320).some(Boolean),false);
  }
});

test('invalid screen output fields, exhaustion and handle limits do not leak allocations', async () => {
  const vm = await setup();
  const {out,call} = screenApi(vm);
  const before = vm.heap.left;
  await assert.rejects(call(1014,0,8,out,out+4,RAM_BASE+vm.cpu.size-3),/越界/);
  assert.equal(await call(1014,0,8,out,out+2),-1);
  assert.equal(await call(1014,0,8,0),-1);
  assert.equal(await call(1014,out,8,out),-1);
  for (const n of [0,65536,1024*1024+1]) assert.equal(await call(1014,0,n,out),-1);
  assert.equal(vm.heap.left,before);
  const pointers = [];
  for(let i=0;i<16;i++) {
    assert.equal(await call(1014,0,32,out),0);
    pointers.push(vm.cpu.u32(out));
  }
  assert.equal(await call(1014,0,32,out),-1);
  for (const ptr of pointers) assert.equal(await call(1015,ptr,4),0);
  assert.equal(vm.heap.left,before);
});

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
