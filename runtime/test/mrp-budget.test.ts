// SPDX-License-Identifier: MIT
import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MrpCallBudget,RAM_BASE} from '../src/core/mrp/cpu';
import {MrpFiles} from '../src/core/mrp/files';
import {readMrp} from '../src/core/mrp/package';
import {MrpVM} from '../src/core/mrp/vm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const plain=new Uint8Array(17040).fill(37);
const gzip=gzipSync(plain);

function member(data:Uint8Array) {
  const bytes=new Uint8Array(260+data.length);
  const view=new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('MRPG'));
  view.setUint32(4,252,true);
  view.setUint32(8,bytes.length,true);
  view.setUint32(12,240,true);
  view.setUint32(240,4,true);
  bytes.set(new TextEncoder().encode('db1'),244);
  view.setUint32(248,260,true);
  view.setUint32(252,data.length,true);
  bytes.set(data,260);
  return bytes;
}

test('only a complete, validated, immutable package member earns inflate work',async()=>{
  const vm=await MrpVM.create(await wasm);
  const bytes=member(gzip);
  vm.package=await readMrp(bytes);
  vm.files=new MrpFiles({});
  vm.filename='demo.mrp';
  vm.files.mount('demo.mrp',bytes);
  vm.files.mount('other.mrp',bytes);
  const seen:number[]=[];
  vm.cpu.compressedRead=n=>seen.push(n);
  const read=async (file:string,offset:number,length:number)=>{
    const fd=await vm.files.open(file,1);
    assert.equal(vm.files.seek(fd,offset,0),0);
    vm.cpu.reg(0,fd);
    vm.cpu.reg(1,RAM_BASE);
    vm.cpu.reg(2,length);
    const n=await vm.api(0xb0);
    vm.files.close(fd);
    return n;
  };
  assert.equal(await read('demo.mrp',260,gzip.length-1),gzip.length-1);
  await read('demo.mrp',261,gzip.length);
  await read('other.mrp',260,gzip.length);
  assert.deepEqual(seen,[]);
  assert.equal(await read('DEMO.MRP',260,gzip.length),gzip.length);
  assert.deepEqual(seen,[plain.length]);
  assert.equal((await readMrp(member(plain))).gzipMembers.size,0);
  const broken=bytes.slice();
  broken[broken.length-8]^=1;
  await assert.rejects(readMrp(broken),/资源解压或校验失败/);
});

test('per-callback inflation work is finite and explicit instruction limits take precedence',async()=>{
  const work=new MrpCallBudget();
  for(const bad of [-1,0,NaN,Infinity,0.1])work.compressedRead(bad);
  assert.equal(work.limit,40_000_000);
  work.compressedRead(plain.length);
  assert.equal(work.limit,40_000_000+32*plain.length);
  for(let i=0;i<500;i++)work.compressedRead(plain.length);
  assert.equal(work.limit,80_000_000);
  const capped=new MrpCallBudget(100);
  capped.compressedRead(plain.length);
  assert.equal(capped.limit,100);
  const {cpu}=await MrpVM.create(await wasm);
  cpu.u32(RAM_BASE,0xeafffffe); // branch to self
  await assert.rejects(cpu.call(RAM_BASE,[],()=>0,{budget:73}),/指令73，/);
  assert.equal(cpu.busy,false);
});
