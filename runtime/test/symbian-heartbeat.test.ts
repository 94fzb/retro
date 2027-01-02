import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Callbacks} from '../src/core/symbian/callbacks';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const observer=RAM_BASE+256,table=observer+8,beat=observer+32,sync=observer+36;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+1024,RAM_BASE+8192);
  const calls:number[]=[];
  const hooks={run:async()=>{}};
  function virtual(library:string,n:number){
    assert.equal(library,'CHeartbeat');
    return TRAP_BASE+n*4;
  }
  async function invoke(address:number,self:number):Promise<number>{
    if(address>=TRAP_BASE){
      cpu.reg(0,self);
      const result=await callbacks.call('CHeartbeat',(address-TRAP_BASE)/4);
      assert.notEqual(result,undefined);
      return result!;
    }
    assert.equal(self,observer);
    calls.push(address);
    await hooks.run();
    return 0;
  }
  const scheduler=new ActiveScheduler(cpu,invoke);
  const callbacks=new Callbacks(cpu,scheduler,n=>heap.alloc(n),p=>heap.free(p),virtual,invoke);
  function call(n:number,self:number,b=0,c=0){
    cpu.reg(0,self);cpu.reg(1,b);cpu.reg(2,c);
    return callbacks.call('euser.dll',n);
  }
  cpu.u32(observer,table);cpu.u32(table,beat);cpu.u32(table+4,sync);
  return {cpu,heap,calls,hooks,scheduler,call,invoke};
}

test('CHeartbeat locks to the guest second, synchronizes its first event and re-arms before Beat',async()=>{
  const {cpu,heap,calls,hooks,scheduler,call,invoke}=await setup();
  scheduler.alignSeconds(123125);
  const timer=(await call(10,-10))!;
  assert.equal(cpu.u32(timer+20)|0,-10);
  assert.equal(await call(12,timer,12,observer),undefined);
  assert.equal(await call(12,timer,2,observer),0); // 3/12, 125 ms from now
  await assert.rejects(call(12,timer,3,observer),/活动对象/);
  assert.equal((await scheduler.runSlice(2,124999)).callbacks,0);
  assert.equal((await scheduler.runSlice(2,1)).nextDueUs,1125000);
  assert.deepEqual(calls,[sync]);
  hooks.run=async()=>{
    assert.equal(cpu.u32(timer+8)&3,3);
    await invoke(cpu.u32(cpu.u32(timer)+4),timer);
  };
  assert.equal((await scheduler.runSlice(2,2000000)).callbacks,1);
  assert.deepEqual(calls,[sync,beat]);
  assert(!heap.allocations.has(timer));
});

test('CHeartbeat skips missed deadlines and cancels cleanly instead of catching up a burst',async()=>{
  const {cpu,calls,scheduler,call}=await setup();
  const timer=(await call(9,0))!;
  await call(12,timer,11,observer);
  assert.equal((await scheduler.runSlice(1,1000000)).callbacks,1);
  await scheduler.after(2500000);
  assert.equal((await scheduler.runSlice(4,0)).nextDueUs,4000000);
  assert.deepEqual(calls,[sync,beat]);
  assert.equal((await scheduler.runSlice(4,500000)).callbacks,1);
  assert.deepEqual(calls,[sync,beat,sync]);
  await scheduler.call(1088,timer);
  assert.equal((await scheduler.runSlice()).state,'idle');
  assert.equal(cpu.u32(timer+4)|0,-3);
  await call(15,timer);
});

test('RTimer::Lock rejects duplicate pending requests and aligns ticks on both sides of the second',async()=>{
  const {scheduler,cpu}=await setup();
  const handle=RAM_BASE+80,status=handle+8;
  scheduler.alignSeconds(999);
  await scheduler.call(925,handle);
  await scheduler.call(927,handle,status,0);
  await assert.rejects(scheduler.call(927,handle,status,0),/重复启动/);
  assert.equal((await scheduler.runSlice(4,0)).nextDueUs,84333);
  await scheduler.runSlice(4,84333);
  assert.equal(cpu.u32(status)|0,-2);
  await scheduler.call(927,handle,status,0);
  await scheduler.runSlice(4,1000000);
  assert.equal(cpu.u32(status),0);
  await scheduler.call(927,handle,status,0);
  scheduler.close(cpu.u32(handle));
  assert.equal(cpu.u32(status)|0,-3);
});
