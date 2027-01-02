import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Callbacks} from '../src/core/symbian/callbacks';
import {pending} from '../src/core/symbian/request-status';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const pair=RAM_BASE+256,fn=pair+129;

async function setup(kind='CAsyncCallBack'){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+1024,RAM_BASE+8192);
  const calls:number[][]=[];
  const hooks={run:async (_data:number)=>{}};
  function virtual(library:string,n:number){
    if(library==='euser.dll')assert.equal(n,2129);
    else assert.equal(library,kind);
    return TRAP_BASE+n*4;
  }
  async function invoke(address:number,data:number):Promise<number>{
    if(address>=TRAP_BASE){
      cpu.reg(0,data);
      const result=await callbacks.call(kind,(address-TRAP_BASE)/4);
      assert.notEqual(result,undefined);
      return result!;
    }
    calls.push([address,data]);
    await hooks.run(data);
    return 1; // Unlike CIdle, a nonzero return must not rearm the request.
  }
  const scheduler=new ActiveScheduler(cpu,invoke);
  const callbacks=new Callbacks(cpu,scheduler,n=>heap.alloc(n),p=>heap.free(p),virtual,invoke);
  function call(n:number,self:number,b=0,c=0,library='euser.dll'){
    cpu.reg(0,self);cpu.reg(1,b);cpu.reg(2,c);
    return callbacks.call(library,n);
  }
  return {cpu,heap,calls,hooks,scheduler,call,invoke};
}

test('CEnvironmentChangeNotifier delivers the initial flags once and waits until cancelled',async()=>{
  const {cpu,heap,calls,hooks,scheduler,call}=await setup('CEnvironmentChangeNotifier');
  const notify=(n:number,self:number,b=0)=>call(n,self,b,0,'bafl.dll');
  cpu.u32(pair,fn);cpu.u32(pair+4,12);
  const ptr=(await notify(243,10,pair))!;
  assert.ok(heap.allocations.has(ptr));
  assert.equal(cpu.u32(ptr+20),10);
  assert.equal(cpu.u32(ptr+32),fn);
  cpu.u32(pair+4,42);
  assert.equal(await notify(242,ptr,pair),0);
  cpu.fill(pair,0,8);
  hooks.run=async data=>{
    assert.equal(data,42);
    assert.equal(cpu.u32(ptr+28),0x1ff);
    assert.equal(cpu.u32(ptr+4),pending);
    assert.equal(cpu.u32(ptr+8)&1,1);
  };
  assert.equal(await notify(244,ptr),0);
  assert.equal(await notify(242,ptr,pair),-14);
  assert.deepEqual(calls,[]);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.deepEqual(calls,[[fn,42]]);
  assert.equal(cpu.u32(ptr+28),0);
  await scheduler.call(1088,ptr);
  assert.equal(cpu.u32(ptr+8)&1,0);
  await notify(244,ptr);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  await notify(245,ptr);
  assert.ok(!heap.allocations.has(ptr));
  assert.equal(await notify(244,ptr),undefined);
});

test('CAsyncCallBack copies the callback, coalesces requests and respects active object priority',async()=>{
  const {cpu,heap,calls,scheduler,call}=await setup();
  const low=heap.alloc(48),high=heap.alloc(40);
  cpu.u32(low+40,0x12345678);
  cpu.u32(pair,fn);cpu.u32(pair+4,low);
  assert.equal(await call(344,low,pair,-20),low);
  cpu.u32(pair,fn+4);cpu.u32(pair+4,high);
  assert.equal(await call(346,high,pair,10),high);
  cpu.fill(pair,0,8);
  assert.equal(cpu.u32(low),cpu.u32(high));
  assert.equal(cpu.u32(low+20)|0,-20);
  assert.notEqual(cpu.u32(low+12),0);
  assert.notEqual(cpu.u32(low+28),0);
  assert.equal(cpu.u32(low+40),0x12345678);
  for(const object of [low,high,low,high])assert.equal(await call(343,object),0);
  assert.equal(cpu.u32(low+4),0);
  assert.equal(cpu.u32(low+8)&3,1);
  assert.deepEqual(calls,[]);
  await assert.rejects(call(342,low,pair),/无法更改回调/);
  assert.deepEqual(await scheduler.runSlice(2,0),{state:'idle',callbacks:2,nowUs:0});
  assert.deepEqual(calls,[[fn+4,high],[fn,low]]);
  assert.equal(await call(349,low),low);
  assert.equal(await call(350,high),high);
  assert.equal(cpu.u32(low+12),0);
  assert.equal(cpu.u32(low+28),0);
  assert(heap.allocations.has(low)&&heap.allocations.has(high));
});

test('Set copies a new pair after cancellation, deleting a queued callback suppresses RunL',async()=>{
  const {cpu,heap,calls,scheduler,call,invoke}=await setup();
  const a=heap.alloc(40),b=heap.alloc(40);
  cpu.fill(a,0xff,40);
  assert.equal(await call(345,a,10),a);
  assert.equal(await call(347,b,0),b);
  assert.equal(cpu.u32(a+32),0);
  assert.equal(cpu.u32(a+36),0);
  cpu.u32(pair,fn);cpu.u32(pair+4,42);
  await call(342,a,pair);
  await call(343,a);
  await scheduler.call(1088,a);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  cpu.u32(pair+4,43);
  await call(342,a,pair);
  await call(342,b,pair);
  cpu.fill(pair,0,8);
  await call(343,a);await call(343,b);
  await call(348,b);
  assert(!heap.allocations.has(b));
  assert.equal(await call(343,b),undefined);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.deepEqual(calls,[[fn,43]]);
  await call(343,a);
  await invoke(cpu.u32(cpu.u32(a)+4),a);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert(!heap.allocations.has(a));
});

test('CAsyncCallBack clears IsActive before RunL and allows explicit requeue or self-deletion',async()=>{
  const {cpu,heap,calls,hooks,scheduler,call}=await setup();
  const object=heap.alloc(40);
  cpu.u32(pair,fn);cpu.u32(pair+4,object);
  await call(344,object,pair);
  hooks.run=async self=>{
    assert.equal(cpu.u32(self+8)&1,0);
    if(calls.length===1){
      await call(343,self);
      await call(343,self);
    }else await call(348,self);
  };
  await call(343,object);
  assert.equal((await scheduler.runSlice(1,0)).state,'budget');
  assert.equal((await scheduler.runSlice(1,0)).state,'idle');
  assert.deepEqual(calls,[[fn,object],[fn,object]]);
  assert(!heap.allocations.has(object));
});
