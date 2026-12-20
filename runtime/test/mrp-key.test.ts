// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {createMrScript} from '../src/core/mrp/script-host';
import {MrpVM} from '../src/core/mrp/vm';
import {MrpDisplayList} from '../src/core/mrp/text-display';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

async function setup() {
  let now=0;
  const vm = await MrpVM.create(await wasm,{
    now:()=>now, text:()=>({width:1,height:1,rgba:new Uint8Array(4)}),
  });
  vm.statePointer=RAM_BASE;
  vm.cpu.u32(vm.statePointer,1);
  vm.width=240;vm.height=320;
  vm.framebuffer=RAM_BASE+1024;
  vm.displayList=new MrpDisplayList(vm.cpu,vm.framebuffer,vm.width,vm.height);
  vm.script=createMrScript(vm);
  const events: string[]=[];
  const api = (offset:number,...args:number[]) => {
    vm.cpu.reg(13,RAM_BASE+32);
    for(let i=0;i<4;i++)vm.cpu.reg(i,args[i]??0);
    vm.cpu.u32(RAM_BASE+32,args[4]??0);
    return vm.api(offset);
  };
  vm.script.globals.set('dealevent',(event:number,key:number)=>{events.push(event+'/'+key);});
  vm.script.globals.set('dealtimer',async()=>{
    events.push('frame');
    await api(0x74,vm.framebuffer,0,0,240,320);
    await api(0x7c,66);
  });
  vm.script.globals.set('suspend',()=>{events.push('pause');});
  const frame = async(ms=66)=>{now+=ms;await vm.tick();};
  const start = async()=>{vm.timerDue=0;await frame(0);events.length=0;};
  const tap = async(key:number)=>{await vm.key(key,true);await vm.key(key,false);};
  return {vm,frame,events,start,tap,api};
}

test('a tap between animation ticks is sampled once, a long hold keeps its real duration',async()=>{
  const {vm,frame,events,start,tap}=await setup();
  await start();
  await tap(18);
  await frame(65);
  assert.deepEqual(events,['0/18']);
  await frame(1);
  await vm.key(6,true);
  await frame();
  await frame();
  await vm.key(6,false);
  assert.deepEqual(events,['0/18','frame','1/18','0/6','frame','frame','1/6']);
});

test('non-frame events, slow or cancelled timers and repeated taps preserve input order',async()=>{
  const {vm,frame,events,start,tap}=await setup();
  await tap(17);
  assert.deepEqual(events,['0/17','1/17']);
  await start();
  await tap(5);
  await tap(5);
  await frame();
  assert.deepEqual(events,['0/5','1/5','0/5','frame','1/5']);
  events.length=0;
  await tap(20);
  vm.timerDue=null;
  await frame(1);
  vm.timerDue=vm.clock+400;
  await tap(17);
  assert.deepEqual(events,['0/20','1/20','0/17','1/17']);
});

test('a queued release cannot accept a newly opened dialog and pause drains held keys',async()=>{
  const {vm,frame,events,start,tap,api}=await setup();
  await start();
  await tap(17);
  const id=await api(0x114,0,0,1);
  await frame();
  assert.deepEqual(events,['0/17','frame','1/17']);
  await tap(18);
  assert.equal(events.at(-1),'6/1');
  await api(0x118,id);
  await vm.key(12,true);
  await vm.pause();
  assert.deepEqual(events.slice(-3),['0/12','1/12','pause']);
});

test('an app stop never delivers queued releases to the next application',async()=>{
  const {vm,frame,events,start,tap}=await setup();
  await start();
  await tap(17);
  vm.stop();
  await frame();
  assert.deepEqual(events,['0/17']);
});
