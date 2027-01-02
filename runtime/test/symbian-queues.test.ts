import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {queueCall} from '../src/core/symbian/queues';

// EABI ordinals and intrusive link layouts from euseru.def and us_que.cpp.
const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const queue=RAM_BASE+0x100,iter=queue+32,a=queue+128,b=a+64,c=b+64;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  function call(n:number,self=queue,item=0){
    cpu.reg(0,self);cpu.reg(1,item);
    return queueCall(cpu,n);
  }
  const words=(address:number,count=3)=>Array.from({length:count},(_,i)=>cpu.u32(address+i*4));
  return {cpu,call,words};
}

test('TSglQueBase tracks head and last link through middle, tail and final removal',async()=>{
  const {call,words}=await setup();
  assert.equal(call(174,queue,8),queue);
  assert.deepEqual(words(queue),[0,queue,8]);
  assert.equal(call(1522),1);
  for(const item of [a,b,c])assert.equal(call(172,queue,item),0);
  assert.equal(call(1522),0);
  assert.deepEqual(words(queue),[a+8,c+8,8]);
  assert.equal(call(171,queue,b),0);
  assert.deepEqual(words(a+8,1),[c+8]);
  assert.equal(call(171,queue,c),0);
  assert.deepEqual(words(queue),[a+8,a+8,8]);
  assert.equal(call(171,queue,a),0);
  assert.deepEqual(words(queue),[0,queue,8]);
  call(172,queue,b);
  call(170);
  assert.deepEqual(words(queue),[0,queue,8]);
});

test('TSglQueIterBase returns objects, tolerates removing the previous item and rewinds after null',async()=>{
  const {call,words}=await setup();
  call(174,queue,12);
  call(172,queue,a);call(172,queue,b);
  assert.equal(call(413,iter,queue),iter);
  assert.deepEqual(words(iter),[12,queue,a+12]);
  assert.equal(call(412,iter),a);
  call(171,queue,a);
  assert.equal(call(412,iter),b);
  assert.equal(call(412,iter),0);
  assert.equal(call(412,iter),0);
  assert.equal(call(409,iter),0);
  assert.equal(call(412,iter),b);
});

test('TDblQueBase head, tail and link-level AddBefore maintain a circular chain',async()=>{
  const {call,words}=await setup();
  assert.equal(call(154,queue,8),queue);
  assert.equal(call(1521),1);
  assert.deepEqual(words(queue),[queue,queue,8]);
  assert.equal(call(152,queue,c),0);
  assert.equal(call(149,queue,a),0);
  assert.equal(call(401,b+8,c+8),0);
  assert.equal(call(1521),0);
  assert.deepEqual(words(queue),[a+8,c+8,8]);
  assert.deepEqual(words(a+8,2),[b+8,queue]);
  assert.deepEqual(words(b+8,2),[c+8,a+8]);
  assert.deepEqual(words(c+8,2),[queue,b+8]);
  assert.equal(call(158,b+8),0);
  assert.equal(call(158,b+8),0);
  assert.deepEqual(words(b+8,1),[0]);
  assert.deepEqual(words(a+8,2),[c+8,queue]);
  assert.deepEqual(words(c+8,2),[queue,a+8]);
  call(158,c+8);call(158,a+8);
  assert.equal(call(1521),1);
  call(149,queue,b);call(151);
  assert.deepEqual(words(queue),[queue,queue,8]);
});

test('TDblQueIterBase uses signed offsets and stops in both directions at the sentinel',async()=>{
  const {call}=await setup();
  call(154,queue,-8);
  call(152,queue,a);call(152,queue,b);
  assert.equal(call(398,iter,queue),iter);
  assert.equal(call(394,iter),a);
  assert.deepEqual([call(396,iter),call(396,iter),call(396,iter)],[a,b,0]);
  assert.equal(call(394,iter),0);
  assert.equal(call(397,iter),0);
  assert.deepEqual([call(395,iter),call(395,iter),call(395,iter)],[b,a,0]);
  assert.equal(call(392,iter),0);
  assert.equal(call(394,iter),a);
});

test('base object queue constructors and iterators match their complete object variants',async()=>{
  const {call,words}=await setup();
  for(const [ctor,iterCtor,next,append,head] of [[156,399,396,152,queue],[176,414,412,172,0]]){
    assert.equal(call(ctor,queue,8),queue);
    call(append,queue,a);
    call(iterCtor,iter,queue);
    assert.equal(call(next,iter),a);
    assert.equal(call(next,iter),0);
    for(const zero of [ctor-1,ctor+1]){
      call(zero,queue,3);
      assert.deepEqual(words(queue),[head,queue,0]);
    }
  }
});

test('intrusive queues reject misalignment, invalid guest links, absent items and cyclic scans',async()=>{
  const {cpu,call}=await setup();
  for(const ctor of [154,156,174,176])assert.throws(()=>call(ctor,queue,2),/未对齐/);
  call(174,queue,4);
  assert.throws(()=>call(172,queue,RAM_BASE+cpu.size-4),/越界/);
  assert.throws(()=>call(171,queue,b),/缺少/);
  call(172,queue,a);
  cpu.u32(a+4,a+4);
  assert.throws(()=>call(171,queue,b),/预算/);
  assert.equal(call(0),undefined);
});
