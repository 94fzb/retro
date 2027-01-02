import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {LocalChunks} from '../src/core/symbian/chunks';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const page=4096,ptr=RAM_BASE+16;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+page,RAM_BASE+cpu.size);
  let handle=0;
  const state={thread:1,budget:cpu.size};
  const chunks=new LocalChunks(cpu,n=>heap.alloc(n),heap,(n,grow)=>{
    if(n>state.budget||grow&&!grow())return false;
    state.budget-=n;
    return true;
  },()=>++handle,()=>state.thread);
  function call(n:number,b=0,c=0,d=0,owner=0){
    cpu.reg(13,RAM_BASE+100);
    cpu.u32(cpu.reg(13),owner);
    cpu.reg(0,ptr);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    return chunks.call(n)!;
  }
  return {cpu,heap,state,chunks,call};
}

test('disconnected chunks reserve a stable base and commit only bounded, non-overlapping page ranges',async()=>{
  const {cpu,heap,chunks,call}=await setup();
  assert.equal(call(908,0,0,cpu.size),0);
  const base=call(1702);
  assert.equal(base,RAM_BASE+page);
  assert.equal(heap.usage.used,page);
  assert.equal(call(1707),cpu.size);
  assert.equal(call(1703),0);
  assert.equal(call(1706,page-1,2),0);
  assert.equal(call(1703),page*2);
  assert.equal(heap.usage.used,page*2);
  cpu.u32(base+page,123);
  assert.equal(call(1706,page,2*page),-11);
  assert.equal(cpu.u32(base+page),123);
  assert.equal(call(1703),page*2);
  assert.equal(call(1706,3*page,1),0);
  assert.equal(call(1703),page*3);
  assert.equal(heap.usage.used,page*4);
  assert.equal(call(1709,page,2*page),0);
  assert.equal(call(1703),page*2);
  assert.equal(call(1708,page+1),page);
  assert.equal(cpu.u32(base+page),0);
  assert.equal(call(1709,page,3*page),0);
  assert.equal(heap.usage.used,page);
  assert.equal(call(1702),base);
  assert.equal(call(1709,0,page),0);
  assert.equal(call(1703),0);
  assert.equal(chunks.close(cpu.u32(ptr)),true);
  assert.equal(heap.usage.used,0);
  assert.equal(call(1702),0);
  assert.equal(call(1703),-8);
});

test('failed disconnected growth never moves a neighbor or changes the page map and budget',async()=>{
  const {cpu,heap,state,call}=await setup();
  assert.equal(call(908,4,1,8*page),-6);
  assert.equal(call(908,0,0,8*page,2),-6);
  assert.equal(call(908,0,0,cpu.size+1),-4);
  assert.equal(heap.usage.used,0);
  assert.equal(call(908,page,2*page,8*page),0);
  assert.equal(call(908,0,0,2*page),-14);
  assert.equal(call(1706,8*page,1),-6);
  assert.equal(call(1708,0),-6);
  assert.equal(call(1709,1,-1),-6);
  assert.equal(call(1704,0),-2);
  const neighbor=heap.alloc(page);
  cpu.u32(neighbor,456);
  assert.equal(call(1706,2*page,page),-4);
  assert.equal(state.budget,cpu.size);
  assert.equal(call(1703),page);
  assert.equal(cpu.u32(neighbor),456);
  heap.free(neighbor);
  state.budget=page;
  assert.equal(call(1706,3*page,page),-4);
  assert.equal(call(1706,2*page,page),0);
  assert.equal(call(1703),page*2);
  assert.equal(state.budget,0);
});

test('double-ended adjustments preserve intersection, thread ownership enforces lookup and cleanup',async()=>{
  const {cpu,heap,state,chunks,call}=await setup();
  assert.equal(call(907,page,3*page,4*page,1),0);
  const base=call(1702);
  cpu.u32(base+2*page,987);
  assert.equal(call(1700,2*page,3*page+1),0);
  assert.equal(call(1705),2*page);
  assert.equal(call(1701),4*page);
  assert.equal(call(1703),2*page);
  assert.equal(cpu.u32(base+2*page),987);
  assert.equal(call(1700,3*page,2*page),-6);
  assert.equal(call(1704,page),-2);
  state.thread=2;
  assert.equal(call(1702),0);
  assert.equal(chunks.close(cpu.u32(ptr)),false);
  chunks.closeOwned();
  assert.equal(heap.usage.used,4*page);
  state.thread=1;
  chunks.closeOwned();
  assert.equal(heap.usage.used,0);
  assert.equal(call(905,1,2*page),0);
  assert.equal(call(1703),page);
  state.thread=2;
  assert.equal(call(1704,page+1),0);
  assert.equal(call(1701),2*page);
  assert.equal(call(1700,page,2*page),-2);
  assert.equal(call(1706,page,1),-2);
  assert.equal(chunks.close(cpu.u32(ptr)),true);
});
