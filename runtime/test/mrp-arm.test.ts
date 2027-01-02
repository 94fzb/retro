import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {MrpVM} from '../src/core/mrp/vm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

test('ARM budget stops at the last charged instruction, including skipped branches',async()=>{
  const cpu=await ArmCpu.create(await wasm),core=cpu.exports;
  cpu.u32(RAM_BASE,0xe2500001);   // SUBS r0, r0, #1
  cpu.u32(RAM_BASE+4,0x1afffffd); // BNE back to SUBS
  cpu.u32(RAM_BASE+8,0xeafffffe); // B .
  cpu.reg(0,3);
  cpu.branch(RAM_BASE);
  for(const [budget,steps,remaining,last,next] of [
    [1,1,2,0,4],[4,4,0,0,4],[1,1,0,4,8],[1_000_001,1_000_000,0,8,8]
  ]){
    assert.equal(core.mrp_run(budget),0);
    assert.equal(core.mrp_steps(),steps);
    assert.equal(cpu.reg(0),remaining);
    assert.equal(core.mrp_pc(),RAM_BASE+last);
    assert.equal(cpu.reg(15),RAM_BASE+next);
  }
});

test('ARM signed overflow and unsigned carry update NZCV before a conditional branch',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(RAM_BASE+4,0x6a000000); // BVS to +12
  for(const [word,input,result,flags] of [
    [0xe2902001,0x7fffffff,0x80000000,0x90000010], // ADDS r2, r0, #1
    [0xe2902001,0xffffffff,0,0x60000010],
    [0xe2502001,0x80000000,0x7fffffff,0x30000010], // SUBS r2, r0, #1
    [0xe2702001,2,0xffffffff,0x80000010]           // RSBS r2, r0, #1
  ]){
    cpu.u32(RAM_BASE,word);
    cpu.reg(0,input);
    cpu.branch(RAM_BASE);
    assert.equal(cpu.exports.mrp_run(2),0);
    assert.equal(cpu.reg(2),result);
    assert.equal(cpu.reg(16),flags);
    assert.equal(cpu.reg(15),RAM_BASE+(flags&0x10000000?12:8));
  }
});

test('ARM register shifts use the low byte and zero the result at 32 or above',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(RAM_BASE,0xe1a02110);   // MOV r2, r0, LSL r1
  cpu.u32(RAM_BASE+4,0xe1a03130); // MOV r3, r0, LSR r1
  const value=0x80000001;
  cpu.reg(0,value);
  for(const [shift,left,right] of [[0,value,value],[31,0x80000000,1],[32,0,0],[33,0,0],[255,0,0],[256,value,value]]){
    cpu.reg(1,shift);
    cpu.branch(RAM_BASE);
    assert.equal(cpu.exports.mrp_run(2),0);
    assert.deepEqual([cpu.reg(2),cpu.reg(3)],[left,right]);
  }
});

test('ARM stores mark dirty pixels and replace the next instruction within a slice',async()=>{
  for(const big of [false,true]){
    const cpu=await ArmCpu.create(await wasm);
    cpu.setBigEndian(big);
    cpu.u32(RAM_BASE,0xe7810102);   // STR r0, [r1, r2, LSL #2]
    cpu.u32(RAM_BASE+4,0xe3a03000); // MOV r3, #0
    cpu.u32(RAM_BASE+8,0xe5914004); // LDR r4, [r1, #4]
    cpu.watchWrites(RAM_BASE,12);
    cpu.reg(1,RAM_BASE);
    cpu.reg(2,1);
    for(const value of [42,42,7]){ // Even an identical store must invalidate the pixels.
      cpu.dirtyPixels.fill(0);
      cpu.reg(0,0xe3a03000+value);
      cpu.branch(RAM_BASE);
      assert.equal(cpu.exports.mrp_run(3),0);
      assert.equal(cpu.reg(3),value);
      assert.equal(cpu.reg(4),cpu.reg(0));
      assert.deepEqual([...cpu.dirtyPixels],[0,0,1,1,0,0]);
    }
  }
});

test('ARM BL preserves PC and LR through Thumb interworking and a host trap',async()=>{
  const cpu=await ArmCpu.create(await wasm),core=cpu.exports;
  cpu.u32(RAM_BASE,0xeb000001);    // BL to +12
  cpu.u32(RAM_BASE+4,0xe12fff13);  // BX r3 (trap)
  cpu.u32(RAM_BASE+12,0xe1a0100f); // MOV r1, pc
  cpu.u32(RAM_BASE+16,0xe12fff12); // BX r2 (Thumb)
  cpu.u16(RAM_BASE+20,0x3001);     // ADDS r0, #1
  cpu.u16(RAM_BASE+22,0x4770);     // BX lr (ARM)
  cpu.reg(2,RAM_BASE+21);
  cpu.reg(3,TRAP_BASE+4);
  cpu.branch(RAM_BASE);
  assert.equal(core.mrp_run(3),0);
  assert.equal(core.mrp_steps(),3);
  assert.equal(cpu.reg(1),RAM_BASE+20);
  assert.equal(cpu.reg(14),RAM_BASE+4);
  assert.equal(cpu.reg(15),RAM_BASE+20);
  assert.equal(cpu.reg(16)&32,32);
  assert.equal(core.mrp_run(4),1);
  assert.equal(core.mrp_steps(),3);
  assert.equal(cpu.reg(0),1);
  assert.equal(cpu.reg(16)&32,0);
  assert.equal(core.mrp_pc()>>>0,TRAP_BASE+4);
});

test('ARM and Thumb SDK division returns quotient in r0 and signed remainder in r1',async()=>{
  for(const big of [false,true]){
    const vm=await MrpVM.create(await wasm);
    const {cpu}=vm;
    cpu.setBigEndian(big);
    // Tail-call the SDK entry using BX r2 in each instruction set.
    cpu.u32(RAM_BASE,0xe12fff12);
    cpu.u16(RAM_BASE+4,0x4710);
    for(const entry of [RAM_BASE,RAM_BASE+5]){
      const invoke=(offset:number,a:number,b:number)=>
        cpu.call(entry,[a,b,TRAP_BASE+offset],id=>vm.api(id*4),{budget:32});
      for(const [a,b,quotient,remainder] of [
        [3,4,0,3],[4,4,1,0],[17,5,3,2],[-17,5,-3,-2],[17,-5,-3,2],[-17,-5,3,-2],
        [-2147483648,-1,-2147483648,0],[2147483647,3,715827882,1]
      ]){
        assert.equal(await invoke(0x214,a,b),quotient);
        assert.equal(cpu.reg(1)|0,remainder);
        assert.equal(await invoke(0x218,a,b),remainder);
      }
      for(const offset of [0x214,0x218])await assert.rejects(invoke(offset,3,0),/除零/);
    }
  }
});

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
