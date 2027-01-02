// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,RETURN_ADDRESS,TRAP_BASE} from '../src/core/handset/arm';
import {ArmLoops} from '../src/core/handset/arm-loops';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const size=1024*1024,end=RAM_BASE+size,entry=RAM_BASE+4096;
const bxLR=0xe12fff1e;

// The reference uses the same binary in a separate instance and never calls
// the loop translator. Compare the entire observable state at each yield.
async function pair(words:number[],rounds:number,init?:(cpu:ArmCpu)=>void){
  const bytes=await wasm;
  const cpu=await ArmCpu.create(bytes,size),ref=await ArmCpu.create(bytes,size);
  function both(fn:(machine:ArmCpu)=>void){fn(cpu);fn(ref);}
  both(machine=>{
    machine.reg(0,rounds);
    machine.reg(13,end-16);
    machine.reg(14,RETURN_ADDRESS);
    machine.branch(entry);
    init?.(machine);
    words.forEach((word,i)=>machine.u32(entry+i*4,word));
  });
  const state=(c:ArmCpu)=>({
    steps:c.exports.mrp_steps(),pc:c.exports.mrp_pc(),fault:c.exports.mrp_fault(),
    registers:Array.from({length:17},(_,i)=>c.reg(i))
  });
  function run(budget:number){
    const expected=ref.exports.mrp_run(budget);
    assert.equal(cpu.run(budget),expected);
    assert.deepEqual(state(cpu),state(ref));
    assert.equal(Buffer.compare(cpu.bytes,ref.bytes),0,'guest RAM differs');
    return expected;
  }
  return {cpu,ref,both,run};
}

test('A32 countdown yields exactly on or between branches and respects the single-run limit',async t=>{
  const {cpu,run}=await pair([0xe2500001,0x1afffffd,bxLR],600001); // SUBS, BNE
  const fast=t.mock.method(ArmLoops.prototype,'run');
  for(const n of [20000,20000,20000,1,0,1,19999,1000001]){
    assert.equal(run(n),0);
    assert.equal(cpu.exports.mrp_steps(),Math.min(n,1000000));
  }
  assert.equal(run(200000),2);
  assert.equal(cpu.reg(0),0);
  assert.equal(cpu.reg(16)>>>28,6); // Z and C
  assert.ok(fast.mock.calls.some(call=>Number(call.result)>900000),'translated the long slice');
});

test('A32 falls back when the browser refuses to compile another Wasm module',async t=>{
  const {cpu,run}=await pair([0xe2500001,0x1afffffd,bxLR],50000);
  const module=t.mock.method(WebAssembly,'Module',function(){throw new WebAssembly.CompileError('disabled');});
  assert.equal(run(20000),0);
  assert.equal(run(100000),2);
  assert.equal(cpu.reg(0),0);
  assert.equal(module.mock.callCount(),1);
});

test('A32 stack load, variable shifts, conditional skip and indexed stores survive partial iterations',async()=>{
  const {cpu,run}=await pair([
    0xe59d3004, // LDR r3, [sp, #4]
    0xe1a04113, // MOV r4, r3, LSL r1
    0xe1a05133, // MOV r5, r3, LSR r1
    0xe1844005, // ORR r4, r4, r5
    0xe3510020, // CMP r1, #32
    0x8a000000, // BHI skip
    0x90866004, // ADDLS r6, r6, r4
    0xe20120ff, // skip: AND r2, r1, #255
    0xe7874102, // STR r4, [r7, r2, LSL #2]
    0xe2811001, // ADD r1, r1, #1
    0xe2500001, // SUBS r0, r0, #1
    0x1afffff3, // BNE loop
    bxLR
  ],25001,c=>{
    c.u32(c.reg(13)+4,0x80000001);
    c.reg(7,entry+4096);
  });
  for(const n of [20000,20000,20000,7919,1,2,7,19999,20000])assert.equal(run(n),0);
  assert.equal(run(300000),2);
  const data=cpu.reg(7);
  assert.equal(cpu.u32(data),0x80000001);
  assert.equal(cpu.u32(data+31*4),0x80000001);
  assert.equal(cpu.u32(data+32*4),0);
});

test('A32 leaf calls return to the correct LR and preserve predication across yields',async t=>{
  const {cpu,both,run}=await pair([
    0xeb000005, // BL leaf
    0x22855001, // ADDCS r5, r5, #1
    0x32866001, // ADDCC r6, r6, #1
    0xe2500001, // SUBS r0, r0, #1
    0x1afffffa, // BNE loop
    0xe12fff19, // BX r9
    0,
    0xe0933002, // leaf: ADDS r3, r3, r2
    0x02877001, // ADDEQ r7, r7, #1
    0x12888001, // ADDNE r8, r8, #1
    0xe2734001, // RSBS r4, r3, #1
    bxLR
  ],20000,c=>{c.reg(2,0x80000000);c.reg(9,TRAP_BASE+4);});
  const fast=t.mock.method(ArmLoops.prototype,'run');
  for(const n of [20000,20000,20000,1,1,2,1,1,19994])assert.equal(run(n),0);
  assert.ok(fast.mock.calls.some(call=>Number(call.result)>10000),'translated the leaf');
  // A host write to the leaf must invalidate even an unchanged caller.
  both(c=>c.u32(entry+7*4,0xe2933001)); // ADDS r3, r3, #1
  assert.equal(run(200000),1);
  assert.equal(cpu.reg(14),entry+4);
  assert.equal(cpu.reg(3),12000);
  assert.equal(cpu.reg(7),4000);
});

for(const [op,word] of [['LDR',0xe5912000],['STR',0xe5812000]] as const){
  test('A32 '+op+' hands a late memory fault back at the exact offending instruction',async()=>{
    const {cpu,run}=await pair([
      word,        // LDR or STR r2, [r1]
      0xe2811004, // ADD r1, r1, #4
      0xe2500001, // SUBS r0, r0, #1
      0x1afffffb, // BNE loop
      bxLR
    ],20000,c=>{c.reg(1,end-13001*4);c.reg(2,1234);});
    assert.equal(run(20000),0);
    assert.equal(run(20000),0);
    assert.equal(run(20000),3);
    assert.equal(cpu.exports.mrp_fault(),end);
    assert.equal(cpu.exports.mrp_steps(),12005);
  });
}

test('A32 counts only the fetched prefix on a mid-block fault after a forward branch',async t=>{
  const {cpu,run}=await pair([
    0xe3500001, // CMP r0, #1
    0x0a000000, // BEQ skip
    0xe2833001, // ADD r3, r3, #1
    0xe2844001, // skip: ADD r4, r4, #1
    0xe5912000, // LDR r2, [r1]
    0xe2811004, // ADD r1, r1, #4
    0xe2500001, // SUBS r0, r0, #1
    0x1afffff7, // BNE loop
    bxLR
  ],10001,c=>c.reg(1,end-40000));
  const fast=t.mock.method(ArmLoops.prototype,'run');
  for(let i=0;i<3;i++)assert.equal(run(20000),0);
  assert.equal(run(30000),3);
  assert.ok(fast.mock.calls.some(call=>Number(call.result)>0));
  assert.equal(cpu.exports.mrp_steps(),20004);
  assert.equal(cpu.exports.mrp_fault(),end);
  assert.deepEqual([cpu.reg(3),cpu.reg(4)],[10000,10001]);
});

test('A32 conditional code store replaces the very next instruction within a hot loop',async()=>{
  const {cpu,run}=await pair([
    0xe3500002, // CMP r0, #2
    0x05812000, // STREQ r2, [r1]
    0xe2833001, // ADD r3, r3, #1
    0xe2500001, // SUBS r0, r0, #1
    0x1afffffa, // BNE loop
    bxLR
  ],15000,c=>{c.reg(1,entry+8);c.reg(2,0xe2833007);});
  for(let i=0;i<3;i++)assert.equal(run(20000),0);
  assert.equal(run(20000),2);
  assert.equal(cpu.reg(3),14998+2*7);
});

test('A32 loop can finish in Thumb after enabling dirty tracking on a warm machine',async t=>{
  const data=entry+4096;
  const {cpu,ref,both,run}=await pair([
    0xe5810000, // STR r0, [r1]
    0xe2500001, // SUBS r0, r0, #1
    0x1afffffc, // BNE loop
    0xe12fff12  // BX r2
  ],25000,c=>{
    c.reg(1,data);
    c.reg(2,entry+17);
    c.u16(entry+16,0x3301); // ADDS r3, #1
    c.u16(entry+18,0x4770); // BX lr
  });
  for(let i=0;i<3;i++)assert.equal(run(20000),0);
  both(c=>c.watchWrites(data,8));
  const fast=t.mock.method(ArmLoops.prototype,'run');
  assert.equal(run(15001),0);
  assert.equal(fast.mock.callCount(),1,'retired loop after hitting the write tracker');
  assert.equal(cpu.reg(16)&32,32);
  assert.deepEqual(cpu.dirtyPixels,ref.dirtyPixels);
  assert.deepEqual([...cpu.dirtyPixels],[1,1,0,0]);
  assert.equal(run(3),2);
  assert.equal(cpu.reg(3),1);
});
