// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {MrpVM,EXT_BASE} from '../src/core/mrp/vm';
import {MAX_EXPANDED_BYTES,readMrp,readMrpRamResources} from '../src/core/mrp/package';
import {app} from './mrp-fixture';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

async function setup(big=false,boot=true){
  const vm=await MrpVM.create(await wasm);
  if(boot)await vm.load(app(240,320,big?2:1));
  else vm.cpu.setBigEndian(big);
  const c=vm.cpu;
  const api=(code:number,...args:number[])=>{
    for(let i=0;i<4;i++)c.reg(i,args[i]??0);
    return vm.api(code);
  };
  return {vm,c,api};
}

for(const big of [false,true]){
  const order=big?'BE':'LE';
  test(order+' MR_GET_FILE_POS reports independent handle positions after reads and seeks',async()=>{
    const {vm,api}=await setup(big);
    const name=vm.putString('application.mrp');
    const fd=await api(0xa0,name,1),second=await api(0xa0,name,1);
    assert(fd>0&&second>0&&second!==fd);
    assert.equal(await api(0x94,1231,fd),0);
    assert.equal(await api(0xb0,fd,vm.allocate(16),16),16);
    assert.equal(await api(0x94,1231,fd),16);
    assert.equal(await api(0x94,1231,second),0);
    assert.equal(await api(0xb4,fd,-4,1),0);
    assert.equal(await api(0x94,1231,fd),12);
    assert.equal(await api(0xa4,fd),0);
    assert.equal(await api(0x94,1231,fd),-1);
  });
  test(order+' startup memory has a single owner and exact release size',async()=>{
    const {c,api}=await setup(big,false);
    const out=RAM_BASE+32;
    assert.equal(await api(0x6c,out,0),-1);
    assert.equal(await api(0x6c,out,out+1),-1);
    await assert.rejects(api(0x6c,out,RAM_BASE+c.size-2),/越界/);
    assert.equal(c.u32(out),0);
    assert.equal(await api(0x6c,out,out+4),0);
    const ptr=c.u32(out),size=c.u32(out+4);
    assert.equal(ptr,EXT_BASE);
    assert.equal(ptr+size,RAM_BASE+8*1024*1024-128*1024);
    assert.equal(await api(0x6c,out+8,out+12),-1);
    assert.equal(await api(0x70,ptr+4,size),-1);
    assert.equal(await api(0x70,ptr,size-1),-1);
    assert.equal(await api(0x70,ptr,size),0);
    assert.equal(await api(0x70,ptr,size),-1);
    assert.equal(await api(0x6c,out,out+4),-1);
    const started=await setup(big);
    const {heap}=started.vm,before=heap.left;
    assert.equal(await started.api(0x6c,out,out+4),-1);
    assert.equal(await started.api(0x70,heap.start,heap.end-heap.start),-1);
    assert.equal(heap.left,before);
    assert.ok(started.vm.allocate(16));
  });

  test(order+' ROM slots accept validated packages only and keep each VM isolated',async()=>{
    const {vm,c,api}=await setup(big);
    const file=app(),p=vm.allocate(file.length),out=vm.cell(0);
    c.write(p,file);
    const name=vm.putString('start.mr');
    const slots=c.u32(c.u32(vm.table+0x5c)),slot=slots+19*4,empty=c.u32(slot);
    assert.equal(await api(0x1fc,p,file.length,20),-1);
    assert.equal(await api(0x1fc,p,file.length-1,19),-1);
    assert.equal(c.u32(slot),empty);
    await assert.rejects(api(0x1fc,RAM_BASE+c.size-16,file.length,19),/越界/);
    assert.equal(await api(0x1fc,p,file.length,19),0);
    assert.equal(c.u32(slot),p);
    assert.equal(await api(0x1fc,p,file.length,19),-1);
    c.u32(vm.table+0x190,vm.putString('*T'));
    assert.equal(await api(0x1f4,name,out,1),1);
    const addr=await api(0x1f4,name,out,0);
    assert.equal(c.u32(out),46);
    assert.deepEqual(c.read(addr,46),file.subarray(265));
    c.u32(slot,empty);
    assert.equal(await api(0x1f4,name,out,1),0);
    c.u32(slot,p);
    c.u32(p,0);
    assert.equal(await api(0x1f4,name,out,1),0);
    const other=await setup(big);
    other.c.u32(other.vm.table+0x190,other.vm.putString('*T'));
    assert.equal(await other.api(0x1f4,other.vm.putString('start.mr'),0,1),0);
    assert.deepEqual(vm.files.data.files,{});
  });
}

test('compact ROM registration rejects inconsistent entries without consuming the slot',async()=>{
  const {vm,c,api}=await setup(true);
  const bytes=new Uint8Array(27),view=new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode('MRPG'));
  view.setUint32(4,4,true);
  view.setUint32(8,bytes.length,true);
  view.setUint32(12,4,true);
  bytes.set(new TextEncoder().encode('raw'),16);
  view.setUint32(20,3,true);
  bytes.set([1,2,3],24);
  await assert.rejects(readMrpRamResources(bytes,2),/解包大小/);
  assert.equal((await readMrpRamResources(bytes,3)).files.get('raw').length,3);
  await assert.rejects(readMrp(app(),{maxExpandedBytes:45}),/解包大小/);
  await assert.rejects(readMrp(app(),{maxExpandedBytes:MAX_EXPANDED_BYTES+1}),/解包上限/);
  const p=vm.allocate(bytes.length);
  c.write(p,bytes);c.write(p+20,Uint8Array.of(4));
  assert.equal(await api(0x1fc,p,bytes.length,0),-1);
  c.write(p,bytes);
  assert.equal(await api(0x1fc,p,bytes.length,0),0);
  c.u32(vm.table+0x190,vm.putString('*A'));
  const out=vm.cell(0),name=vm.putString('raw');
  const result=await api(0x1f4,name,out,0);
  assert.deepEqual(c.read(result,c.u32(out)),Uint8Array.of(1,2,3));
  c.write(result,Uint8Array.of(9));
  assert.equal(c.read(p+24,1)[0],1);
  c.u32(vm.table+0x190,vm.putString('*U'));
  assert.equal(await api(0x1f4,name,0,1),0);
});

test('file diagnostics retain the most recent failure and stay local to the guest',async()=>{
  const {vm,api}=await setup();
  const missing=vm.putString('missing'),name=vm.putString(vm.filename);
  assert.equal(await api(0x9c),0);
  assert.equal(await api(0xa8,missing),8);
  assert.equal(await api(0x9c),2);
  const fd=await api(0xa0,name,1);
  assert.ok(fd>0);
  assert.equal(await api(0x9c),2);
  assert.equal(await api(0xb4,fd,-1,0),-1);
  assert.equal(await api(0x9c),22);
  assert.equal(await api(0xa4,fd),0);
  assert.equal(await api(0xa4,fd),-1);
  assert.equal(await api(0x9c),9);
  assert.equal(await (await setup()).api(0x9c),0);
});
