// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {ArmCpu as MrpCpu} from '../src/core/mrp/cpu';
import {MrpVM} from '../src/core/mrp/vm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const MiB=1024*1024,maximum=64*MiB,end=RAM_BASE+maximum;

test('64 MiB ARM RAM exposes its last word and byte to the host and guest after Wasm growth',async()=>{
  const cpu=await ArmCpu.create(await wasm,maximum);
  assert.equal(cpu.bytes.length,maximum);
  assert.equal(cpu.u32(end-4),0);
  // Allocate the largest supported write tracker after accessing the host DataView.
  const length=640*640*2;
  cpu.watchWrites(end-length,length);
  cpu.u32(RAM_BASE,0xe5810000);   // STR r0, [r1]
  cpu.u32(RAM_BASE+4,0xe5912000); // LDR r2, [r1]
  cpu.u16(RAM_BASE+8,0x70c8);    // STRB r0, [r1, #3]
  cpu.reg(0,0xabcde123);
  cpu.reg(1,end-4);
  cpu.branch(RAM_BASE);
  assert.equal(cpu.exports.mrp_run(1),0);
  assert.equal(cpu.u32(end-4),0xabcde123);
  assert.deepEqual([...cpu.dirtyPixels.slice(-3)],[0,1,1]);
  cpu.write(end-1,[0xff]);
  assert.equal(cpu.exports.mrp_run(1),0);
  assert.equal(cpu.reg(2),0xffcde123);
  cpu.reg(0,0x76);
  cpu.branch(RAM_BASE+9);
  assert.equal(cpu.exports.mrp_run(1),0);
  assert.equal(cpu.bytes.at(-1),0x76);

  cpu.u32(end-4,0xe3a0002a); // MOV r0, #42
  cpu.branch(end-4);
  assert.equal(cpu.exports.mrp_run(1),0);
  assert.equal(cpu.reg(0),42);
  assert.equal(cpu.exports.mrp_run(1),3);
  assert.equal(cpu.exports.mrp_fault(),end);
});

test('ARM memory bounds exclude Wasm allocator space and reject oversized guests',async()=>{
  const bytes=await wasm;
  for(const size of [MiB-1,maximum+1])await assert.rejects(ArmCpu.create(bytes,size),/内存大小无效/);
  const cpu=await ArmCpu.create(bytes,maximum);
  assert.throws(()=>cpu.u32(end-3),/越界/);
  assert.throws(()=>cpu.write(end-1,[1,2]),/越界/);
  assert.throws(()=>cpu.read(end,1),/越界/);
  cpu.u32(RAM_BASE,0xe5c10000); // STRB r0, [r1]
  cpu.reg(0,1);
  cpu.reg(1,end);
  cpu.branch(RAM_BASE);
  assert.equal(cpu.exports.mrp_run(1),3);
  assert.equal(cpu.exports.mrp_fault(),end);
  assert.equal(cpu.u32(end-4),0);
});

test('legacy MRP CPUs and VMs retain their 8 MiB and 10 MiB limits',async()=>{
  const cpu=await MrpCpu.create(await wasm),vm=await MrpVM.create(await wasm);
  assert.equal(cpu.size,8*MiB);
  assert.equal(vm.cpu.size,10*MiB);
  for(const guest of [cpu,vm.cpu]){
    const limit=RAM_BASE+guest.size;
    guest.u32(RAM_BASE,0xe5910000); // LDR r0, [r1]
    guest.u32(RAM_BASE+4,0xe12fff1e); // BX lr
    guest.u32(limit-4,12345);
    assert.equal(await guest.call(RAM_BASE,[0,limit-4],()=>0,{budget:4}),12345);
    assert.throws(()=>guest.u16(limit),/越界/);
    await assert.rejects(guest.call(RAM_BASE,[0,limit],()=>0,{budget:4}),/非法内存访问/);
    assert.equal(guest.exports.mrp_fault(),limit);
  }
});
