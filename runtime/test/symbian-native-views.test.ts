// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,RETURN_ADDRESS,TRAP_BASE} from '../src/core/handset/arm';
import {ArmServices} from '../src/core/handset/arm-services';
import {Descriptors} from '../src/core/symbian/descriptors';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const size=1024*1024,end=RAM_BASE+size,obj=RAM_BASE+64,data=RAM_BASE+256;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,size);
  const services=ArmServices.create(cpu)!;
  assert.ok(services);
  for(let op=3;op<=11;op++)services.bind(71+op,op);
  for(let op=20;op<=23;op++)services.bind(71+op,op);
  cpu.reg(13,end-16);
  cpu.reg(16,0x90000010);
  const words=(...values:number[])=>values.forEach((v,i)=>cpu.u32(obj+4*i,v));
  const regs=()=>Array.from({length:17},(_,i)=>cpu.reg(i));
  function check(op:number,a:number,b:number,expected?:number){
    cpu.reg(0,a);
    cpu.reg(1,b);
    cpu.reg(14,RETURN_ADDRESS);
    cpu.branch(TRAP_BASE+4*(71+op));
    const before=regs();
    const status=services.run(20,64,RAM_BASE,end);
    assert.equal(cpu.exports.mrp_fault(),0);
    if(expected===undefined){
      assert.equal(status,1);
      assert.equal(services.count,0);
      assert.deepEqual(regs(),before,'the host must see the original arguments on fallback');
    }else{
      assert.equal(status,2);
      assert.equal(services.count,1);
      before[0]=expected>>>0;
      before[15]=RETURN_ADDRESS;
      assert.deepEqual(regs(),before);
    }
  }
  return {cpu,words,check,services};
}

test('native EUSER descriptor views match TDesC8/16 on all five backing layouts',async()=>{
  const {cpu,words,check}=await setup();
  const des=new Descriptors(cpu);
  cpu.u32(data,3);
  for(const layout of [[3],[0x10000003,data],[0x20000003,6,data],[0x30000003,6],[0x40000003,6,data]]){
    words(...layout);
    const before=cpu.read(obj,256).slice();
    for(const [op,ordinal] of [[3,1718],[4,1806],[5,1719],[6,1807]]){
      cpu.reg(0,obj);
      cpu.reg(1,2);
      const expected=des.call(ordinal);
      assert.notEqual(expected,undefined);
      check(op,obj,2,expected);
    }
    assert.deepEqual(cpu.read(obj,256),before);
  }
  words(0x10000000,0);
  check(5,obj,0,0);
  check(6,obj,0,0);
  check(3,obj,0);
  words(0x10000002,end-4);
  check(4,obj,1,end-2);
  check(4,obj,2);
});

test('malformed descriptors defer to the original EUSER errors without consuming a call',async()=>{
  const {cpu,words,check}=await setup();
  const des=new Descriptors(cpu);
  for(const layout of [
    [0x50000001],                 // unknown kind
    [0x20000002,1,data],         // length exceeds capacity
    [0x20000001,3,end-4],        // first unit fits, backing capacity does not
    [0x20000001,0x80000002,data],// capacity would wrap when doubled
    [0x10000001,data+1],         // unaligned UTF-16
    [0x40000001,1,0xfffffffc],   // invalid indirect header
    [0x40000001,1,data]
  ]){
    words(...layout);
    cpu.u32(data,0x30000001);    // an indirect header must be TBufC
    check(4,obj,0);
    assert.throws(()=>des.call(1806));
    check(6,obj,0);
    assert.throws(()=>des.call(1807));
  }
  words(0x10000001,data+1);
  check(3,obj,0,data+1);         // 8-bit references may be odd
  check(3,obj,0xffffffff);
  check(5,end-3,0);
});

test('native array At returns a slot only after validating count, stride and the full occupied region',async()=>{
  const {cpu,words,check}=await setup();
  words(3,data,12,0,4);
  check(7,obj,0,cpu.u32(obj));
  check(8,obj,2,data+24);
  check(8,obj,3);
  words(3,data,4);
  cpu.u32(data+8,0x12345678);
  check(9,obj,2,data+8);
  check(9,obj,0xffffffff);
  words(3,data,2);
  check(9,obj,0);
  words(3,end-8,3);
  check(9,obj,0);
  words(0x40000001,end-4,0x40000001);
  check(9,obj,0);
  for(const stride of [0,641]){
    words(1,data,stride,0,1);
    check(8,obj,0);
  }
  words(1,end-640,640,0,1);
  check(8,obj,0,end-640);
  check(7,end-3,0);
  check(8,0xfffffff8,0);
});

test('native TRect dimensions preserve signed coordinates and defer truncated or overflowing views',async()=>{
  const {cpu,words,check}=await setup();
  words(-32,120,16,-17);
  check(10,obj,0,cpu.u32(obj+8)-cpu.u32(obj));
  check(11,obj,0,cpu.u32(obj+12)-cpu.u32(obj+4));
  words(0x80000000,0x7fffffff,0x7fffffff,0x80000000);
  check(10,obj,0);
  check(11,obj,0);
  check(10,end-8,0);
  check(11,end-12,0);
  check(11,0xfffffffc,0);
});

test('native Append matches the JS bytes, length fields and dirty halfwords of every writable layout',async()=>{
  const {cpu,words,check,services}=await setup();
  const ref=await ArmCpu.create(await wasm,size),des=new Descriptors(ref);
  for(const c of [cpu,ref])c.watchWrites(obj,256);
  for(const [op,ordinal,width] of [[20,758,1],[21,966,2]]){
    for(const layout of [
      [0x20000001,3,data],
      [0x30000001,3],
      [0x40000001,3,data],
      [0x20000001,3,obj] // overlapping header exercises write order
    ]){
      cpu.fill(obj,0x7e,256);
      words(...layout);
      cpu.u32(data,1);
      ref.write(obj,cpu.read(obj,256));
      for(const c of [cpu,ref])c.dirtyPixels.fill(0);
      services.byteBudget=width;
      ref.reg(0,obj);
      ref.reg(1,0xfedcd812); // low byte 0x12 or isolated UTF-16 surrogate
      const prior=des.remainingBytes;
      const expected=des.call(ordinal);
      assert.equal(expected,obj);
      check(op,obj,ref.reg(1),expected);
      assert.equal(prior-des.remainingBytes,width);
      assert.equal(services.byteBudget,0);
      assert.deepEqual(cpu.read(obj,256),ref.read(obj,256));
      assert.deepEqual(cpu.dirtyPixels,ref.dirtyPixels);
    }
  }
});

test('native Append leaves the guest and byte budget intact on a rejected edit',async()=>{
  const {cpu,words,check,services}=await setup();
  cpu.watchWrites(obj,256);
  for(const [budget,...layout] of [
    [128,1], [128,0x10000001,data], // read only
    [128,0x30000002,2],             // full
    [128,0x20000001,2,data+1],      // unaligned
    [128,0x20000001,2,end-2],       // capacity extends past RAM
    [128,0x40000001,2,data],        // indirect header is not TBufC
    [1,0x30000001,2]                // only one byte left for a UTF-16 unit
  ]){
    words(...layout);
    cpu.u32(data,0x10000001);
    const before=cpu.read(obj,256).slice();
    cpu.dirtyPixels.fill(0);
    services.byteBudget=budget;
    check(21,obj,0xabcd);
    assert.equal(services.byteBudget,budget);
    assert.deepEqual(cpu.read(obj,256),before);
    assert(!cpu.dirtyPixels.some(Boolean));
  }
});

test('native Compare uses unsigned code-unit order and charges both complete descriptors',async()=>{
  const {cpu,words,check,services}=await setup();
  const des=new Descriptors(cpu),other=obj+32;
  for(const [op,ordinal] of [[22,1733],[23,1822]]){
    for(const [left,right,leftPtr,rightPtr] of [
      [0,0,0,0],[0,1,0,data],[3,2,data,data],[2,2,data,data],
      [3,3,data,data+16],[3,3,data+16,data],[3,3,data,data+32]
    ]){
      words(0x10000000+left,leftPtr);
      cpu.u32(other,0x10000000+right);
      cpu.u32(other+4,rightPtr);
      // 00ff < 0100 as UTF-16 units but ff > 00 as bytes.
      cpu.write(data,[0xff,0,0,0,0xff,0xff]);
      cpu.write(data+16,[0,1,0,0,0,0]);
      cpu.write(data+32,[0xff,0,0,0,0,0x80]);
      cpu.reg(0,obj);
      cpu.reg(1,other);
      const prior=des.remainingBytes,expected=des.call(ordinal);
      assert.notEqual(expected,undefined);
      services.byteBudget=128;
      check(op,obj,other,expected);
      assert.equal(services.byteBudget,128-(prior-des.remainingBytes));
    }
  }
});

test('native Compare enforces the per-call limit and the remaining byte budget before charging',async()=>{
  const {cpu,words,check,services}=await setup();
  const other=obj+32;
  words(0x10000800,data);
  cpu.u32(other,0x10000800);
  cpu.u32(other+4,data+2048);
  services.byteBudget=4095;
  check(22,obj,other);
  assert.equal(services.byteBudget,4095);
  services.byteBudget=4096;
  check(22,obj,other,0);
  assert.equal(services.byteBudget,0);
  services.byteBudget=10000;
  check(23,obj,other);
  cpu.u32(other,0x10000801);
  check(22,obj,other);
  cpu.u32(other,0x10000004);
  cpu.u32(other+4,end-1);
  check(22,obj,other);
  assert.equal(services.byteBudget,10000);
});
