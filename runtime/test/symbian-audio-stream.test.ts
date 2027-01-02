import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {AudioStreams} from '../src/core/symbian/audio-stream';
import type {SymbianAudioCommand} from '../src/core/symbian/audio-player';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Descriptors} from '../src/core/symbian/descriptors';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const observer=RAM_BASE+256,settings=observer+32,buffer=settings+64,other=buffer+16,bytes=other+16;
const dll='mediaclientaudiostream.dll';
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x4000,RAM_BASE+cpu.size);
  const calls:number[][]=[],commands:SymbianAudioCommand[]=[];
  const callback={on:(_slot:number)=>{}};
  const invoke=async(address:number,self:number,...args:number[])=>{
    assert.equal(self,observer);
    calls.push([address-100,...args]);
    callback.on(address-100);
    return 0;
  };
  const owner=new ActiveScheduler(cpu,invoke);
  const service=new AudioStreams(cpu,new Descriptors(cpu),n=>heap.alloc(n),a=>heap.free(a,0),
    (_,slot)=>1000+slot,invoke,reason=>{throw Error('Leave '+reason);},command=>commands.push(command));
  cpu.u32(observer,observer+4);
  for(let n=0;n<3;n++)cpu.u32(observer+4+n*4,100+n);
  cpu.reg(0,observer);
  const schedule=owner.schedule.bind(owner);
  const stream=service.call(dll,3,owner,schedule) as number;
  function call(slot:number,b=0,c=0,library='CMdaAudioOutputStream'){
    cpu.reg(0,stream);cpu.reg(1,b);cpu.reg(2,c);
    if(library!==dll)assert.equal(cpu.u32(cpu.u32(stream)+4*slot),1000+slot);
    return service.call(library,slot,owner,schedule);
  }
  function descriptor(address:number,size:number){
    cpu.u32(address,0x10000000|size);cpu.u32(address+4,bytes);
    return address;
  }
  return {cpu,heap,call,owner,descriptor,calls,commands,callback,service};
}

test('the PCM sink offers no hardware resource arbitration or private interfaces',async()=>{
  const {call,owner,calls,commands}=await setup();
  for(const n of [14,15,16])assert.equal(call(n,observer,0,dll),-5);
  assert.equal(call(17,0x12345678,0,dll),0);
  await owner.runSlice();
  assert.deepEqual(calls,[]);
  assert.deepEqual(commands,[]);
  call(1);
  assert.equal(call(14,0,0,dll),undefined);
});

test('PCM16 virtual time, settings package, stereo interleave and underflow after reentrant WriteL',async()=>{
  const {cpu,heap,call,owner,descriptor,calls,commands,callback}=await setup();
  [0x2000002c,44,settings,0x10003949,0x10003958,0,0,0,0,0,0].forEach((v,i)=>cpu.u32(settings+i*4,v));
  call(4,settings);
  assert.equal(calls.length,0);
  await owner.runSlice(60,0);
  assert.deepEqual(calls,[[0,0]]);
  assert.equal(call(7,0,0,dll),0x36315020);
  call(3,0x100,0x04000000);
  call(7,120);assert.equal(call(6),100);
  call(7,45);
  cpu.write(bytes,Uint8Array.of(0,128,0,64));
  callback.on=slot=>{if(slot===1&&calls.length===2)call(9,descriptor(other,64));};
  call(9,descriptor(buffer,6400));
  assert.throws(()=>call(2,0x36315020,0,dll),/-16/);
  assert.equal(commands.length,1);
  const first=commands[0];
  assert.ok(first.action==='pcm');
  assert.deepEqual([first.channels,first.rate,first.level,first.samples.length],[2,16000,45,1600]);
  assert.deepEqual([...first.samples.slice(0,2)],[-1,.5]);
  await owner.runSlice(60,50000);
  assert.equal(cpu.u32(call(11) as number),50000);
  assert.equal(call(5,0,0,dll),3200);
  assert.equal(calls.length,1);
  await owner.runSlice(60,50000);
  assert.equal(commands.length,3);
  assert.ok(commands.every(command=>command.serial===first.serial));
  assert.deepEqual(calls,[[0,0],[1,0,buffer]]);
  await owner.runSlice(60,1000);
  assert.deepEqual(calls,[[0,0],[1,0,buffer],[1,0,other],[2,-10]]);
  assert.equal(call(5,0,0,dll),6464);
  assert.equal(cpu.u32(call(11) as number),0);
  call(1);
  assert.equal(heap.allocations.size,0);
});

test('Stop returns queued descriptors in order, destructor and thread exit suppress stale callbacks',async()=>{
  for(const end of ['stop','delete','exit']){
    const {owner,service,call,calls,commands,descriptor}=await setup();
    call(4);
    await owner.runSlice();
    call(9,descriptor(buffer,320));
    call(9,descriptor(other,160));
    if(end==='stop'){
      await call(10);
      await call(10);
    }else if(end==='delete')call(1);
    else service.closeThread(owner);
    await owner.runSlice();
    assert.deepEqual(calls,end==='stop'?[[0,0],[1,-39,buffer],[1,-39,other],[2,-3]]:[[0,0]]);
    assert.deepEqual(commands.map(c=>c.action),['pcm','pcm-stop']);
  }
});

test('empty WriteL participates in the FIFO without an empty Web Audio block',async()=>{
  const {call,owner,descriptor,calls,commands}=await setup();
  call(4);
  await owner.runSlice();
  call(9,descriptor(buffer,0));
  call(9,descriptor(other,160));
  assert.deepEqual(commands,[]);
  await owner.runSlice(2,0);
  assert.deepEqual(calls,[[0,0],[1,0,buffer]]);
  assert.equal(commands.length,1);
  await owner.runSlice(3,10000);
  assert.deepEqual(calls,[[0,0],[1,0,buffer],[1,0,other],[2,-10]]);
  assert.equal(call(5,0,0,dll),160);
});

test('Open failure does not leak data, invalid format and incomplete PCM frames fail before dispatch',async()=>{
  const {owner,call,calls,commands,descriptor}=await setup();
  call(4,settings);
  await owner.runSlice();
  assert.deepEqual(calls,[[0,-5]]);
  assert.throws(()=>call(9,descriptor(buffer,4)),/-18/);
  assert.throws(()=>call(3,2),/-5/);
  assert.throws(()=>call(2,0x1234,0,dll),/-5/);
  call(3,0x4000,0x04000000);
  call(4);
  await owner.runSlice();
  assert.throws(()=>call(9,descriptor(buffer,2)),/-6/);
  assert.deepEqual(commands,[]);
  call(1);
});

test('WriteL before OpenComplete waits for the open observer and preserves the pending PCM format',async()=>{
  const {call,owner,descriptor,calls,commands,callback}=await setup();
  call(4);
  call(3,0x4000,0x04000000);
  call(9,descriptor(buffer,1764));
  callback.on=slot=>{
    if(slot!==0)return;
    assert.deepEqual(commands,[]);
    assert.throws(()=>call(3,0x100,0x04000000),/-14/);
    assert.throws(()=>call(3,0x4000,0x02000000),/-14/);
    assert.equal(call(3,0x4000,0x04000000),0);
  };
  assert.equal(commands.length,0);
  assert.equal(calls.length,0);
  await owner.runSlice(1,0);
  assert.deepEqual(calls,[[0,0]]);
  assert.equal(commands.length,1);
  const first=commands[0];
  assert.ok(first.action==='pcm');
  assert.deepEqual([first.channels,first.rate,first.samples.length],[2,44100,882]);
  await owner.runSlice(10,10000);
  assert.deepEqual(calls,[[0,0],[1,0,buffer],[2,-10]]);
});

test('pending opens cannot emit after a failed Open, Stop or stream destruction',async()=>{
  for(const end of ['failed','stop','delete']){
    const {call,owner,descriptor,calls,commands}=await setup();
    call(4,end==='failed'?settings:0);
    if(end==='failed')assert.throws(()=>call(9,descriptor(buffer,320)),/-18/);
    else{
      call(9,descriptor(buffer,320));
      await call(end==='stop'?10:1);
    }
    await owner.runSlice();
    assert.deepEqual(calls,end==='failed'?[[0,-5]]:end==='stop'?[[1,-39,buffer],[2,-3],[0,0]]:[]);
    assert.deepEqual(commands,[]);
  }
});
