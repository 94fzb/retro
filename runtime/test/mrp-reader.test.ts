// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MrpVM} from '../src/core/mrp/vm';
import {MrpFiles} from '../src/core/mrp/files';
import {createMrScript} from '../src/core/mrp/script-host';
import {MrScript} from '../src/core/mrp/script';

async function setup(){
  const vm=await MrpVM.create(readFileSync(new URL('../src/core/mrp/arm.wasm',import.meta.url)));
  vm.filename='book.mrp';
  vm.package={files:new Map([['chapter',Uint8Array.of(65)]])};
  vm.files=new MrpFiles({});
  vm.files.mount('reader.mrp',readFileSync(new URL('../src/vendor/mrp/mythroad/ydqtwo.mrp',import.meta.url)));
  const script=createMrScript(vm);
  const call=(table:string,key:string,...args:unknown[]) =>
    script.call(script.globals.get(table).get(key),args,{left:100000,depth:0});
  return {vm,script,call};
}

test('reader switches scripts and resources without replacing the book or losing globals',async()=>{
  const {vm,script}=await setup();
  const load=script.globals.get('_loadPack');
  script.globals.set('title','book title');
  const [ok,previous]=await script.event('_pCall',[load,'reader.mrp']);
  assert.equal(ok,true);
  assert.equal(previous,'book.mrp');
  assert.equal(vm.filename,'book.mrp');
  assert.ok((await script.event('loadfile',['start.mr']))[0].proto);
  assert.deepEqual(await script.event('_strCom',[601,'chapter']),[null]);
  assert.equal((await script.event('_pCall',[load,'absent.mrp']))[0],false);
  assert.deepEqual(await script.event('_loadPack',[previous]),['reader.mrp']);
  assert.deepEqual(await script.event('_strCom',[601,'chapter']),['A']);
  await assert.rejects(script.event('loadfile',['start.mr']),/不存在/);
  assert.equal(script.globals.get('title'),'book title');
});

test('reader line buffers support bounded independent copies and literal markers',async()=>{
  const {call}=await setup();
  const [line]=await call('string','new',5);
  await call('string','update',line,'abc',1,1,5);
  const [copy]=await call('string','sub',line,1);
  await call('string','update',copy,'x',3);
  assert.deepEqual(await call('string','sub',line,1,3),['abc']);
  assert.deepEqual(await call('string','sub',copy,1,3),['abx']);
  await assert.rejects(call('string','update',line,'abc',4),/越界/);
  assert.deepEqual(await call('string','find','2','.'),[null]);
  assert.deepEqual(await call('string','find','[/a(b)]','[/a(b)'),[1,6]);
});

test('bookmarks survive a new script instance and shorter overwrites',async()=>{
  const {call}=await setup();
  const marks=new Map([['sys',new Map<unknown,unknown>([['pos',15],[1,'\x80\0']])]]);
  const [bytes]=await call('_store','store',new Map(),marks);
  const fresh=await setup();
  assert.deepEqual(await fresh.call('_store','load',new Map(),bytes+'old'),[marks]);
  assert.deepEqual(await fresh.call('_store','load',new Map(),bytes.slice(0,-1)),[null]);
  const cycle=new Map();cycle.set(1,cycle);
  await assert.rejects(call('_store','store',new Map(),cycle),/嵌套/);
});

test('MR byte fields, bitwise OR and saved data encoding round trip',async()=>{
  const {call,script}=await setup();
  const values=[1,2,3,255,0x12345678];
  const [bytes]=await call('string','pack','BBBBI',...values);
  assert.equal(bytes.length,8);
  assert.deepEqual(await call('string','unpack','BBBBI',bytes),values);
  const [encoded]=await script.event('_strCom',[501,bytes]);
  assert.deepEqual(await script.event('_strCom',[502,encoded]),[bytes]);
  assert.deepEqual(await new MrScript().run({stack:2,params:2,code:[37|(1<<6),27|(2<<15)]},[3,6]),[7]);
});
