// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {MrpVM} from '../src/core/mrp/vm';
import {MrpDisplayList} from '../src/core/mrp/text-display';
import {createMrScript} from '../src/core/mrp/script-host';
import {binaryBytes} from '../src/core/mrp/script';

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

function drawingApi(vm: MrpVM) {
  const c = vm.cpu;
  vm.table = vm.allocate(0x400);
  vm.displayList = new MrpDisplayList(c,vm.framebuffer,vm.width,vm.height);
  const cells = [vm.framebuffer,vm.width,vm.height,16].map(value=>vm.cell(value));
  cells.forEach((addr,i)=>c.u32(vm.table+0x16c+i*4,addr));
  const target = (addr: number,w=vm.width,h=vm.height,bits=16) =>
    [addr,w,h,bits].forEach((v,i)=>c.u32(cells[i],v));
  const call = (offset: number,...args: number[]) => {
    const sp = RAM_BASE+c.size-64;
    c.reg(13,sp);
    args.forEach((v,i)=>i<4 ? c.reg(i,v) : c.u32(sp+(i-4)*4,v));
    return vm.api(offset);
  };
  return {target,call};
}

test('SDK screen pointer redirects every primitive until an explicit LCD presentation', async () => {
  for(const big of [true,false]) {
    const vm = await setup();
    const c = vm.cpu;
    c.setBigEndian(big);
    const {target,call} = drawingApi(vm);
    const {out,call:plat} = screenApi(vm);
    assert.equal(await plat(1014,0,vm.width*vm.height*2+8,out),0);
    const addr = c.u32(out)+8;
    const source = vm.allocate(4);
    c.u16(source,0x1234);
    c.u16(source+2,0x5678);
    const text = vm.putString('X');
    vm.host.text = ()=>({width:1,height:1,rgba:Uint8Array.of(0,0,0,255)});
    target(addr,3,2);
    await call(0x1dc,0,0,0xf00d);
    await call(0x1dc,3,0,0x1234);
    await call(0x1e0,source,1,0,2,1,2,0,0,0,2);
    await call(0x1e8,1,1,5,2,255,0,0);
    await call(0x1ec,text,0,1,0,255,0,0);
    assert.deepEqual(Array.from({length:7},(_,i)=>c.u16(addr+i*2)),[0xf00d,0x1234,0x5678,0x07e0,0xf800,0xf800,0]);
    assert.equal(c.read(vm.framebuffer,vm.width*vm.height*2).some(Boolean),false);
    assert.deepEqual(vm.displayList.snapshot(),[]);
    target(addr);
    await call(0x74,addr,0,0,2,1);
    assert.equal(c.u16(vm.framebuffer),0xf00d);
    assert.equal(c.u16(vm.framebuffer+2),0x1234);
    assert.equal(c.u16(vm.framebuffer+4),0);
    target(vm.framebuffer);
    await call(0x1dc,2,0,0xaaaa);
    assert.equal(c.u16(vm.framebuffer+4),0xaaaa);
    assert.equal(c.u16(addr+4),0x5678);
  }
});

test('mr_drawBitmap positions packed strips on the LCD and clips the destination only', async () => {
  for (const big of [false,true]) {
    const vm = await setup();
    const c = vm.cpu;
    c.setBigEndian(big);
    const {target,call} = drawingApi(vm);
    const pixels = (x: number,y: number,length: number) =>
      Array.from({length},(_,i)=>c.u16(vm.framebuffer+2*(y*vm.width+x+i)));
    const offscreen = vm.allocate(12);
    target(offscreen,3,2);
    const source = RAM_BASE+c.size-12;
    const strip = [0xf800,0x07e0,0x001f,0x1234,0x4321,0xaaaa];
    strip.forEach((color,i)=>c.u16(source+i*2,color));
    await call(0x74,source,4,3,3,2);
    assert.deepEqual(pixels(3,3,5),[0,...strip.slice(0,3),0]);
    assert.deepEqual(pixels(3,4,5),[0,...strip.slice(3),0]);
    await call(0x74,source,-1,-1,3,2);
    assert.deepEqual(pixels(0,0,3),[0x4321,0xaaaa,0]);
    await call(0x74,source,vm.width-1,vm.height-1,3,2);
    assert.deepEqual(pixels(vm.width-2,vm.height-1,2),[0,0xf800]);
    assert.equal(c.read(offscreen,12).some(Boolean),false);
    const before = c.read(vm.framebuffer,vm.width*vm.height*2).slice();
    await call(0x74,vm.framebuffer,4,3,3,2);
    await call(0x74,source,vm.width,5,3,2);
    assert.deepEqual(c.read(vm.framebuffer,before.length),before);
  }
});

test('mr_drawBitmap rejects truncated sources before any clipped writes or presentation', async () => {
  const vm = await setup();
  const {call} = drawingApi(vm);
  const {call:plat,out} = screenApi(vm);
  assert.equal(await plat(1014,0,8,out),0);
  const end = RAM_BASE+vm.cpu.size;
  let frames = 0;
  vm.host.frame = ()=>frames++;
  for (const source of [0,end-6,vm.cpu.u32(out)+2,vm.framebuffer+vm.width*vm.height*2-6]) {
    await assert.rejects(call(0x74,source,vm.width-1,vm.height-1,2,2),/越界|缓冲区/);
  }
  await assert.rejects(call(0x74,end-6,-10,-10,2,2),/越界/);
  assert.equal(frames,0);
  assert.equal(vm.cpu.read(vm.framebuffer,vm.width*vm.height*2).some(Boolean),false);
});

test('screen geometry and output spans are checked before a drawing operation', async () => {
  const vm = await setup();
  const {target,call} = drawingApi(vm);
  const {out,call:plat} = screenApi(vm);
  assert.equal(await plat(1014,0,16,out),0);
  for (const [addr,w,h,bits] of [
    [vm.framebuffer,0,1,16],[vm.framebuffer,641,1,16],[vm.framebuffer,1,1,32],
    [vm.framebuffer+2,vm.width,vm.height,16],[vm.cpu.u32(out)+2,2,4,16],
    [0,1,1,16],[RAM_BASE+vm.cpu.size-1,1,1,16],
  ]) {
    target(addr,w,h,bits);
    await assert.rejects(call(0x1dc,0,0,0xff),/绘图|越界/);
  }
  assert.equal(vm.cpu.u16(vm.framebuffer),0);
});

test('the ARM word view survives a buffer change with the same endian and range checks', async () => {
  const {cpu} = await setup();
  cpu.setBigEndian(true);
  cpu.u32(RAM_BASE+1,0x12345678);
  cpu.exports.memory.grow(0);
  assert.equal(cpu.u16(RAM_BASE+1),0x1234);
  cpu.u16(RAM_BASE+3,0xabcd);
  cpu.setBigEndian(false);
  assert.equal(cpu.u32(RAM_BASE+1),0xcdab3412);
  assert.throws(()=>cpu.u16(RAM_BASE-1),/越界/);
  assert.throws(()=>cpu.u32(RAM_BASE+cpu.size-3),/越界/);
});

test('platform screen memory is zeroed, exclusive and separate from the LCD on both ARM byte orders', async () => {
  for (const big of [false,true]) {
    const vm = await setup(2*1024*1024);
    const c = vm.cpu;
    c.setBigEndian(big);
    const {out,call} = screenApi(vm);
    const before = vm.heap.left;
    c.fill(out,255,12);
    c.u32(vm.framebuffer,42);
    const frame = vm.width * vm.height * 2;
    assert.equal(await call(1014,0,frame,out,out+4,out+8),0);
    const p = c.u32(out);
    assert.ok(p && p !== vm.framebuffer);
    assert.equal(c.u32(out+4),frame);
    assert.equal(c.u32(out+8),0);
    c.fill(p,17,frame);
    assert.equal(await call(1014,0,frame,out),0);
    const q = c.u32(out);
    assert.notEqual(p,q);
    assert.equal(c.u32(q),0);
    assert.equal(c.u32(vm.framebuffer),42);
    assert.throws(()=>vm.free(p,frame),/临时屏幕/);
    assert.throws(()=>vm.realloc(q,16),/临时屏幕/);
    for (const ptr of [0,p+4,vm.framebuffer]) assert.equal(await call(1015,ptr,4),-1);
    assert.equal(await call(1015,p,1),-1);
    assert.equal(await call(1014,0,1,out,out+4),0);
    assert.equal(c.u32(out),0);
    assert.equal(c.u32(out+4),0);
    assert.equal(await call(1015,p,0),0);
    assert.equal(await call(1015,p,4),-1);
    assert.equal(await call(1015,q,4),0);
    assert.equal(vm.heap.left,before);
    assert.equal(await call(1014,0,2*frame,out),0);
    assert.equal(c.read(c.u32(out),2*frame).some(Boolean),false);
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
  for (const n of [0,0xffffffff]) assert.equal(await call(1014,0,n,out),-1);
  for (const n of [65536,1024*1024+1]) {
    vm.cpu.u32(out,0xffffffff);
    assert.equal(await call(1014,0,n,out),0);
    assert.equal(vm.cpu.u32(out),0);
  }
  assert.equal(vm.heap.left,before);
  const pointers = [];
  for(let i=0;i<16;i++) {
    assert.equal(await call(1014,0,32,out),0);
    pointers.push(vm.cpu.u32(out));
  }
  assert.equal(await call(1014,0,32,out),0);
  assert.equal(vm.cpu.u32(out),0);
  for (const ptr of pointers) assert.equal(await call(1015,ptr,4),0);
  assert.equal(vm.heap.left,before);
});

test('platform cache and secondary LCD have distinct owners and release rules', async () => {
  const vm = await setup();
  const {call,out} = screenApi(vm);
  const frame = vm.width * vm.height * 2;
  const before = vm.heap.left;
  assert.equal(await call(1001,0,0,out,out+4),0);
  const second = vm.cpu.u32(out);
  assert.ok(second && second !== vm.framebuffer);
  assert.equal(vm.cpu.u32(out+4),frame);
  assert.equal(await call(1001,0,0,out,out+4),-1);
  assert.equal(vm.cpu.u32(out),0);
  assert.equal(await call(1012,0,1024,out),0);
  const cache = vm.cpu.u32(out);
  assert.ok(cache && cache !== second);
  assert.equal(await call(1014,0,2*frame,out),0);
  const extra = vm.cpu.u32(out);
  assert.ok(extra && extra !== cache && extra !== second);
  assert.equal(await call(1013,extra,0),-1);
  assert.equal(await call(1015,cache,0),-1);
  assert.equal(await call(1015,second,0),-1);
  assert.equal(await call(1002,second,frame-1),-1);
  assert.equal(await call(1002,second,frame),0);
  assert.equal(await call(1013,cache,0),0);
  assert.equal(await call(1015,extra,0),0);
  assert.equal(vm.heap.left,before);
});

test('ARM and script queries agree on packed font metrics, glyph cells and touch support', async () => {
  for (const big of [true,false]) {
    const vm = await setup();
    const c = vm.cpu;
    c.setBigEndian(big);
    const {call:api} = drawingApi(vm);
    const {call,out} = screenApi(vm);
    vm.host.text = ()=>({width:1,height:1,rgba:Uint8Array.of(0,0,0,0)});
    c.fill(out,255,12);
    assert.equal(await call(1201,0,0,out,out+4,out+8),0);
    const pointer = c.u32(out);
    assert.equal(c.u32(pointer),0x10081010);
    assert.equal(c.u32(out+4),4);
    assert.equal(c.u32(out+8),0);
    const left = vm.heap.left;
    c.u32(pointer,0);
    assert.equal(await call(1201,0,0,out),0);
    assert.equal(vm.heap.left,left);
    assert.equal(c.u32(out),pointer);
    assert.equal(c.u32(pointer),0x10081010);
    const {globals} = createMrScript(vm);
    const [bytes,status] = globals.get('_platEx')(1201);
    assert.equal(status,0);
    assert.deepEqual(binaryBytes(bytes),c.read(pointer,4));
    assert.deepEqual(globals.get('string').get('unpack')('I',bytes),[0x10081010]);
    const fields = globals.get('sys').get('info')();
    for (const [language,char] of [['Chinese','中'],['English','A']]) {
      await api(0x78,char.charCodeAt(0),0,out,out+4);
      assert.equal(c.u32(out),fields.get(language+'Width'));
      assert.equal(c.u32(out+4),fields.get(language+'High'));
    }
    for (const [code,expected] of [[1205,1001],[1206,1000],[1218,1001],[65535,-1]]) {
      assert.equal(await api(0x94,code,0),expected);
      assert.equal(globals.get('_plat')(code),expected);
    }
  }
});

test('invalid metric requests leave the result fields and memory budget intact', async () => {
  const vm = await setup();
  const {call,out} = screenApi(vm);
  const left = vm.heap.left;
  vm.cpu.fill(out,255,12);
  assert.equal(await call(1201,out,0,out),-1);
  assert.equal(await call(1201,0,2,out),-1);
  assert.equal(await call(1201,0,0,0),-1);
  assert.equal(await call(1201,0,0,out,out+2),-1);
  await assert.rejects(call(1201,0,0,out,out+4,RAM_BASE+vm.cpu.size-2),/越界/);
  assert.equal(vm.cpu.read(out,12).every(b=>b===255),true);
  assert.equal(vm.heap.left,left);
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

test('guest free leaves prefixed scratch records under platform and stack ownership',async()=>{
  const vm=await setup(),cpu=vm.cpu,{out,call}=screenApi(vm);
  const release=(p:number,n:number)=>{cpu.reg(0,p);cpu.reg(1,n);return vm.api(4);};
  assert.equal(await call(1014,0,32,out),0);
  const base=cpu.u32(out),left=vm.heap.left;
  assert.equal(await release(base+8,4),0);
  await assert.rejects(release(base+8,8),/未知内存/);
  cpu.u32(base+8,1);
  await assert.rejects(release(base+8,4),/未知内存/);
  await assert.rejects(release(base,4),/平台接口/);
  assert.equal(vm.heap.left,left);
  assert.equal(await call(1015,base,0),0);
  const top=RAM_BASE+cpu.size-256,p=top-144;
  cpu.reg(13,p-8);
  cpu.u32(p,127);
  await assert.rejects(release(p,131),/未知内存/);
  cpu.busy=true;
  assert.equal(await release(p,131),0);
  await assert.rejects(release(p,130),/未知内存/);
  cpu.u32(p,144);
  await assert.rejects(release(p,148),/未知内存/);
  await assert.rejects(release(p-16,4),/未知内存/);
  assert.equal(cpu.u32(p),144);
});
