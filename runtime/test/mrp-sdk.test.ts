// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {MrpFiles} from '../src/core/mrp/files';
import {MrpVM} from '../src/core/mrp/vm';
import {createMrScript} from '../src/core/mrp/script-host';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const saved={version:1,directories:[],files:{old:[1,2,3,4]}};

test('writable RECREATE truncates existing files and creates missing ones',async()=>{
  const f=new MrpFiles(saved);
  const id=await f.open('OLD',2|16);
  assert.ok(id);
  assert.equal(f.length('old'),0);
  assert.equal(await f.write(id,Uint8Array.of(9)),1);
  assert.deepEqual(f.data.files.old,[9]);
  assert.ok(await f.open('new',4|16));
  assert.equal(f.length('new'),0);
});

test('read-only, mounted, busy and failed opens do not truncate saves',async()=>{
  const f=new MrpFiles(saved,()=>{throw Error('storage unavailable');});
  const reader=await f.open('old',1|16);
  assert.ok(reader);
  assert.equal(await f.open('old',2|16),0);
  f.close(reader);
  assert.equal(await f.open('old',2|16),0);
  assert.equal(f.length('old'),4);
  f.mount('app.mrp',Uint8Array.of(7));
  assert.equal(await f.open('APP.MRP',4|16),0);
  assert.equal(f.length('app.mrp'),1);
});

test('SDK dialog and text slots have separate lifecycles and refresh signatures',async()=>{
  const vm=await MrpVM.create(await wasm,{text:()=>({width:1,height:1,rgba:new Uint8Array(4)})});
  vm.statePointer=RAM_BASE;
  vm.width=240;vm.height=320;
  vm.script=createMrScript(vm);
  const seen:unknown[]=[];
  vm.script.globals.set('dealevent',(...args:unknown[])=>seen.push(args));
  const api=(offset:number,...args:number[])=>{
    for(let i=0;i<4;i++)vm.cpu.reg(i,args[i]??0);
    return vm.api(offset);
  };
  const id=await api(0x114,0,0,100);
  assert.ok(id>0);
  await vm.event(1,17);
  assert.deepEqual(seen,[]);
  assert.equal(await api(0x124,id),-1);
  assert.equal(await api(0x11c,id,0,0,7),-1);
  assert.equal(await api(0x11c,id,0,0,2),0);
  await vm.event(1,17);
  await vm.event(0,18);
  assert.deepEqual(seen,[]);
  await vm.event(1,18);
  assert.deepEqual(seen,[[6,1,0,0]]);
  assert.equal(await api(0x118,id),0);
  assert.equal(await api(0x118,id),-1);
  const text=await api(0x120,0,0,0);
  assert.ok(text>0);
  assert.equal(await api(0x118,text),-1);
  assert.equal(await api(0x128,text,0,0,42),0);
  assert.equal(await api(0x124,text),0);
});
