import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/mrp/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Descriptors} from '../src/core/symbian/descriptors';
import {MidiClients} from '../src/core/symbian/midi-client';
import {AudioEngine} from '../src/platform/audio';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const observer=RAM_BASE+64,table=observer+8,callback=table+8,source=RAM_BASE+128,out=source+64,sp=RAM_BASE+2048;
// SMF format 0, one end-of-track event at 10 ms, no notes.
const bytes=Uint8Array.of(77,84,104,100,0,0,0,6,0,0,0,1,0,100,77,84,114,107,0,0,0,4,2,255,47,0);

async function setup(engine?:AudioEngine){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  cpu.reg(13,sp);cpu.u32(observer,table);cpu.u32(table,callback);
  cpu.u32(source,0x30000000|bytes.length);cpu.u32(source+4,bytes.length);cpu.write(source+8,bytes);
  const calls:number[][]=[];
  async function invoke(addr:number,target:number,old:number,next:number,time:number){
    assert.deepEqual([addr,target],[callback,observer]);
    calls.push([old,next,cpu.u32(time),cpu.argument(4)|0]);
    return 0;
  }
  const clock=new ActiveScheduler(cpu,async()=>0);
  const midi=new MidiClients(cpu,new Descriptors(cpu),{readResource:name=>name===source?bytes:-1},
    n=>heap.alloc(n),p=>heap.free(p,0),(_name,slot)=>TRAP_BASE+slot*4,invoke,
    code=>{throw Error('leave '+code);},engine?event=>engine.handle(structuredClone(event,{
      transfer:event.action==='create'?[event.bytes.buffer]:[],
    })):undefined);
  function call(n:number,a:number,b=0,c=0){
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
    return midi.call('midiclient.dll',n,clock);
  }
  const id=call(31,observer)!;
  return {call,clock,cpu,heap,calls,id,midi,advance:(us=0)=>clock.runSlice(32,us)};
}

test('MIDI descriptor ownership, scheduler, observer ABI and shared audio sink',async t=>{
  const engine=new AudioEngine({autoTimer:false});
  t.after(()=>engine.dispose());
  const {cpu,call,id,advance,calls}=await setup(engine);
  call(36,id,source);
  assert.deepEqual(cpu.read(source+8,bytes.length),bytes);
  assert.deepEqual(calls,[]);
  await advance();
  assert.equal(call(70,out,id),out);
  assert.equal(cpu.u32(out),10000);
  call(1,id,7);call(32,id);
  await advance(2000);
  assert.equal(call(75,id),2);
  assert.equal(call(71,out,id),out);
  assert.equal(cpu.u32(out),2000);
  const voice=engine.players.get(id);
  assert.equal(voice.song.duration,0.01);
  assert.equal(voice.level,70);
  assert.equal(voice.playing,true);
  await advance(8000);
  assert.equal(voice.playing,false);
  assert.deepEqual(calls,[[0,1,0,0],[1,2,0,0],[2,6,10000,0]]);
  assert.equal(cpu.reg(13),sp);
  call(34,id);await advance();
  assert.equal(engine.players.size,0);
  assert.deepEqual(calls.at(-1),[6,0,0,0]);
});

test('file play with seek, repeat silence and stop works without an audio device',async()=>{
  const {call,id,cpu,advance,calls}=await setup();
  call(39,id,source);await advance();
  cpu.u32(out,1000);call(3,id,1,out);
  cpu.u32(out,8000);call(28,id,out);
  call(32,id);await advance(4500);
  call(71,out,id);
  assert.equal(cpu.u32(out),1500);
  cpu.u32(out,0);call(33,id,out);
  await advance(50000);
  assert.deepEqual(calls,[[0,1,0,0],[1,2,0,0],[2,1,1500,0]]);
  call(71,out,id);assert.equal(cpu.u32(out),1500);
});

test('file and empty-buffer errors are asynchronous, thread exit cancels queued callbacks',async()=>{
  const {midi,clock,cpu,call,id,advance,calls,heap}=await setup();
  call(39,id,0);await advance();
  cpu.u32(source,0x30000000);call(36,id,source);await advance();
  assert.deepEqual(calls,[[0,0,0,-1],[0,0,0,-5]]);
  assert.throws(()=>call(70,out,id),/leave -18/);
  call(39,id,source);
  midi.closeThread(clock);
  assert.equal(heap.allocations.has(id),false);
  assert.equal((await advance(20000)).callbacks,0);
  assert.equal(call(75,id),undefined);
});
