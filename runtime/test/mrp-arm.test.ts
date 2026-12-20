import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {MrpVM} from '../src/core/mrp/vm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

test('extended MRP RAM is local to the VM with the same ARM and host bounds',async()=>{
  const other=await MrpVM.create(await wasm);
  const ext=RAM_BASE+8*1024*1024;
  const end=ext+2*1024*1024;
  for(const big of [false,true]){
    // A native memory fault is terminal for this machine.
    const {cpu}=await MrpVM.create(await wasm);
    assert.equal(cpu.size,end-RAM_BASE);
    cpu.setBigEndian(big);
    cpu.u32(RAM_BASE,0xe5810000); // STR r0, [r1]
    for (const ptr of [ext,ext+4,end-4]){
      cpu.reg(0,0xabcde123);
      cpu.reg(1,ptr);
      cpu.branch(RAM_BASE);
      assert.equal(cpu.exports.mrp_run(1),0);
      assert.equal(cpu.u32(ptr),0xabcde123);
      assert.equal(other.cpu.u32(ptr),0);
    }
    assert.throws(()=>cpu.u32(end-3),/越界/);
    assert.throws(()=>cpu.u32(0,1),/越界/);
    cpu.reg(1,end);
    cpu.branch(RAM_BASE);
    assert.equal(cpu.exports.mrp_run(1),3);
    assert.equal(cpu.exports.mrp_fault(),end);
  }
});

test('MRP ARMv5 CLZ normalizes integers for soft-float code without modifying flags',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(RAM_BASE,0xe16f1f10);   // CLZ r1, r0
  cpu.u32(RAM_BASE+4,0xe1b00110); // MOVS r0, r0, LSL r1
  for(const input of [0,1,6,61,0x10000,0x80000000,0xffffffff]){
    cpu.reg(0,input);
    cpu.reg(1,99);
    cpu.reg(16,0xa0000010);
    cpu.branch(RAM_BASE);
    assert.equal(cpu.exports.mrp_run(1),0);
    assert.equal(cpu.reg(15),RAM_BASE+4);
    assert.equal(cpu.reg(16),0xa0000010);
    assert.equal(cpu.reg(1),Math.clz32(input));
    assert.equal(cpu.exports.mrp_run(1),0);
    assert.equal(cpu.reg(0),(input<<Math.clz32(input))>>>0);
  }
});

test('MRP CLZ honors conditions, overlapping registers and invalid PC operands',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(RAM_BASE,0x016f2f12); // CLZEQ r2, r2
  cpu.reg(2,6);
  for(const flags of [0x10,0x40000010]){
    cpu.reg(16,flags);
    cpu.branch(RAM_BASE);
    assert.equal(cpu.exports.mrp_run(1),0);
    assert.equal(cpu.reg(2),flags===0x10?6:29);
    assert.equal(cpu.reg(15),RAM_BASE+4);
  }
  for(const instruction of [0xe16fff10,0xe16f1f1f]){
    cpu.u32(RAM_BASE,instruction);
    cpu.branch(RAM_BASE);
    assert.equal(cpu.exports.mrp_run(1),4);
  }
});

test('MRP big-endian ARM and Thumb fetch and access guest words in the same order',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  for(const big of [true,false]){
    cpu.setBigEndian(big);
    cpu.u32(RAM_BASE,0xe5810000); // STR r0, [r1]
    cpu.u16(RAM_BASE+4,0x880a); // LDRH r2, [r1]
    cpu.reg(0,0x12345678);
    cpu.reg(1,RAM_BASE+64);
    cpu.branch(RAM_BASE);
    assert.equal(cpu.exports.mrp_run(1),0);
    assert.deepEqual([...cpu.read(RAM_BASE+64,4)],big?[18,52,86,120]:[120,86,52,18]);
    cpu.branch(RAM_BASE+5);
    assert.equal(cpu.exports.mrp_run(1),0);
    assert.equal(cpu.reg(2),big?0x1234:0x5678);
    assert.equal(cpu.u32(RAM_BASE+64),0x12345678);
  }
});
