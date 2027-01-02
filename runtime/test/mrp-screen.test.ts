// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {MrpScreenProbe} from '../src/core/mrp/screen';
import {MrpVM} from '../src/core/mrp/vm';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {app} from './mrp-fixture';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));
const small = 176 * 220 * 2, large = 240 * 320 * 2;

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

test('RGB565 strips gate the first presentation check but cannot select a height alone',async()=>{
  const {mrpStripWidths,MrpStartupScreen}=await import('../src/core/mrp/screen');
  const files=new Map([['toolbar.bmp',new Uint8Array(176*15*2)]]);
  assert.equal(mrpStripWidths(files,240).size,0);
  files.set('copy.bmp',new Uint8Array(176*15*2));
  assert.equal(mrpStripWidths(files,240).size,0);
  files.set('panel.BMP',new Uint8Array(176*30*2));
  const widths=mrpStripWidths(files,240);
  assert.ok(widths.has(176));
  assert.ok(!mrpStripWidths(files,176).has(176));
  const probe=new MrpStartupScreen(widths,320);
  probe.fill(0,0,176,220);
  assert.equal(probe.present(0,0,176,220),undefined);
  probe.fill(0,0,176,220);
  assert.equal(probe.present(0,153,176,70),undefined);
  assert.equal(probe.present(0,0,176,208),undefined);
  assert.deepEqual(probe.present(0,0,176,220),{width:176,height:220});
  probe.fill(0,0,240,320);
  assert.equal(probe.present(0,0,176,220),undefined);
});

test('three matching SDK fills select the LCD and preserve pixels across the stride change',async()=>{
  const {vm,call,last}=await launch();
  const refresh=()=>call(0x74,vm.framebuffer,0,0,176,220);
  const fill=()=>call(0x1e8,0,0,176,220,0,0,0);
  for(let i=0;i<4;i++){
    await call(0x1e8,0,0,240,320,0,0,0);
    await fill();
    await refresh();
  }
  await fill();
  await refresh();
  await refresh();
  for(let i=0;i<3;i++){
    assert.equal(vm.width,240);
    await fill();
    await call(0x1dc,175,219,0xf800);
    await refresh();
  }
  assert.deepEqual([last().width,last().height],[176,220]);
  assert.deepEqual([...last().rgba.slice(-4)],[255,0,0,255]);
});

test('manual screen dimensions override recurring SDK rectangles',async()=>{
  const {vm,call}=await launch(app(),{width:240,height:320,autoResolution:false});
  for(let i=0;i<4;i++){
    await call(0x1e8,0,0,176,220,0,0,0);
    await call(0x74,vm.framebuffer,0,0,176,220);
  }
  assert.equal(vm.width,240);
});

test('a smaller submitted LCD can retain the device pitch and recover the full screen',async()=>{
  const {vm,call,last}=await launch();
  const sprite=vm.allocate(128*128*2);
  for(let i=0;i<3;i++){
    await call(0x1e8,0,0,240,320,0,0,0);
    await call(0x1e0,sprite,24,46,128,128,2,0,0,0,128);
    await call(0x1dc,175,219,0xf800);
    await call(0x74,vm.framebuffer,0,0,176,220);
  }
  assert.equal(vm.width,240);
  assert.equal(vm.cpu.u16(vm.framebuffer+2*(219*240+175)),0xf800);
  assert.deepEqual([last().width,last().height],[176,220]);
  assert.deepEqual([...last().rgba.slice(-4)],[255,0,0,255]);
  await call(0x1e8,0,0,240,320,0,0,0);
  await call(0x74,vm.framebuffer,0,0,240,320);
  assert.deepEqual([last().width,last().height],[240,320]);
});

test('empty updates cannot translate arbitrary sprites or subsequent valid frames',()=>{
  const p=new MrpScreenProbe(240,320);
  for(let i=0;i<3;i++)p.present(0,0,0,0);
  p.fill(0,0,240,320);
  p.bitmap(-32,-32,64,64);
  assert.equal(p.centeredOrigin,false);
  p.bitmap(-120,-200,240,400);
  assert.equal(p.centeredOrigin,true);
  p.present(0,0,240,320);
  p.fill(0,0,240,320);
  p.bitmap(-120,-200,240,400);
  assert.equal(p.centeredOrigin,false);
});

test('compact landscape glyph cells and platform metrics agree without changing portrait fonts',async()=>{
  const {mrpDisplayMetrics,mrpFontMetrics,mrpGlyphWidth}=await import('../src/core/mrp/display-metrics');
  const compact=mrpDisplayMetrics(220,176);
  assert.deepEqual([...mrpFontMetrics(true,compact)],[12,12,6,12]);
  assert.equal(mrpGlyphWidth(65,compact),6);
  assert.equal(mrpGlyphWidth(0x4e00,compact),12);
  assert.deepEqual([...mrpFontMetrics(true,mrpDisplayMetrics(176,220))],[16,16,8,16]);
});

test('script refresh matches a complete fill, keeps pitch and restores a full page',async()=>{
  const {vm,last}=await launch();
  vm.rectangle(0,0,176,220,0);
  vm.presentScript(0,20,176,200);
  assert.equal(last().width,240);
  vm.presentScript(0,0,176,220);
  assert.equal(last().width,240);
  vm.rectangle(0,0,176,220,0);
  vm.point(175,219,0xf800);
  vm.presentScript(0,0,176,220);
  assert.deepEqual([vm.width,last().width,last().height],[240,176,220]);
  assert.deepEqual([...last().rgba.slice(-4)],[255,0,0,255]);
  vm.rectangle(0,0,240,320,0);
  vm.presentScript(0,0,240,320);
  assert.equal(last().width,240);
});

test('centered text corroborates a smaller submission only when no other artwork lies outside',()=>{
  const p=new MrpScreenProbe(240,320);
  const records=[{kind:'rect',rect:[0,0,240,320]},...Array.from({length:7},(_,i)=>({kind:'text',rect:[32+16*i,102,16,16]}))];
  for(let i=0;i<4;i++){
    p.fill(0,0,240,320);
    assert.equal(p.present(0,0,176,220,[...records,{kind:'text',rect:[8,290,32,16]}]),undefined);
  }
  for(let i=0;i<3;i++){
    p.fill(0,0,240,320);
    assert.equal(p.present(0,0,176,220,records)?.keepStride,i===2?true:undefined);
  }
});
