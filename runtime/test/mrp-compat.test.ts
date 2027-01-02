import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { MrpFiles } from '../src/core/mrp/files';
import { RAM_BASE } from '../src/core/mrp/cpu';
import { MrpVM } from '../src/core/mrp/vm';
import { MrpDisplayList } from '../src/core/mrp/text-display';
import { createMrScript } from '../src/core/mrp/script-host';
const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));
test('rename keeps mounts and open files intact, commits once and rolls back on error', async () => {
  let fail = false;
  const f = new MrpFiles({ version: 1, files: { a: [1], b: [2] }, directories: [] }, () => {
    if (fail) throw Error('store');
  });
  const fd = await f.open('a', 1);
  assert.equal(await f.rename('a', 'new'), -1);
  f.close(fd);
  f.mount('mounted', Uint8Array.of(3));
  for (const dest of ['b', 'mounted', 'missing/x']) assert.equal(await f.rename('a', dest), -1);
  await assert.rejects(f.rename('a', '../x'), /越界/);
  fail = true;
  assert.equal(await f.rename('a', 'new'), -1);
  assert.equal(f.length('a'), 1);
  fail = false;
  assert.equal(await f.rename('a', 'new'), 0);
  assert.deepEqual(f.data.files.new, [1]);
  assert.equal(f.info('a'), 8);
});
test('normalize only valid negative atlas columns', async () => {
  const vm = await MrpVM.create(await wasm);
  vm.width = vm.height = 2;
  vm.framebuffer = RAM_BASE + 128;
  vm.displayList = new MrpDisplayList(vm.cpu, vm.framebuffer, 2, 2);
  vm.cpu.u16(RAM_BASE, 0x1234);
  const draw = (x: number) => vm.bitmap(RAM_BASE, 0, 0, 2, 1, 2, 0, x, 2, 70);
  draw(-140);
  assert.equal(vm.cpu.u16(vm.framebuffer), 0x1234);
  assert.throws(() => draw(-141), /尺寸/);
  assert.throws(() => draw(-1), /尺寸/);
});
test('MR script number conversion and bounded rendering', async () => {
  const vm = await MrpVM.create(await wasm);
  const script = createMrScript(vm);
  assert.deepEqual(await script.event('_num', ['ff', 16]), [255]);
  assert.deepEqual(await script.event('_num', ['2x']), [null]);
  assert.deepEqual(await script.event('_num', [2000]), [2000]);
  await assert.rejects(script.event('DrawLine', [0, 0, 99999999, 0, 1, 2, 3]), /预算/);
  await assert.rejects(script.event('TileSet', [0, 0, 0, 4096, 4096, 1]), /地图/);
});
test('text prompt consumes keys and reports cancellation only on release', async () => {
  const vm = await MrpVM.create(await wasm, { text: () => ({ width: 1, height: 1, rgba: new Uint8Array(4) }) });
  vm.statePointer = RAM_BASE;
  vm.width = 240;
  vm.height = 320;
  vm.cpu.reg(0, 0);
  vm.cpu.reg(1, 0);
  vm.cpu.reg(2, 1);
  const id = await vm.api(0x120);
  assert.ok(id > 0);
  const seen: unknown[] = [];
  vm.script = createMrScript(vm);
  vm.script.globals.set('dealevent', (...args: unknown[]) => seen.push(args));
  await vm.event(0, 18);
  assert.equal(seen.length, 0);
  await vm.event(1, 18);
  assert.deepEqual(seen, [[6, 1, 0, 0]]);
  vm.cpu.reg(0, id);
  assert.equal(await vm.api(0x124), 0);
  assert.equal(await vm.api(0x124), -1);
});

import { crc32, readMrp } from '../src/core/mrp/package';

test('MRPG trailers are outside the resource address space', async () => {
  const bytes = new Uint8Array(277);
  const word = (offset: number, value: number) => new DataView(bytes.buffer).setUint32(offset, value, true);
  bytes.set([77, 82, 80, 71]);
  word(4, 252);
  word(8, 261);
  word(12, 240);
  word(240, 4);
  bytes.set([97, 98, 0, 0], 244);
  word(248, 260);
  word(252, 1);
  bytes[260] = 42;
  bytes[261] = 13;
  assert.equal((await readMrp(bytes.slice(0, 262))).files.get('ab')[0], 42);
  word(84, crc32(bytes.slice(0, 261), 84, 4));
  assert.equal((await readMrp(bytes)).warnings.length, 1);
  bytes[260]++;
  await assert.rejects(readMrp(bytes, { verifyCrc: false }), /长度/);
  word(84, 0);
  word(252, 2);
  await assert.rejects(readMrp(bytes.slice(0, 262)), /资源越界/);
  word(252, 1);
  bytes[245] = 0;
  bytes[246] = 98;
  await assert.rejects(readMrp(bytes.slice(0, 261)), /名称/);
});

test('directory returned to SDK uses searchable slashes and stays inside the virtual volume', () => {
  const f = new MrpFiles({ version: 1, files: { a: [1] }, directories: ['dir'] });
  assert.ok(f.diskSpace.free >= 16 * 1024 * 1024);
  assert.equal(f.changeDirectory('dir'), 0);
  assert.equal(f.currentDirectory, 'C:/mythroad/dir/');
  assert.equal(f.resolve(f.currentDirectory + 'file'), 'dir/file');
  assert.throws(() => f.resolve(f.currentDirectory + '../x'), /越界/);
});

test('absent softkey text and bounded GBK conversion', async () => {
  const script = createMrScript(await MrpVM.create(await wasm));
  assert.deepEqual(await script.event('_textWidth', [null]), [0, 16]);
  assert.deepEqual(await script.event('_drawText', [null]), []);
  assert.deepEqual(await script.event('c2u', ['\xd6\xd0']), ['\x4e\x2d']);
  await assert.rejects(script.event('c2u', ['a'.repeat(65537)]), /编码/);
});

import { Heap } from '../src/core/mrp/heap';

test('UCS2GB supports SDK headers of both sizes without accepting arbitrary interior frees', async () => {
  const vm = await MrpVM.create(await wasm);
  const c = vm.cpu;
  vm.heap = new Heap(c, RAM_BASE + 4096, RAM_BASE + 8192);
  c.reg(13, RAM_BASE + 128);
  c.write(RAM_BASE, Uint8Array.of(0, 65, 0, 0));
  for (const prefix of [4, 8]) {
    [1207, RAM_BASE, 4, RAM_BASE + 16].forEach((v, i) => c.reg(i, v));
    assert.equal(await vm.api(0x98), 0);
    const address = c.u32(RAM_BASE + 16);
    assert.deepEqual([...c.read(address, 2)], [65, 0]);
    assert.throws(() => vm.free(address - 4, 1), /未知内存/);
    vm.free(address - prefix, c.u32(address - prefix) + 4);
    assert.equal(vm.heap.left, 4096);
    assert.throws(() => vm.free(address - prefix, 2 + prefix), /未知内存/);
  }
});

test('legacy screen metrics, timer, and bounded bitmap copy', async () => {
  const vm = await MrpVM.create(await wasm);
  vm.heap = new Heap(vm.cpu, RAM_BASE, RAM_BASE + 8192);
  vm.width = 176;
  vm.height = 220;
  vm.clock = 1234;
  const script = createMrScript(vm);
  const [info] = await script.event('GetSysInfo');
  assert.equal(info.get('scrw'), 176);
  assert.equal(info.get('scrh'), 220);
  assert.deepEqual(await script.event('_com', [1, 0]), [1234]);
  await script.event('_bmpNew', [0, 2, 2]);
  await script.event('_bmpNew', [1, 2, 2]);
  vm.cpu.u16(RAM_BASE, 0x1234);
  const copy = (x: number) => script.event('_bmpDraw', [1, 0, 0, 0, x, 0, 2, 2, 256, 0, 0, 256, 2]);
  await copy(0);
  assert.equal(vm.cpu.u16(RAM_BASE + 8), 0x1234);
  await assert.rejects(copy(1), /源越界/);
  await assert.rejects(script.event('_error', ['message']), /message/);
});

test('guest SDK can release a 24-byte prefix without freeing the 32-byte payload', async () => {
  const vm = await MrpVM.create(await wasm);
  const heap = new Heap(vm.cpu, RAM_BASE, RAM_BASE + 256);
  const p = heap.alloc(56, true);
  vm.cpu.u32(p + 24, 1234);
  assert.throws(() => heap.free(p + 24, 24), /未知内存/);
  heap.free(p, 24);
  heap.writeNative();
  assert.equal(heap.left, 224);
  assert.equal(vm.cpu.u32(p + 24), 1234);
  assert.throws(() => heap.free(p, 24), /未知内存/);
  assert.equal(heap.alloc(32, true), p + 56);
  heap.free(p + 24, 32);
  assert.throws(() => heap.free(p + 24, 32), /未知内存/);
  heap.free(p + 56, 32);
  assert.equal(heap.left, 256);
  assert.equal(createMrScript(vm).globals.get('_mr_param'), '');
});

test('MR language query selects Chinese and list scripts own their ugui namespace', async () => {
  const vm = await MrpVM.create(await wasm);
  vm.cpu.reg(0, 1206);
  assert.equal(await vm.api(0x94), 1000);
  vm.cpu.reg(0, 1218);
  assert.equal(await vm.api(0x94), 1001);
  const menu = createMrScript(vm).globals.get('ugui');
  assert.ok(menu instanceof Map);
  menu.set('Menu', 1);
  assert.equal(createMrScript(vm).globals.get('ugui').has('Menu'), false);
});

import { mrpScreen } from '../src/core/mrp/screen';
import { createRuntimeSettings } from '../src/platform/handset/settings';

test('MRP declares dimensions before inferring from a complete indexed cover', () => {
  const cover = new Uint8Array(240 * 400 + 7 + 126 * 2);
  cover.set([240, 0, 144, 1, 0, 126, 0]);
  const pkg = {width: 0, height: 0, files: new Map([['cover.png', cover]])};
  assert.deepEqual(mrpScreen(pkg), {width: 240, height: 400, source: 'cover.png'});
  assert.deepEqual(mrpScreen({...pkg, width: 176, height: 220}), {width: 176, height: 220, source: '包头'});
  pkg.files.set('cover.png', cover.slice(0, -1));
  assert.equal(mrpScreen(pkg), undefined);
  const settings = createRuntimeSettings();
  assert.equal(settings.getSnapshot().screen.resolution, 'auto');
  settings.update('screen', {resolution:'240x400'});
  assert.deepEqual(settings.getSnapshot().screen, {resolution:'240x400'});
});

test('oversize native clears cannot overwrite the next allocation', async () => {
  const vm = await MrpVM.create(await wasm);
  vm.framebuffer = RAM_BASE;
  vm.width = 240;
  vm.height = 320;
  const end = RAM_BASE + 240 * 320 * 2;
  vm.cpu.u32(end, 123);
  [RAM_BASE, 0, 240 * 400 * 2].forEach((v, i) => vm.cpu.reg(i, v));
  await assert.rejects(vm.api(0x38), /清屏/);
  assert.equal(vm.cpu.u32(end), 123);
});

test('resource tail trim must match the unrounded end of a live guest allocation', async () => {
  const vm = await MrpVM.create(await wasm);
  const heap = new Heap(vm.cpu, RAM_BASE, RAM_BASE + 16384);
  const base = heap.alloc(11421, true);
  const tail = base + 9376;
  assert.throws(() => heap.free(tail, 2044), /未知内存/);
  assert.throws(() => heap.free(tail, 2048), /未知内存/);
  assert.throws(() => heap.free(tail + 1, 2044), /未知内存/);
  heap.free(tail, 2045);
  assert.equal(heap.left, 16384 - 9376);
  assert.throws(() => heap.free(tail, 2045), /未知内存/);
  heap.free(base, 9376);
  const aligned = heap.alloc(2912, true);
  heap.free(aligned + 864, 2048);
  assert.equal(heap.left, 16384 - 864);
  heap.free(aligned, 864);
  const host = heap.alloc(11421);
  assert.throws(() => heap.free(host + 9376, 2045), /未知内存/);
});
