import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {GuestThread} from '../src/core/symbian/thread';
import {MessageQueues} from '../src/core/symbian/message-queues';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const one=RAM_BASE+128,two=one+8,three=two+8,src=three+16,dest=src+32,name=dest+32;
const status=name+256,other=status+16;

async function fixture(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x2000,RAM_BASE+0x4000);
  const des=new Descriptors(cpu);
  const hooks={entry:async()=>0,wake:async (_thread:GuestThread)=>0};
  let next=100;
  function make(id:number){
    const base=RAM_BASE+id*0x10000;
    return new GuestThread(cpu,id,heap,base,base+0x8000,()=>hooks.entry(),n=>heap.alloc(n),()=>0);
  }
  const main=make(1),worker=make(2);
  const queues=new MessageQueues(cpu,des,n=>heap.alloc(n),p=>heap.free(p),()=>++next,t=>hooks.wake(t));
  des.initBuf16(name,90);
  function input(text:string){des.write16(name,text);return name;}
  function call(thread:GuestThread,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.reg(13,RAM_BASE+0x5000);
    cpu.u32(cpu.reg(13),args[4]??0);
    return queues.call(n,thread);
  }
  return {cpu,heap,call,queues,input,main,worker,hooks};
}

test('RMsgQueueBase wraps FIFO slots, copies messages, reports overflow and waits for a full-size receive',async()=>{
  const {cpu,heap,call,main,queues}=await fixture();
  const left=heap.left;
  assert.equal(await call(main,309,one,2,8,0),0);
  assert.equal(heap.left,left-16);
  assert.equal(await call(main,310,one),8);
  cpu.u32(src,10);cpu.u32(src+4,12345);
  assert.equal(await call(main,320,one,src,8),0);
  cpu.u32(src,20);
  assert.equal(await call(main,312,one,src,8),0);
  assert.equal(await call(main,320,one,src,8),-9);
  await assert.rejects(call(main,321,one,dest,4),/KERN-EXEC 48/);
  assert.equal(await call(main,313,one,dest,8),0);
  assert.equal(cpu.u32(dest),10);
  cpu.u32(src,30);
  assert.equal(await call(main,320,one,src,4),0);
  assert.equal(await call(main,321,one,dest,8),0);
  assert.equal(cpu.u32(dest),20);
  assert.equal(await call(main,321,one,dest,8),0);
  assert.equal(cpu.u32(dest),30);
  assert.equal(cpu.u32(dest+4),0);
  assert.equal(await call(main,321,one,dest,8),-10);
  assert.equal(await call(main,313,one,dest,8),undefined);
  assert.equal(await queues.close(cpu.u32(one),main),0);
  assert.equal(heap.left,left);
});

test('Global names stay inside the guest and thread-owned aliases release memory on last close',async()=>{
  const {cpu,heap,call,main,worker,queues,input}=await fixture();
  const second=await fixture();
  const left=heap.left;
  assert.equal(await call(main,311,one,input('events'),3,12,1),0);
  assert.equal(await call(worker,310,one),-8);
  assert.equal(await queues.close(cpu.u32(one),worker),undefined);
  assert.equal(await call(worker,311,two,input('EVENTS'),3,12,1),-11);
  assert.equal(await call(worker,308,two,input('Events'),0),0);
  assert.equal(await second.call(second.main,308,one,second.input('Events'),0),-1);
  assert.equal(await call(worker,310,two),12);
  assert.equal(await call(worker,309,three,2,4,1),0);
  await queues.closeOwned(worker);
  assert.equal(queues.owns(cpu.u32(three)),false);
  assert.equal(await queues.close(cpu.u32(one),main),0);
  assert(heap.left<left);
  assert.equal(await call(main,310,two),12);
  assert.equal(await queues.close(cpu.u32(two),main),0);
  assert.equal(heap.left,left);
  assert.equal(await call(main,308,one,input('events'),0),-1);
});

test('Data and space notifications complete once, preserve active flags and cancel on final close',async()=>{
  const {call,cpu,main,worker,queues,hooks}=await fixture();
  let wakes=0;
  hooks.wake=async t=>{assert.equal(t,worker);return ++wakes;};
  await call(main,309,one,1,4,0);
  cpu.u32(status+4,1);
  await call(worker,315,one,status);
  assert.equal(cpu.u32(status),0x80000001);
  assert.equal(cpu.u32(status+4),3);
  await assert.rejects(call(main,315,one,other),/KERN-EXEC 47/);
  await call(main,317,one,other);
  assert.equal(cpu.u32(other),0);
  await call(main,320,one,src,4);
  assert.equal(cpu.u32(status),0);
  assert.equal(cpu.u32(status+4),1);
  assert.equal(wakes,1);
  await call(main,317,one,other);
  assert.equal(cpu.u32(other),0x80000001);
  await call(main,316,one);
  assert.equal(cpu.u32(other)|0,-3);
  await call(main,317,one,other);
  await call(main,321,one,dest,4);
  assert.equal(cpu.u32(other),0);
  await call(worker,315,one,status);
  worker.exited=true;
  await queues.closeOwned(worker);
  cpu.u32(status,555);
  await call(main,315,one,other);
  await queues.close(cpu.u32(one),main);
  assert.equal(cpu.u32(other)|0,-3);
  assert.equal(cpu.u32(status),555);
  assert.equal(wakes,1);
});

test('ReceiveBlocking suspends only the waiting worker and resumes it on an actual send',async()=>{
  const {main,worker,call,cpu,hooks}=await fixture();
  await call(main,309,one,1,4,0);
  cpu.u32(src,0xabcdef);
  hooks.entry=async()=>{
    assert.equal(await call(worker,313,one,dest,4),0);
    return 0;
  };
  hooks.wake=async thread=>{await thread.run();return 0;};
  await worker.run();
  assert.equal(worker.exited,false);
  assert.equal(cpu.u32(dest),0);
  await call(main,320,one,src,4);
  assert.equal(worker.exited,true);
  assert.equal(cpu.u32(dest),0xabcdef);
});

test('RMsgQueueBase bounds names, owners and pool memory before allocating slots',async()=>{
  const {main,call,input,heap}=await fixture();
  for(const size of [0,3,6,260])await assert.rejects(call(main,309,one,1,size),/KERN-EXEC 48/);
  await assert.rejects(call(main,309,one,0,4),/KERN-EXEC 49/);
  assert.equal(await call(main,311,one,input('bad?name'),1,4,0),-28);
  assert.equal(await call(main,311,one,input('q'.repeat(81)),1,4,0),-6);
  assert.equal(await call(main,309,one,1,4,2),-6);
  assert.equal(await call(main,309,one,0x7fffffff,256),-4);
  assert.equal(await call(main,309,one,64,256),-4);
  assert.equal(heap.allocations.size,0);
});
