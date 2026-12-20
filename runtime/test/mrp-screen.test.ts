// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {MrpScreenProbe} from '../src/core/mrp/screen';
import {MrpVM} from '../src/core/mrp/vm';
import {RAM_BASE} from '../src/core/mrp/cpu';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));
const small = 176 * 220 * 2, large = 240 * 320 * 2;

// A minimal MRPG with a start.mr containing just RETURN.
function app(width = 0, height = 0, platform = 1) {
  const bytes = new Uint8Array(265 + 46);
  const view = new DataView(bytes.buffer);
  const word = (offset: number, value: number) => view.setUint32(offset, value, true);
  bytes.set(new TextEncoder().encode('MRPG'));
  word(4, 265 - 8);
  word(8, bytes.length);
  word(12, 240);
  view.setUint16(204, width, true);
  view.setUint16(206, height, true);
  bytes[208] = platform;
  word(240, 9);
  bytes.set(new TextEncoder().encode('start.mr'), 244);
  word(253, 265);
  word(257, 46);
  bytes.set([27,77,82,80,128,1], 265);
  bytes[265 + 17] = 2;
  word(265 + 38, 1);
  word(265 + 42, 27 | (1 << 15));
  return bytes;
}

async function launch(bytes = app(), options: Parameters<MrpVM['load']>[1] = {}) {
  let frame = {width: 0, height: 0, rgba: new Uint8ClampedArray()};
  const vm = await MrpVM.create(await wasm, {frame: (f: typeof frame) => {frame = f;}});
  await vm.load(bytes, options);
  const {cpu, framebuffer} = vm;
  const sp = RAM_BASE + cpu.size - 32;
  const call = (api: number, ...args: number[]) => {
    cpu.reg(13, sp);
    for (const [i, n] of args.entries()) {
      if (i < 4) cpu.reg(i, n); else cpu.u32(sp + (i - 4) * 4, n);
    }
    return vm.api(api);
  };
  const show = async (w = 176, h = 220, count = 1) => {
    for (let i = 0; i < count; i++) {
      await call(0x38, framebuffer, 0, 2*w*h);
      await call(0x74, framebuffer, 0, 0, w, h);
    }
  };
  return {vm, call, show, last: () => frame};
}

test('a partial refresh, stale clear, wrong pitch or unsupported size cannot select the LCD', () => {
  const probe = new MrpScreenProbe(240, 320);
  probe.clear(small);
  for (let i = 0; i < 10; i++) assert.equal(probe.present(0, 0, 176, 220), undefined);
  for (const [x,y,w,h,n] of [[0,0,176,220,large], [0,2,176,220,small],
    [1,0,176,220,small], [0,0,150,200,60000], [0,0,240,320,large], [0,0,240,400,192000]]) {
    for (let i = 0; i < 5; i++) {
      probe.clear(n);
      assert.equal(probe.present(x, y, w, h), undefined);
    }
  }
});

for (const platform of [1, 2]) {
  test('automatic RGB565 pitch changes preserve the original LCD allocation on platform ' + platform, async () => {
    const {vm, call, show, last} = await launch(app(0, 0, platform), {width: 240, height: 320, autoResolution: true});
    const {cpu, framebuffer} = vm;
    const cells = [0x16c,0x170,0x174,0x178].map(o => cpu.u32(vm.table + o));
    const fields = () => cells.map(p => cpu.u32(p));
    await show(240, 320, 8);
    await show(176, 220, 2);
    assert.deepEqual(fields(), [framebuffer,240,320,16]);
    await show();
    assert.deepEqual(fields(), [framebuffer,176,220,16]);
    assert.deepEqual([last().width,last().height,last().rgba.length], [176,220,small*2]);
    await call(0x1dc, 175, 219, 0xf800);
    await call(0x74, framebuffer, 0, 0, 176, 220);
    assert.deepEqual([...last().rgba.slice(-4)], [255,0,0,255]);
    assert.equal(cpu.u16(framebuffer + small - 2), 0xf800);
    await assert.rejects(call(0x38, framebuffer, 0, large + 1), /清屏范围/);
    await show(240, 320);
    assert.deepEqual(fields(), [framebuffer,240,320,16]);
    await show(176, 220, 8);
    assert.deepEqual(fields(), [framebuffer,240,320,16]);
  });
}

test('manual dimensions and declared package sizes take precedence over runtime inference', async () => {
  for (const [bytes, options] of [
    [app(240,320), {}],
    [app(240,320), {autoResolution:true, width:176, height:220}],
    [app(176,220), {autoResolution:false, width:240, height:320}],
    [app(), {width:240, height:320}],
    [app(), {autoResolution:false}],
  ] as const) {
    const {vm,show} = await launch(bytes, options);
    await show(176, 220, 6);
    assert.deepEqual([vm.width,vm.height], [240,320]);
  }
});

test('the scratch memory budget uses two full RGB565 screens before the first application frame', async () => {
  for (const [width,height] of [[176,220],[240,320]]) {
    const {vm,call} = await launch(app(width,height));
    const out = RAM_BASE + 128, bytes = width*height*4;
    vm.cpu.u32(out,0xffffffff);
    vm.cpu.u32(out+4,0xffffffff);
    assert.equal(await call(0x98,1014,0,bytes+1,out,out+4,0),0);
    assert.equal(vm.cpu.u32(out),0);
    assert.equal(vm.cpu.u32(out+4),0);
    assert.equal(await call(0x98,1014,0,bytes,out,out+4,0),0);
    assert.ok(vm.cpu.u32(out));
    assert.equal(vm.cpu.u32(out+4),bytes);
    assert.equal(await call(0x98,1015,vm.cpu.u32(out),0),0);
  }
});

test('the probe never changes guest-provided SDK cells or counts offscreen presentations', async () => {
  const {vm,call,show} = await launch();
  const {cpu,framebuffer} = vm;
  const original = cpu.u32(vm.table + 0x170), copy = vm.cell(240);
  cpu.u32(vm.table + 0x170, copy);
  await show(176, 220, 5);
  assert.equal(cpu.u32(copy), 240);
  cpu.u32(vm.table + 0x170, original);
  const offscreen = vm.allocate(large);
  for (let i = 0; i < 4; i++) {
    await call(0x38, framebuffer, 0, small);
    await call(0x74, offscreen, 0, 0, 176, 220);
  }
  assert.equal(vm.width, 240);
  await show(176, 220, 3);
  assert.equal(vm.width, 176);
});
