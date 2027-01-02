import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Lbs} from '../src/core/symbian/lbs';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const server=RAM_BASE+128,client=server+16,info=client+32,position=info+120;
const options=position+88,moduleInfo=options+72,moduleStatus=moduleInfo+456,status=moduleStatus+32;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),lbs=new Lbs(cpu);
  cpu.fill(server,0xcc,status+8-server);
  const call=(n:number,...args:number[])=>{
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return lbs.call(n);
  };
  return {cpu,call};
}

test('LBS position values default to no fix, and coordinate getters return soft-float words',async()=>{
  const {cpu,call}=await setup();
  assert.equal(call(28,info),info);
  assert.equal(call(214,position),position);
  assert.deepEqual([0,4,8,12,112].map(i=>cpu.u32(info+i)),[1,112,0,1,0xcccccccc]);
  assert.deepEqual(cpu.read(info+32,80),cpu.read(position,80));
  assert.equal(cpu.u32(position+80),0xcccccccc);
  assert.equal(cpu.u32(position+20),0x101faa29);
  for(const ordinal of [223,225]){
    assert.equal(call(ordinal,position),0);
    assert.equal(cpu.reg(1),0x7ff80000);
  }
  for(const offset of [16,28,32])assert.equal(cpu.u32(position+offset),0x7fc00000);
  const words=[0x11223344,0x40112233,0x55667788,0xc0301234];
  words.forEach((value,i)=>cpu.u32(info+32+4*i,value));
  assert.equal(call(226,info,position),0);
  assert.deepEqual([call(223,position),cpu.reg(1),call(225,position),cpu.reg(1)],words);
  assert.equal(cpu.u32(position+80),0xcccccccc);
});

test('LBS module, status and update options respect the EABI object boundaries and aligned timeout',async()=>{
  const {cpu,call}=await setup();
  for(const [n,ptr,size] of [[80,moduleInfo,452],[140,moduleStatus,24],[152,options,64]]){
    assert.equal(call(n,ptr),ptr);
    assert.deepEqual([cpu.u32(ptr),cpu.u32(ptr+4),cpu.u32(ptr+size)],[1,size,0xcccccccc]);
  }
  assert.deepEqual([16,20,152,156].map(i=>cpu.u32(moduleInfo+i)),[0x30000000,64,1,188]);
  for(const n of [257,258,262])assert.equal(call(n,moduleInfo),0);
  assert.equal(call(276,moduleStatus),0);
  assert.equal(call(180,options,0xdeadbeef,5000000,1),0);
  assert.deepEqual([12,16,20,24].map(i=>cpu.u32(options+i)),[0,5000000,1,0]);
  assert.throws(()=>call(180,options,0,0,-1),/负数/);
});

test('unavailable LBS completes the request without overwriting a position or claiming a module',async()=>{
  const {cpu,call}=await setup();
  assert.equal(call(49,server),server);
  assert.equal(cpu.u32(server+12),0xcccccccc);
  assert.equal(call(48,server),-5);
  assert.equal(call(237,server,status),-18);
  assert.equal(cpu.u32(status),0);
  assert.equal(call(238,server,moduleStatus,1),-18);
  assert.equal(call(241,server,0,moduleInfo),-18);
  assert.equal(call(15,client),client);
  assert.equal(cpu.u32(client+24),0xcccccccc);
  for(const n of [7,8,10,11])assert.equal(call(n,client,server),-18);
  cpu.u32(status,0x80000001);
  cpu.u32(status+4,3);
  assert.equal(call(219,client,info,status),0);
  assert.equal(cpu.u32(status)|0,-18);
  assert.equal(cpu.u32(status+4),1);
  assert.ok(cpu.read(info,112).every(v=>v===0xcc));
  assert.equal(call(13,client),0);
  assert.equal(call(47,server),0);
});
