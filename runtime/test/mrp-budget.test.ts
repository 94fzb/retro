// SPDX-License-Identifier: MIT
import {readFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MrpCallBudget,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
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

test('in-place SDK inflate releases only the exact workspace after verified output',async()=>{
  for(const big of [false,true]){
    const payload=Uint8Array.from({length:1037},(_,i)=>i%251);
    const packed=gzipSync(payload);
    const vm=await MrpVM.create(await wasm);
    const c=vm.cpu;
    c.setBigEndian(big);
    vm.heap=new Heap(c,RAM_BASE,RAM_BASE+65536);
    vm.filename='demo.mrp';
    const bytes=member(packed);
    vm.package=await readMrp(bytes);
    vm.files=new MrpFiles({});
    vm.files.mount(vm.filename,bytes);
    vm.files.mount('other.mrp',bytes);
    const available=vm.heap.left;
    const n=payload.length+2048,keep=1040;
    const read=async(base:number,file=vm.filename,size=packed.length)=>{
      c.u32(base,n-4);
      const fd=await vm.files.open(file,1);
      assert.equal(vm.files.seek(fd,260,0),0);
      c.reg(0,fd);c.reg(1,base+n-packed.length);c.reg(2,size);
      assert.equal(await vm.api(0xb0),size);
      vm.files.close(fd);
      c.write(base,payload);
    };
    const p=vm.allocate(n,true),tail=p+keep;
    const release=()=>vm.free(tail,n-keep);
    await read(p,'other.mrp');
    assert.throws(release,/未知内存/);
    await read(p,vm.filename,packed.length-1);
    assert.throws(release,/未知内存/);
    await read(p);
    assert.throws(()=>vm.free(tail+8,n-keep-8),/未知内存/);
    assert.throws(()=>vm.free(tail,n-keep+1),/未知内存/);
    assert.throws(()=>vm.realloc(tail,8,true,n-keep),/未知内存/);
    c.fill(p+900,0,1);
    assert.throws(release,/未知内存/);
    await read(p);
    release();
    assert.equal(vm.heap.left,available-keep);
    assert.deepEqual(c.read(p,payload.length),payload);
    assert.throws(release,/未知内存/);
    vm.free(p,payload.length);
    assert.equal(vm.heap.left,available);
    // An identical allocation at the same address does not inherit a prior read.
    assert.equal(vm.allocate(n,true),p);
    await read(p);
    vm.free(p,n);
    assert.equal(vm.allocate(n,true),p);
    c.write(p,payload);
    assert.throws(release,/未知内存/);
    vm.free(p,n);
    assert.equal(vm.allocate(n),p);
    await read(p);
    assert.throws(release,/未知内存/);
  }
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
