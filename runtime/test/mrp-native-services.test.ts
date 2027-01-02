// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test,{type TestContext} from 'node:test';
import {ArmServices} from '../src/core/handset/arm-services';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {MrpDisplayList} from '../src/core/mrp/text-display';
import {MrpVM} from '../src/core/mrp/vm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const entry=RAM_BASE+0x4000,screen=RAM_BASE+0x5000,other=RAM_BASE+0x6000;
const copy=0x0c,move=0x10,point=0x1dc;
const bxR3=0xe12fff13;
const loop=[0xe1a0400e,0xe1a0e00f,bxR3,0xe2522001,0x1afffffb,0xe12fff14];
// Save LR in r4, call *r3, decrement r2, repeat until zero and return via r4.

async function setup(t:TestContext,big=false){
  const vm=await MrpVM.create(await wasm),c=vm.cpu;
  c.setBigEndian(big);
  vm.width=8;vm.height=4;vm.table=RAM_BASE+0x1000;vm.framebuffer=screen;
  vm.displayList=new MrpDisplayList(c,screen,vm.width,vm.height);
  const cells=RAM_BASE+0x2000;
  [screen,vm.width,vm.height,16].forEach((value,i)=>{
    c.u32(vm.table+0x16c+i*4,cells+i*4);c.u32(cells+i*4,value);
  });
  // Prove the optimized path actually ran, rather than testing two fallbacks.
  const run=ArmServices.prototype.run;
  let native=0;
  t.mock.method(ArmServices.prototype,'run',function(this:ArmServices,...args:Parameters<typeof run>){
    const result=run.apply(this,args);
    native+=this.count;
    return result;
  });
  function program(words:number[]){words.forEach((word,i)=>c.u32(entry+i*4,word));}
  program([bxR3]);
  const call=(offset:number,a:number,b:number,n:number)=>vm.invoke(entry,[a,b,n,TRAP_BASE+offset]);
  return {vm,c,cells,program,call,native:()=>native};
}

test('MRP short copies overlap, mark identical pixels dirty and fall back for long or invalid spans',async t=>{
  const {c,call,native,vm}=await setup(t);
  const expected=Uint8Array.from({length:64},(_,i)=>i);
  c.write(screen,expected);c.dirtyPixels.fill(0);
  assert.equal(await call(copy,screen+1,screen,32),screen+1);
  assert.deepEqual(c.read(screen,64),expected.copyWithin(1,0,32));
  assert.deepEqual(c.dirtyPixels,new Uint8Array(32).fill(1,0,17));
  c.dirtyPixels.fill(0);
  await call(move,screen+3,screen+3,2);
  assert.deepEqual(c.dirtyPixels,new Uint8Array(32).fill(1,1,3));
  assert.equal(await call(copy,0,0,0),0);
  assert.equal(native(),3);
  await call(move,screen,screen+1,33);
  assert.deepEqual(c.read(screen,64),expected.copyWithin(0,1,34));
  await assert.rejects(call(move,screen,0,1),/内存越界/);
  assert.equal(native(),3);
  assert.deepEqual(vm.recent,['0xc','0x10','0xc','0x10','0x10']);
});

test('MRP point reads live screen cells between traps and validates redirected surfaces',async t=>{
  const {c,cells,program,call,native}=await setup(t);
  // Draw, store a new screen pointer through the guest cell, draw again.
  program([0xe1a0800e,0xe1a0e00f,bxR3,0xe5845000,0xe1a0e00f,bxR3,0xe12fff18]);
  c.reg(4,cells);c.reg(5,other);
  await call(point,0,1,0x100beef);
  assert.equal(native(),1);
  assert.equal(c.u16(screen+16),0xbeef);
  assert.equal(c.u16(other+16),0xbeef);
  assert.deepEqual(c.dirtyPixels,new Uint8Array(32).fill(1,8,9));
  program([bxR3]);
  c.u32(cells,screen);c.u32(cells+12,8);
  await assert.rejects(call(point,0,1,0),/色深无效/);
  c.u32(cells+12,16);
  await call(point,0xffff,1,0); // -1 is clipped
  assert.equal(native(),2);
  assert.equal(c.u16(screen+16),0xbeef);
});

test('MRP pending glyph is finalized before another SDK write',async t=>{
  const {vm,c,call,native}=await setup(t);
  vm.displayList.trackGlyph('A',Uint8Array.of(1),1,1,1);
  c.u16(screen,0x1234);
  await call(point,2,0,1);
  assert.equal(native(),0);
  assert.equal(vm.displayList.snapshot()[0]?.text,'A');
  await call(point,3,0,2);
  assert.equal(native(),1);
});

test('MRP overridden handlers and arbitrary CPU hosts retain every callback',async t=>{
  const {vm,c,call,native}=await setup(t);
  const spy=t.mock.method(vm,'api');
  await call(point,0,0,1);
  assert.equal(spy.mock.callCount(),1);
  spy.mock.restore();
  const pixel=t.mock.method(vm,'point');
  await call(point,0,0,2);
  assert.equal(pixel.mock.callCount(),1);
  assert.equal(await c.call(entry,[0,0,2,TRAP_BASE+point],id=>{
    assert.equal(id,point/4);
    return 42;
  }),42);
  assert.equal(native(),0);
});

test('MRP big-endian machines keep host pixel byte order',async t=>{
  const {c,call,native}=await setup(t,true);
  await call(point,0,0,0x1234);
  assert.deepEqual(c.read(screen,2),Uint8Array.of(0x12,0x34));
  assert.equal(native(),0);
});

test('MRP batched calls retain the last eight traces and yield on crossing sixteen callbacks',async t=>{
  const {vm,program,call,native}=await setup(t);
  program(loop);
  let now=0,yields=0;
  t.mock.method(performance,'now',()=>now+=10);
  t.mock.method(globalThis,'setTimeout',(callback:()=>void)=>{
    yields++;queueMicrotask(callback);
  });
  assert.equal(await call(point,0,0,16),0);
  assert.equal(yields,1);
  assert.equal(native(),16);
  assert.deepEqual(vm.recent,Array(8).fill('0x1dc'));
});

test('MRP native work interrupts consecutive clock polling',async t=>{
  const {c,program,call,native}=await setup(t);
  c.reg(5,TRAP_BASE+point);
  // 127 clocks, one point, then 127 clocks. Neither run reaches the
  // 128 consecutive reads required to request a clock-only delay.
  program([...loop.slice(0,-1),0xe1a0e00f,0xe12fff15,0xe3a0207f,...loop.slice(1)]);
  const waits:number[]=[];
  t.mock.method(globalThis,'setTimeout',(callback:()=>void,ms:number)=>{
    if(ms)waits.push(ms);
    queueMicrotask(callback);
  });
  await call(0x84,0,0,127);
  assert.equal(native(),1);
  assert.deepEqual(waits,[]);
});

test('MRP native point runs stop on the exact eighth-cost call boundary',async t=>{
  const {c,program,call,native}=await setup(t);
  program(loop);
  await assert.rejects(call(point,0,0,800000),/接口开销100000/);
  assert.ok(native()>700000);
  assert.equal(c.reg(2),1); // No decrement following the final charged trap.
  assert.equal(c.u16(screen),1);
});
