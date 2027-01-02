import test from 'node:test';
import assert from 'node:assert/strict';
import {NesMachine,inspectRom,validateBattery} from '../src/core/nes/machine.js';
import {makeNesFixture} from './nes-fixture.js';

test('NES rejects truncated, unsupported format, PAL and unknown mapper ROMs',()=>{
  assert.throws(()=>inspectRom(new Uint8Array(20)),/iNES/);
  const valid=makeNesFixture();assert.equal(inspectRom(valid).mapper,0);
  assert.throws(()=>inspectRom(valid.slice(0,100)),/不完整/);
  for(const [index,value,match] of [[7,8,/2.0/],[9,1,/PAL/],[7,1,/街机/]]){const bytes=valid.slice();bytes[index]=value;assert.throws(()=>inspectRom(bytes),match);}
  const unsupported=valid.slice();unsupported[6]=0xf0;unsupported[7]=0xf0;assert.throws(()=>new NesMachine(unsupported),/Mapper 255/);
  assert.throws(()=>validateBattery([1]),/格式/);assert.throws(()=>validateBattery(Array(8192).fill(256)),/格式/);
});
test('real 6502 ROM produces pixels, audible PCM and both controllers alter emulated state',()=>{
  const machine=new NesMachine(makeNesFixture());let frame;
  for(let i=0;i<8;i++)frame=machine.step();
  assert.equal(frame.rgba.length,256*240*4);assert.ok(new Set(frame.rgba).size>3);
  assert.ok(frame.samples.length>1000);assert.ok(frame.samples.some(n=>Math.abs(n)>.01));
  const previous=frame.rgba.slice(),count=machine.nes.cpu.mem[0x21];
  machine.input(0,true);machine.input(7,true);machine.input(9,true);
  for(let i=0;i<3;i++)frame=machine.step();
  assert.equal(machine.nes.cpu.mem[0],1);assert.equal(machine.nes.cpu.mem[9],1);
  assert.ok(machine.nes.cpu.mem[0x21]>count);assert.notDeepEqual(frame.rgba,previous);assert.ok(frame.battery);
  machine.release();machine.step();machine.step();assert.equal(machine.nes.cpu.mem[0],0);assert.equal(machine.nes.cpu.mem[9],0);
});

test('the cartridge sees simultaneous short taps between frames exactly once on both pads',()=>{
  const machine=new NesMachine(makeNesFixture());
  for(let i=0;i<10;i++)machine.step();
  const mem=machine.nes.cpu.mem;
  for(let i=0;i<10;i++){
    const before=mem[0x20],count=mem[0x22];
    for(const button of [0,2,3,7,9,12]){
      machine.input(button,true);
      machine.input(button,false);
    }
    machine.step();
    if(mem[0x20]===before)machine.step();
    for(const button of [0,2,3,7,9,12])assert.equal(mem[button],1);
    machine.step();machine.step();
    for(const button of [0,2,3,7,9,12])assert.equal(mem[button],0);
    assert.equal(mem[0x22],count+1,'only one 2P B poll per tap');
  }
});

test('a missed poll gets one more frame and repeated reads during that frame agree',()=>{
  const machine=new NesMachine(makeNesFixture()),pad=machine.nes.controllers[1];
  machine.input(0,true);machine.input(0,false);
  pad.clock(); // No controller read during the first frame.
  pad.clock();
  assert.equal(pad.read(0),0x41);
  assert.equal(pad.read(0),0x41);
  pad.clock();
  assert.equal(pad.read(0),0x40);
});

test('reversing direction, cancelling contacts and restoring do not replay previous taps',()=>{
  const machine=new NesMachine(makeNesFixture());
  const pad=machine.nes.controllers[1];
  for(let i=0;i<8;i++)machine.step();
  const saved=machine.snapshot();
  machine.input(6,true);machine.input(6,false);machine.input(7,true);
  machine.step();
  assert.equal(pad.read(6),0x40);
  assert.equal(pad.read(7),0x41);
  machine.step();
  assert.equal(pad.read(7),0x41);
  machine.input(7,false);
  for(const clear of [()=>machine.release(),()=>machine.restore(saved)]){
    machine.input(0,true);machine.input(0,false);
    clear();machine.step();
    assert.equal(pad.read(0),0x40);
  }
  machine.input(1,true);machine.input(1,false);
  pad.clock();pad.clock();pad.clock();
  assert.equal(pad.read(1),0x40,'a game that ignored input does not see stale taps');
});
test('battery survives a fresh machine and JSON snapshots restore deterministic progress',()=>{
  const bytes=makeNesFixture(),machine=new NesMachine(bytes);for(let i=0;i<8;i++)machine.step();
  machine.input(7,true);for(let i=0;i<4;i++)machine.step();machine.release();
  const count=machine.nes.cpu.mem[0x6000],battery=Array.from(machine.ram());assert.ok(count>0);
  const restored=new NesMachine(bytes,battery);for(let i=0;i<8;i++)restored.step();assert.equal(restored.nes.cpu.mem[0x21],count);
  const state=JSON.parse(JSON.stringify(machine.snapshot()));
  machine.input(7,true);for(let i=0;i<5;i++)machine.step();assert.notEqual(machine.nes.cpu.mem[0x21],count);
  machine.restore(state);assert.equal(machine.nes.cpu.mem[0x21],count);assert.equal(machine.nes.controllers[1].state[7],0x40);
  const a=machine.step();restored.restore(state);const b=restored.step();assert.deepEqual(a.rgba,b.rgba);assert.deepEqual(a.samples,b.samples);
  const broken=structuredClone(state);broken.state.cpu.mem=[];assert.throws(()=>machine.restore(broken),/数组/);
  assert.throws(()=>machine.restore({...state,engine:'old'}),/版本/);machine.step();
});

test('an early PPU snapshot restores after the first tile has been rendered',()=>{
  const machine=new NesMachine(makeNesFixture());
  machine.step();
  const early=machine.snapshot();
  for(let i=0;i<10;i++)machine.step();
  assert.equal(early.state.ppu.curNt,null);
  assert.equal(typeof machine.snapshot().state.ppu.curNt,'number');
  machine.restore(early);
  assert.equal(machine.snapshot().state.ppu.curNt,null);
  machine.step();
});
