// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE,RETURN_ADDRESS,TRAP_BASE,TrapField} from '../src/core/handset/arm';
import {ArmService,ArmServices} from '../src/core/handset/arm-services';
import {argbFrom565} from '../src/core/handset/raster';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const low=RAM_BASE+512,high=low+1024,trap=TRAP_BASE+8;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const services=ArmServices.create(cpu)!;
  cpu.reg(13,high);
  cpu.reg(14,RETURN_ADDRESS);
  cpu.branch(trap);
  return {cpu,services,run:(budget=100,max=64)=>services.run(budget,max,low,high)};
}

test('only bound service entries in this instance run, with a bounded ordered trace even without a guest fetch',async()=>{
  const {cpu,services,run}=await setup(),other=await setup();
  services.bind(2,ArmService.From565);
  assert.equal(other.run(),1);
  assert.equal(other.services.count,0);
  assert.equal(cpu.run(100),1); // ordinary API still delegates to the caller
  cpu.reg(14,trap);
  for(const max of [0,1,63,64,65,1_200_000]){
    assert.equal(run(100,max),1);
    assert.equal(services.count,Math.min(64,max));
    assert.equal(cpu.trapState![TrapField.Steps],0);
    for(let i=0;i<services.count;i++){
      assert.equal(services.slot(i),2);
      assert.equal(services.lr(i),trap);
    }
  }
  cpu.reg(14,RETURN_ADDRESS);
  cpu.reg(13,low-4);
  assert.equal(run(),1);
  assert.equal(services.count,0);
  cpu.reg(13,low);
  cpu.setBigEndian(true);
  assert.equal(run(),1);
  assert.equal(services.count,0);
  cpu.setBigEndian(false);
  cpu.exports.memory.grow(1);
  assert.equal(run(),2);
  assert.equal(services.count,1);
});

test('mixed native and host calls preserve fetch limits, Thumb LR and the next fault',async()=>{
  const {cpu,services,run}=await setup();
  services.bind(2,ArmService.From565);
  cpu.reg(4,trap);cpu.reg(5,trap+4);
  cpu.u16(RAM_BASE,0x47a0); // BLX r4
  cpu.u16(RAM_BASE+2,0x47a0);
  cpu.u16(RAM_BASE+4,0x47a8); // BLX r5, unbound
  cpu.u16(RAM_BASE+6,0x6808); // LDR r0,[r1], r1 is null
  cpu.branch(RAM_BASE+1);
  assert.equal(run(1),0);
  assert.equal(services.count,0);
  assert.equal(cpu.reg(15),trap);
  assert.equal(run(3),1);
  assert.equal(services.count,2);
  assert.deepEqual([services.lr(0),services.lr(1)],[RAM_BASE+3,RAM_BASE+5]);
  assert.equal(cpu.trapState![TrapField.Steps],2);
  assert.equal(cpu.trapState![TrapField.PC],trap+4);
  cpu.returnFromHost(0,cpu.reg(14));
  assert.equal(run(),3);
  assert.equal(services.count,0);
  assert.equal(cpu.exports.mrp_pc(),RAM_BASE+6);
  assert.equal(cpu.exports.mrp_steps(),1);
});

test('native RGB565 round-trip, channel writes and dirty pixels match the graphics API',async()=>{
  const {cpu,services,run}=await setup();
  const addr=RAM_BASE+8;
  cpu.watchWrites(addr,4);
  function call(op:number,a:number,b=0){
    services.bind(2,op);
    cpu.reg(0,a);cpu.reg(1,b);cpu.branch(trap);
    assert.equal(run(),2);
    assert.equal(services.count,1);
    return cpu.reg(0);
  }
  for(let i=0;i<65536;i++){
    const rgb=call(ArmService.From565,i);
    assert.equal(rgb,argbFrom565(i)>>>0);
    cpu.u32(addr,rgb);
    assert.equal(call(ArmService.To565,addr),i);
  }
  for(const [i,op] of [ArmService.SetBlue,ArmService.SetGreen,ArmService.SetRed,ArmService.SetAlpha].entries()){
    cpu.dirtyPixels.fill(0);
    assert.equal(call(op,addr,0x100+i),0);
    assert.deepEqual([...cpu.dirtyPixels],[1,1]);
  }
  assert.equal(cpu.u32(addr),0x03020100);
  cpu.reg(0,RAM_BASE+cpu.size-2);cpu.branch(trap);
  assert.equal(run(),1);
  assert.equal(services.count,0);
  assert.equal(cpu.exports.mrp_fault(),0);
});
