import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { RAM_BASE } from '../src/core/mrp/cpu';
import { MrpVM } from '../src/core/mrp/vm';
import { MrpDisplayList } from '../src/core/mrp/text-display';
import {app} from './mrp-fixture';
import {scriptGraphics} from '../src/core/mrp/script-graphics';
import type {ScriptContext} from '../src/core/mrp/script';
import {rgb565} from '../src/core/handset/raster';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));
test('clip source strips without crossing rows or shifting the visible pixels', async () => {
  const vm = await MrpVM.create(await wasm);
  vm.width = 3;
  vm.height = 2;
  vm.framebuffer = RAM_BASE + 128;
  vm.displayList = new MrpDisplayList(vm.cpu, vm.framebuffer, 3, 2);
  for (let i = 0; i < 6; i++) vm.cpu.u16(RAM_BASE + i * 2, i + 1);
  const pixels = () => Array.from({length:6}, (_, i) => vm.cpu.u16(vm.framebuffer + i * 2));
  vm.bitmap(RAM_BASE, 0, 0, 3, 2, 2, 0, -1, 0, 2);
  assert.deepEqual(pixels(), [0,1,2,0,3,4]);
  vm.bitmap(RAM_BASE, 0, 0, 3, 2, 2, 0, 0, 0, 2);
  assert.deepEqual(pixels(), [1,2,2,3,4,4]);
  assert.throws(() => vm.bitmap(0, 0, 0, 3, 2, 2, 0, 0, 0, 2));
  assert.throws(() => vm.bitmap(RAM_BASE, 0, 0, 3, 2, 2, 0, 2, 0, 2), /尺寸/);
});

async function graphics(platform:number){
  const vm=await MrpVM.create(await wasm);
  await vm.load(app(240,320,platform));
  const cpu=vm.cpu,api=scriptGraphics(vm);
  const row=(x:number,y:number,w:number)=>Array.from({length:w},(_,i)=>cpu.u16(vm.framebuffer+((y*vm.width+x+i)*2)));
  const read=(w:number,h:number)=>Array.from({length:h},(_,i)=>row(0,i,w)).flat();
  const words=(data:number[])=>{
    const bytes=new Uint8Array(data.length*2),v=new DataView(bytes.buffer);
    data.forEach((color,i)=>v.setUint16(i*2,color,cpu.littleEndian));
    return bytes;
  };
  const charges:number[]=[];
  const budget={spend(n:number){charges.push(n);}} as ScriptContext;
  const load=(id:number,w:number,data:number[])=>{
    const name='image'+id;
    vm.package.files.set(name,words(data));
    api.BitmapLoad.call(budget,id,name,0,0,w,data.length/w,w);
  };
  const show=(id:number)=>api.BitmapShow.call(budget,id,0,0);
  return {vm,cpu,api,row,read,words,charges,budget,load,show};
}

for(const platform of [1,2]){
  test('platform '+platform+' reverse and gray preserve transparent pixels and their background layers',async()=>{
    const {vm,cpu,row,words}=await graphics(platform);
    const p=vm.allocate(8);
    cpu.write(p,words([0xf800,0x07e0,0x001f,0xffff]));
    const draw=(rop:number)=>vm.bitmap(p,-1,0,4,1,rop,0x07e0,0,0,4);
    vm.rectangle(0,0,3,1,0x1234);
    draw(9);
    assert.deepEqual(row(0,0,3),[0x1234,0xffe0,0]);
    const [back,reverse]=vm.displayList.snapshot().slice(-2);
    assert.equal(back.kind,'rect');assert.equal(back.mask,undefined);
    assert.deepEqual([...reverse.rgba],[0,0,0,0,255,255,0,255,0,0,0,255]);
    draw(8);
    assert.deepEqual(row(0,0,3),[0x1234,rgb565(28,28,28),0xffff]);
    assert.equal(vm.displayList.snapshot().at(-1).rgba[3],0);
    draw(3);
    assert.deepEqual(row(0,0,3),[0xf81f,0xffe0,0]);
    assert.equal(vm.displayList.snapshot().length,1);
    cpu.write(p,words([0,0xf800,0x07e0,0x001f]));
    vm.bitmap(p,0,1,4,1,8,0xffff,0,0,4);
    assert.deepEqual(row(0,1,4),[0,...[77,150,28].map(y=>rgb565(y,y,y))]);
  });

  test('platform '+platform+' MR and native transforms agree on rotation, subregions, aliasing and negative clips',async()=>{
    const {vm,cpu,api,read,words,budget,load,show}=await graphics(platform);
    const src=[42,1,2,3,42,4,5,6,42,7,8,9],rotated=[7,4,1,8,5,2,9,6,3];
    load(1,4,src);
    api._bmpNew.call(budget,2,3,3);
    api._bmpDraw.call(budget,2,0,0,1,1,0,3,3,0,-256,256,0,2);
    show(2);assert.deepEqual(read(3,3),rotated);
    api._bmpDraw.call(budget,2,0,0,2,0,0,3,3,-256,0,0,256,2);
    show(2);assert.deepEqual(read(3,3),[1,4,7,2,5,8,3,6,9]);
    api._bmpDraw.call(budget,2,-1,-1,1,1,0,3,3,256,0,0,256,2);
    show(2);assert.deepEqual(read(3,3),[5,6,7,8,9,8,3,6,9]);
    const p=vm.allocate(src.length*2),s=vm.allocate(12),d=vm.allocate(12),m=vm.allocate(10);
    cpu.write(p,words(src));cpu.u32(s,p);cpu.write(s+4,words([4,3,1,0]));
    cpu.u32(d,vm.framebuffer);cpu.write(d+4,words([vm.width,vm.height,0,0]));
    cpu.write(m,words([0,-256,256,0,2]));
    vm.transformBitmap(s,d,3,3,m,42);
    assert.deepEqual(read(3,3),rotated);
    const record=vm.displayList.snapshot().at(-1);
    assert.deepEqual(record.transform,[0,1,-1,0,1.5,1.5]);
    assert.deepEqual(record.rect,[0,0,3,3]);
    cpu.u32(d,vm.framebuffer-2);
    assert.throws(()=>vm.transformBitmap(s,d,3,3,m,42),/缓冲区/);
  });

  test('platform '+platform+' script rotation retains full HD identity until a partial edit',async()=>{
    const {vm,api,budget,load,show,read}=await graphics(platform);
    const turn=()=>api._bmpDraw.call(budget,0,0,0,0,0,0,2,2,0,-256,256,0,2);
    load(0,2,[0xf800,0x001f,0x07e0,0xffff]);
    show(0);
    const first=vm.displayList.snapshot().at(-1);
    turn();
    api.BitmapShow.call(budget,0,-1,1,2);
    const next=vm.displayList.snapshot().at(-1);
    assert.deepEqual(next.rect,[0,1,1,2]);
    assert.deepEqual(next.transform,[0,1,-1,0,0,2]);
    assert.deepEqual(next.rgba,first.rgba);
    turn();turn();turn();
    show(0);
    assert.deepEqual(read(2,2),[0xf800,0x001f,0x07e0,0xffff]);
    assert.equal(vm.displayList.snapshot().at(-1).transform,undefined);
    turn();
    api._bmpDraw.call(budget,0,0,0,0,1,0,1,1,256,0,0,256,2);
    show(0);
    const edited=vm.displayList.snapshot().at(-1);
    assert.equal(edited.transform,undefined);
    assert.notDeepEqual(edited.rgba,first.rgba);
  });

  test('platform '+platform+' scripts scale around the region center and charge before writes',async()=>{
    const {api,budget,load,show,read,charges}=await graphics(platform);
    load(0,2,[1,2,3,4]);load(1,4,Array(16).fill(99));
    const scale=(ctx:ScriptContext,a=512,rop=6,sx=0,x=1)=>api._bmpDraw.call(ctx,1,x,1,0,sx,0,2,2,a,0,0,512,rop);
    const fail={spend(){throw Error('budget');}} as unknown as ScriptContext;
    assert.throws(()=>scale(fail),/budget/);
    assert.throws(()=>scale(budget,32768),/矩阵/);
    assert.throws(()=>scale(budget,1.5),/矩阵/);
    assert.throws(()=>scale(budget,512,9),/ROP/);
    assert.throws(()=>scale(budget,512,6,1),/源越界/);
    scale(budget,0);
    scale(budget,512,6,0,-8);
    assert.equal(charges.at(-1),10);
    show(1);assert.deepEqual(read(4,4),Array(16).fill(99));
    scale(budget);
    assert.equal(charges.at(-1),12);
    show(1);assert.deepEqual(read(4,4),[99,99,2,2,99,99,2,2,3,3,4,4,3,3,4,4]);
  });
}
