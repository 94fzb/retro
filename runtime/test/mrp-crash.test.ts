// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {MrpCallBudget,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {app} from './mrp-fixture';
import {MrpVM} from '../src/core/mrp/vm';
import {freeBook} from '../src/core/mrp/book';
import {mrpBigEndian,resolveMrpEntry} from '../src/core/mrp/entry';
import {MrpInflateBuffer} from '../src/core/mrp/inflate-buffer';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
test('undeclared CMAP endian requires consistent extension prologues',()=>{
  const files=new Map([['a.ext',Buffer.from('4d525047434d4150e92d4010e59f40d4e08f4004','hex')]]);
  assert.equal(mrpBigEndian(0,files),true);
  assert.equal(mrpBigEndian(1,files),false);
  files.set('b.ext',Buffer.alloc(20));
  assert.equal(mrpBigEndian(0,files),false);
  assert.equal(mrpBigEndian(2,files),true);
  assert.equal(mrpBigEndian(0,new Map()),false);
});

test('only a delegating compiled launcher takes precedence over default start',()=>{
  const shell=new Uint8Array(60);
  shell.set([27,77,82,80,128,1]);
  const files=new Map([['shell.mr',shell],['start.mr',shell.slice()]]);
  assert.equal(resolveMrpEntry(files).start,'start.mr');
  shell.set(Buffer.from('loadfile\0start.mr\0'),12);
  assert.equal(resolveMrpEntry(files).start,'shell.mr');
  assert.equal(resolveMrpEntry(files,'start.mr','x.ext').start,'start.mr');
});

test('startup and distinct level resources have a hard ceiling and preserve probe limits',()=>{
  const initial=new MrpCallBudget(undefined,true),probe=new MrpCallBudget(300,true);
  const level=new MrpCallBudget(),single=new MrpCallBudget();
  for(let i=0;i<30;i++)for(const b of [initial,probe,level,single])b.compressedRead(20000,b===single?0:i);
  assert.equal(initial.limit,120000000);
  assert.equal(probe.limit,300);
  assert.equal(level.limit,120000000);
  assert.equal(single.limit,40000000+32*600000);
});

test('aligned compressed input still requires a live allocation and exact output',async()=>{
  const {cpu}=await MrpVM.create(await wasm);
  const h=new Heap(cpu,RAM_BASE,RAM_BASE+65536);
  const bytes=new Uint8Array(1037).fill(78),n=bytes.length+2048;
  const base=h.alloc(n,true),dst=base+n-101;
  cpu.u32(base,n-4);
  assert.equal(MrpInflateBuffer.identify(h,dst-1,100,bytes),undefined);
  const buf=MrpInflateBuffer.identify(h,dst,100,bytes)!;
  assert.equal(buf.matchesTail(h,base+1040,n-1040),false);
  cpu.write(base,bytes);
  assert.equal(buf.matchesTail(h,base+1040,n-1040),true);
  h.markResource(base);
  h.free(base);
  assert.equal(h.alloc(n,true),base);
  assert.equal(h.resourceSize(base),undefined);
});

test('free catalogue requires explicit free notice and matching ordered chapters',()=>{
  const files=new Map([['start.mr',Buffer.alloc(1)],['menu_a.txt',Buffer.from('[win]\r\nTitle\r\n[/win]\r\n\r\n[Title]\r\n|001|')],['a.con',Buffer.from('\f|001|\r\nFirst\r\nBody')]]);
  const g=new Map<string,unknown>([['book','a.con'],['menus','menu_a.txt'],['g_PAY_MONEY',0],
    ['o_FACE_TEXT2',Buffer.from('c3e2b7d1a1a3c4fabfc9c3e2b7d1cfc2d4d8','hex').toString('latin1')]]);
  assert.equal(freeBook(files,g)?.chapters[0].text,'Body');
  g.set('o_PAYMENT',1);
  assert.equal(freeBook(files,g),undefined);
  g.delete('o_PAYMENT');
  g.delete('g_PAY_MONEY');
  assert.equal(freeBook(files,g),undefined);
  g.set('g_PAY_MONEY',0);
  files.set('a.con',Buffer.from('\f|002|\r\nSecond\r\nBody'));
  assert.equal(freeBook(files,g),undefined);
});

test('ARM releases require a known file result or exact package payload, and keep inline storage live',async()=>{
  const vm=await MrpVM.create(await wasm);
  await vm.load(app());
  const c=vm.cpu;
  const release=(p:number,n:number)=>{c.reg(0,p);c.reg(1,n);return vm.api(4);};
  const record=vm.allocate(20,true);
  c.u32(record,16);c.u32(record+4,1);c.u16(record+8,4);
  await assert.rejects(release(record+4,8),/未知内存/);
  await release(record+4,5);
  assert.equal(vm.heap.guestSize(record),20);
  const data=vm.package.files.get('start.mr');
  const block=vm.allocate(data.length+8,true);
  c.u32(block,data.length);
  await assert.rejects(release(block+8,data.length),/未知内存/);
  c.write(block+8,data);
  await release(block+8,data.length);
  assert.equal(vm.heap.guestSize(block),undefined);
  c.reg(0,vm.putString('start.mr'));c.reg(1,0);c.reg(2,0);
  const file=Number(await vm.api(0x1f4));
  assert.equal(vm.heap.resourceSize(file),data.length);
  const size=(c.u32(file-4)+4)>>>0;
  await assert.rejects(release(file-4,size+1),/未知内存/);
  await release(file-4,size);
  assert.equal(vm.heap.guestSize(file),undefined);
  await assert.rejects(release(file-4,size),/未知内存/);
});

test('ARM linear bitmap column carries one row while invalid spans still fail',async()=>{
  const vm=await MrpVM.create(await wasm);
  await vm.load(app(240,320));
  const c=vm.cpu,p=vm.allocate(8,true),sp=vm.allocate(24,true);
  c.u16(p+4,0x5678);
  c.reg(13,sp);
  const draw=(x:number)=>{[p,0,0,2,1,2,0,x,0,2].forEach((n,i)=>i<4?c.reg(i,n):c.u32(sp+4*(i-4),n));return vm.api(0x1e0);};
  await draw(2);
  assert.equal(c.u16(vm.framebuffer),0x5678);
  await assert.rejects(draw(3),/尺寸/);
});
