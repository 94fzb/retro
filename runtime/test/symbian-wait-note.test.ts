import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {WaitNotes} from '../src/core/symbian/wait-note';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const task=RAM_BASE+0x100,table=task+4;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const scheduler=new ActiveScheduler(cpu,async()=>0);
  const trace:number[]=[];
  let done=false;
  cpu.u32(task,table);
  for(let i=0;i<5;i++)cpu.u32(table+4*i,100+i);
  const notes=new WaitNotes(cpu,n=>heap.alloc(n),p=>heap.free(p),(_,n)=>n,
    async(addr,self,code)=>{
      assert.equal(self,task);
      trace.push(addr);
      if(addr===103)assert.equal(code,-1);
      return Number(addr===101&&done);
    },async(run,self,slot)=>{
      assert.equal(self,task);
      assert.equal(slot,4);
      await run();
    });
  const call=(n:number,pause=async()=>false)=>notes.call(n,scheduler,pause);
  const ptr=call(1515) as number;
  cpu.reg(0,ptr);cpu.reg(2,task);
  return {cpu,ptr,heap,scheduler,trace,call,finish:()=>{done=true;}};
}

test('wait notes run background work, pump the current scheduler and restore its outer loop',async()=>{
  const {cpu,ptr,heap,scheduler,trace,call,finish}=await setup();
  scheduler.schedule(0,async()=>{
    scheduler.schedule(10,async()=>finish());
    assert.equal(await call(1516,async()=>{
      const slice=await scheduler.runSlice(8,10);
      assert.equal(slice.callbacks,1);
      return false;
    }),1);
  });
  assert.equal((await scheduler.runSlice(1,0)).callbacks,1);
  assert.deepEqual(trace.slice(-4),[101,100,101,102]);
  assert.equal(trace.filter(v=>v===100).length,32);
  assert.equal(call(cpu.u32(cpu.u32(ptr)+4)),0);
  assert(!heap.allocations.has(ptr));
});

test('cancel notifies the task before completion and an interrupted wait can unwind',async()=>{
  const {ptr,heap,call,trace}=await setup();
  await assert.rejects(async()=>call(1517,async()=>{throw Error('closed');}),/closed/);
  assert.equal(await call(1517,async()=>true),0);
  assert.deepEqual(trace.slice(-3),[103,101,102]);
  assert.equal(call(1519),ptr);
  assert(heap.allocations.has(ptr));
  assert.equal(call(1517),undefined);
});
