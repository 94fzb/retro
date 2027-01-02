// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,RETURN_ADDRESS,TRAP_BASE} from '../src/core/handset/arm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const start=RAM_BASE+256;
async function machine(){
  return ArmCpu.create(await wasm,1024*1024);
}

test('Thumb BLX halves and the following ARM literal load have independent instruction budgets',async()=>{
  const cpu=await machine();
  const stub=start+12,trap=TRAP_BASE+8;
  cpu.u16(start,0xf000); // First half, LR = start + 4.
  cpu.u16(start+2,0xe804); // BLX to start + 12.
  cpu.u32(stub,0xe51ff004); // LDR pc, [pc, #-4]
  cpu.u32(stub+4,trap);
  cpu.branch(start|1);
  for(const [last,next,lr,thumb] of [
    [start,start+2,start+4,32],
    [start+2,stub,start+5,0],
    [stub,trap,start+5,0]
  ]){
    assert.equal(cpu.run(1),0);
    assert.equal(cpu.exports.mrp_steps(),1);
    assert.equal(cpu.exports.mrp_pc()>>>0,last);
    assert.equal(cpu.reg(15),next);
    assert.equal(cpu.reg(14),lr);
    assert.equal(cpu.reg(16)&32,thumb);
  }
  assert.equal(cpu.run(1),1);
  assert.equal(cpu.exports.mrp_steps(),0);
  cpu.branch(start|1);
  assert.equal(cpu.run(4),1);
  assert.equal(cpu.exports.mrp_steps(),3);
  assert.equal(cpu.reg(14),start+5);
  // The same stub now returns to a Thumb target, without a host call.
  cpu.u32(stub+4,start+5);
  cpu.u16(start+4,0x252a); // MOVS r5, #42
  cpu.branch(start|1);
  assert.equal(cpu.run(4),0);
  assert.equal(cpu.reg(5),42);
  assert.equal(cpu.reg(16)&32,32);
  assert.equal(cpu.reg(15),start+6);
});

test('Thumb BLX register keeps its return link and reports a bad ARM literal precisely',async()=>{
  const cpu=await machine(),stub=RAM_BASE+cpu.size-4;
  cpu.u16(start,0x4790); // BLX r2
  cpu.reg(2,stub);
  cpu.u32(stub,0xe59ff000); // LDR pc, [pc] reads past guest RAM.
  cpu.branch(start|1);
  assert.equal(cpu.run(10),3);
  assert.equal(cpu.exports.mrp_steps(),2);
  assert.equal(cpu.exports.mrp_pc(),stub);
  assert.equal(cpu.exports.mrp_fault(),stub+8);
  assert.equal(cpu.reg(14),start+3);
});

test('Thumb arithmetic preserves flags and defers memory writes to the tracked bus',async()=>{
  const cpu=await machine(),data=start+128,sp=RAM_BASE+cpu.size-256;
  cpu.watchWrites(data,4);
  cpu.reg(13,sp);
  cpu.reg(14,RETURN_ADDRESS);
  cpu.reg(1,3);
  cpu.reg(2,data);
  cpu.reg(0,0x7fffffff);
  [0x3001, // ADDS r0, #1
   0x0fc3, // LSRS r3, r0, #31
   0x434b, // MULS r3, r1
   0xa804, // ADD r0, sp, #16
   0x6013, // STR r3, [r2]
   0x3b01, // SUBS r3, #1
   0xd1fd, // BNE back to SUBS
   0x4770  // BX lr
  ].forEach((word,i)=>cpu.u16(start+2*i,word));
  cpu.branch(start|1);
  assert.equal(cpu.run(1),0);
  assert.equal(cpu.reg(16)>>>28,9);
  assert.equal(cpu.run(3),0);
  assert.equal(cpu.reg(16)>>>28,1);
  assert.equal(cpu.reg(0),sp+16);
  assert.equal(cpu.reg(3),3);
  assert.equal(cpu.run(9),2);
  assert.equal(cpu.exports.mrp_steps(),8);
  assert.equal(cpu.reg(3),0);
  assert.equal(cpu.reg(16)>>>28,6);
  assert.equal(cpu.u32(data),3);
  assert.deepEqual([...cpu.dirtyPixels],[1,1]);
});
