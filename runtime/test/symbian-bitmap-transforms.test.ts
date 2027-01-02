import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {BitmapTransforms} from '../src/core/symbian/bitmap-transforms';
import {Descriptors} from '../src/core/symbian/descriptors';
import {ImageConversion} from '../src/core/symbian/image-conversion';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const src=RAM_BASE+256,dst=src+32,status=dst+32,size=status+16;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const scheduler=new ActiveScheduler(cpu,async()=>0);
  let heap=RAM_BASE+2048;
  const alloc=(n:number)=>{const ptr=heap;heap+=n;return ptr;};
  const freed:number[]=[];
  const free=(ptr:number)=>{freed.push(ptr);};
  const leave=(err:number):never=>{throw Error('Leave '+err);};
  const virtual=(library:string,ordinal:number)=>TRAP_BASE+4*ordinal;
  const bitmaps=new Bitmaps(cpu,alloc);
  const images=new ImageConversion(cpu,new Descriptors(cpu),{session:()=>0,readResource:()=>-1},
    bitmaps,alloc,free,virtual,leave);
  const transforms=new BitmapTransforms(cpu,bitmaps,images,alloc,free,virtual,leave);
  const call=(n:number,...args:number[])=>{
    cpu.reg(13,size+32);
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.u32(cpu.reg(13),args[4]??0);
    return transforms.call(n,scheduler);
  };
  for(const ptr of [src,dst]){cpu.reg(0,ptr);bitmaps.call('fbscli.dll',31);}
  const input=bitmaps.createSurface(src,3,2,12);
  if(typeof input==='number')assert.fail();
  for(let i=0;i<6;i++)input.write(i%3,Math.floor(i/3),0x80000001+i);
  bitmaps.createSurface(dst,4,4,12);
  const samples=(ptr:number)=>{
    const bitmap=bitmaps.bitmapSource(ptr)!;
    return Array.from({length:bitmap.width*bitmap.height},(_,i)=>
      bitmap.read(i%bitmap.width,Math.floor(i/bitmap.width))&255);
  };
  const wait=()=>images.wait(scheduler,status);
  const result=()=>cpu.u32(status)|0;
  return {cpu,scheduler,bitmaps,transforms,call,freed,samples,wait,result};
}

test('CBitmapScaler preserves aspect, supports immediate wait and asynchronous in-place Scale',async()=>{
  const {cpu,scheduler,call,bitmaps,wait,result,samples,freed}=await setup();
  const scaler=call(2)!;
  assert.equal(cpu.u32(cpu.u32(scaler)+4),TRAP_BASE+6*4);
  assert.equal(call(1,scaler,123),-5);
  assert.equal(call(4,scaler,status,src,dst,1),0);
  assert.equal(cpu.u32(status),0x80000001);
  assert.equal(await wait(),true);
  assert.equal(result(),0);
  assert.equal(bitmaps.bitmapSource(dst)!.height,3);
  cpu.u32(size,6);cpu.u32(size+4,1);
  call(3,scaler,status,src,size,0);
  cpu.u32(size,1);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.equal(result(),0);
  assert.deepEqual(samples(src),[1,1,2,2,3,3]);
  assert.equal(bitmaps.bitmapSource(src)!.read(2,0)>>>24,128);
  call(6,scaler);
  assert.deepEqual(freed,[scaler]);
});

test('CBitmapRotator rotates and mirrors all five angle values, supporting either target',async()=>{
  const {call,wait,result,samples,bitmaps}=await setup();
  const rotator=call(9)!;
  const expected=[[4,1,5,2,6,3],[6,5,4,3,2,1],[3,6,2,5,1,4],[4,5,6,1,2,3],[3,2,1,6,5,4]];
  for(const [angle,pixels] of expected.entries()){
    assert.equal(call(12,rotator,status,src,dst,angle),0);
    assert.equal(await wait(),true);
    assert.equal(result(),0);
    assert.deepEqual(samples(dst),pixels);
  }
  call(11,rotator,status,src,0);
  await wait();
  assert.equal(bitmaps.bitmapSource(src)!.width,2);
  assert.deepEqual(samples(src),expected[0]);
  call(11,rotator,status,src,22);
  await wait();
  assert.equal(result(),-6);
  assert.deepEqual(samples(src),expected[0]);
});

test('Transforms reject stale targets and duplicate statuses, cancel safely and free thread-local objects',async()=>{
  const {cpu,scheduler,bitmaps,transforms,call,wait,result,freed}=await setup();
  const scaler=call(2)!,rotator=call(9)!;
  call(4,scaler,status,src,dst);
  assert.throws(()=>call(11,rotator,status,src,2),/重复使用/);
  call(5,scaler);
  assert.equal(result(),-3);
  assert.equal(await wait(),false);
  call(12,rotator,status,src,dst,1);
  bitmaps.createSurface(dst,3,2,7);
  await wait();
  assert.equal(result(),-8);
  call(11,rotator,status,src,0);
  transforms.closeThread(scheduler);
  assert.deepEqual(freed,[scaler,rotator]);
  assert.equal(cpu.u32(status),0x80000001);
  assert.equal((await scheduler.runSlice()).callbacks,0);
});
