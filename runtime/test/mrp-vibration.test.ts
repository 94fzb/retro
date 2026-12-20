// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {MrpVM} from '../src/core/mrp/vm';
import {HandsetVibration} from '../src/platform/handset/vibration';
import {app} from './mrp-fixture';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

test('browser vibration requires opt-in, foreground and a bounded single pulse',()=>{
  let now=10;
  const pulses:number[]=[];
  const page=Object.assign(new EventTarget(),{hidden:false});
  const device={vibrate:(ms:number|number[])=>{pulses.push(Number(ms));return true;}};
  const pad=new HandsetVibration(page,device,()=>now);
  assert.equal(pad.request(20),false);
  assert.equal(pad.enable(true),true);
  for(const ms of [1.5,-1,2001,NaN,Infinity])assert.equal(pad.request(ms),false);
  assert.equal(pad.request(2000),true);
  assert.equal(pad.request(1000),false);
  page.hidden=true;page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(pad.request(20),false);
  page.hidden=false;now+=101;
  assert.equal(pad.request(50),true);
  pad.pause(true);
  assert.equal(pad.request(20),false);
  now+=101;
  pad.pause(false);
  assert.equal(pad.request(30),true);
  pad.enable(false);
  assert.equal(pad.request(10),false);
  assert.deepEqual(pulses,[2000,0,50,0,30,0]);
  assert.equal(new HandsetVibration(page,{} as Navigator,()=>now).enable(true),false);
});

for(const platform of [1,2])test('MRP vibration is acknowledged, interruptible and byte-sized on platform '+platform,async()=>{
  const pulses:number[]=[];
  const vm=await MrpVM.create(await wasm,{vibrate:async(ms:number)=>{pulses.push(ms);return ms!==13;}});
  await vm.load(app(240,320,platform));
  const c=vm.cpu,flag=c.u32(vm.table+0x1ac);
  const start=(ms:number)=>{c.reg(0,ms);return vm.api(0xdc);};
  assert.equal(c.read(flag,1)[0],0);
  c.write(flag,Uint8Array.of(1));
  assert.equal(await start(10),-1);
  vm.setVibration(true);
  assert.deepEqual(c.read(flag,4),Uint8Array.of(1,0,0,0));
  for(const ms of [0,-1,2001,0x80000000])assert.equal(await start(ms),-1);
  assert.deepEqual(pulses,[]);
  assert.equal(await start(13),-1);
  assert.equal(await start(250),0);
  assert.equal(await vm.api(0xe0),0);
  assert.equal(await start(1000),0);
  await vm.pause();
  assert.equal(await start(10),-1);
  await vm.resume();
  c.write(flag,Uint8Array.of(0));
  assert.equal(await start(100),-1);
  vm.setVibration(true);
  assert.equal(await start(200),0);
  vm.setVibration(false);
  assert.equal(c.read(flag,1)[0],0);
  vm.setVibration(true);
  assert.equal(await start(400),0);
  vm.stop();
  assert.deepEqual(pulses,[13,250,0,1000,0,200,0,400,0]);
});

test('a late start acknowledgement after shutdown requests cancellation',async()=>{
  const pulses:number[]=[];
  const pending=Promise.withResolvers<boolean>();
  const vm=await MrpVM.create(await wasm,{vibrate:(ms:number)=>{pulses.push(ms);return ms?pending.promise:true;}});
  vm.setVibration(true);
  await vm.load(app());
  vm.cpu.reg(0,25);
  const result=vm.api(0xdc);
  vm.stop();pending.resolve(true);
  assert.equal(await result,-1);
  assert.deepEqual(pulses,[25,0]);
});
