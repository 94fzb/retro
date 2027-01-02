// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {MrpFiles} from '../src/core/mrp/files';
import {MrpVM} from '../src/core/mrp/vm';
import {app} from './mrp-fixture';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

test('SDK bitmap 30 describes the actual RGB565 LCD',async()=>{
  for(const [w,h] of [[240,320],[176,220]]){
    const vm=await MrpVM.create(await wasm);
    await vm.load(app(w,h),{width:w,height:h,autoResolution:false});
    const c=vm.cpu,p=c.u32(vm.table+0x17c)+30*16;
    assert.deepEqual([c.u16(p),c.u16(p+2),c.u32(p+4),c.u32(p+8),c.u32(p+12)],
      [w,h,w*h*2,0,vm.framebuffer]);
  }
});

test('SDK workspace splice preserves the LCD allocation and rejects other host memory',async()=>{
  const vm=await MrpVM.create(await wasm);
  await vm.load(app());
  const a=vm.allocate(1,true),other=vm.allocate(64);
  vm.free(a);
  const {cpu:c,heap,framebuffer}=vm;
  const left=heap.left,owner=heap.allocations.get(framebuffer);
  const counter=c.u32(vm.table+0x1bc);
  function splice(p:number){
    c.u32(p,c.u32(a));c.u32(p+4,32);c.u32(a,p-heap.start);
    c.u32(counter,left+64);
  }
  splice(other);
  assert.throws(()=>vm.allocate(1,true),/覆盖宿主/);
  vm.syncHeap();
  splice(framebuffer);
  assert.equal(vm.allocate(1,true),a);
  assert.throws(()=>vm.allocate(16,true),/尺寸无效/);
  assert.throws(()=>vm.free(other),/临时借用/);
  assert.equal(vm.allocate(30,true),framebuffer);
  assert.equal(heap.left,left-8);
  assert.equal(heap.allocations.get(framebuffer),owner);
  assert.ok(heap.hostAllocations.has(framebuffer));
  assert.equal(heap.nativeRegions.length,0);
  c.u32(counter,heap.left);
  vm.free(a);
  assert.equal(heap.left,left);
});

test('startup cache batches strips, preserves snapshots and observes durable non-cache writes',async()=>{
  const snapshots:any[]=[];
  const files=new MrpFiles({},async data=>{snapshots.push(data);});
  await files.mkdir('cache');
  const h=await files.open('cache/sky.bmp',12);
  const save=await files.open('save',12);
  const before=snapshots.length;
  await files.write(h,Uint8Array.of(1,2),true);
  files.seek(h,4,0);
  await files.write(h,Uint8Array.of(3),true);
  files.seek(h,0,0);
  assert.deepEqual(files.read(h,5),Uint8Array.of(1,2,0,0,3));
  assert.deepEqual(snapshots.at(-1).files['cache/sky.bmp'],[]);
  assert.equal(snapshots.length,before);
  await files.flushCache();
  await files.flushCache();
  assert.equal(snapshots.length,before+1);
  files.seek(h,0,0);
  await files.write(h,Uint8Array.of(9),true);
  files.seek(h,8*1024*1024,0);
  assert.equal(await files.write(h,Uint8Array.of(9),true),-1);
  assert.equal(await files.write(save,Uint8Array.of(7),true),1);
  assert.equal(snapshots.length,before+2);
  assert.deepEqual(snapshots.at(-2).files['cache/sky.bmp'],[1,2,0,0,3]);
  assert.deepEqual(snapshots.at(-1).files['cache/sky.bmp'],[9,2,0,0,3]);
});
