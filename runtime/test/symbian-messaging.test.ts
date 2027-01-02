import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';
import {Messaging} from '../src/core/symbian/messaging';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const observer=RAM_BASE+128,table=observer+16,callback=RAM_BASE+512,sp=RAM_BASE+2048;

async function fixture(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+8192);
  const allocate=(size:number)=>heap.alloc(size),free=(addr:number)=>heap.free(addr);
  const leave=(reason:number):never=>{throw Error('leave '+reason);};
  const traps=new Map<number,[string,number]>();
  const virtual=(library:string,ordinal:number)=>{
    const addr=0xf0000000+4*traps.size;
    traps.set(addr,[library,ordinal]);return addr;
  };
  cpu.reg(13,sp);cpu.u32(sp,0xffeeddcc);
  cpu.u32(observer,table);cpu.u32(table,callback);
  const events:number[][]=[];
  const hooks:{notify?:()=>void}={};
  const invoke=async(addr:number,ptr:number,event:number,arg1:number,arg2:number)=>{
    assert.equal(cpu.reg(13)%8,0);
    hooks.notify?.();
    events.push([addr,ptr,event,cpu.u32(arg1)|0,arg2,cpu.argument(4)]);
    return 0;
  };
  const scheduler=new ActiveScheduler(cpu,invoke);
  const fixed=new FixedArrays(cpu,allocate,free,leave,virtual);
  const messaging=new Messaging(cpu,fixed,allocate,free,virtual,invoke,leave);
  const call=(n:number,a:number,b=0,c=0)=>{
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
    return messaging.call('msgs.dll',n,scheduler);
  };
  const method=(addr:number,slot:number)=>{
    cpu.reg(0,addr);
    const [lib,n]=traps.get(cpu.u32(cpu.u32(addr)+4*slot))!;
    return lib==='euser.dll'?fixed.call(n):messaging.call(lib,n,scheduler);
  };
  return {cpu,heap,call,method,messaging,scheduler,events,hooks,fixed};
}

test('CMsvSession announces an unavailable Message Server once and permits deletion inside the callback',async()=>{
  const {cpu,heap,call,method,scheduler,events,hooks}=await fixture();
  const session=call(18,observer)!;
  assert.deepEqual(events,[]);
  hooks.notify=()=>{
    assert.equal(method(session,1),0);
    assert.equal(heap.allocations.size,0);
  };
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.deepEqual(events,[[callback,observer,9,-5,0,0]]);
  assert.equal(cpu.reg(13),sp);
  assert.equal(cpu.u32(sp),0xffeeddcc);
  assert.equal((await scheduler.runSlice()).callbacks,0);
});

test('OpenAsObserverL is synchronous and only observes the empty guest inbox',async()=>{
  const {heap,call,method,scheduler,events}=await fixture();
  const session=call(27,observer)!;
  assert.ok(session);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.deepEqual(events,[]);
  assert.throws(()=>call(249,session),/leave -18/);
  assert.equal(method(session,1),0);
  assert.equal(heap.allocations.size,0);
});

test('synchronous message clients expose SMS identity but no entry, send capability or host callbacks',async()=>{
  const {cpu,heap,call,method,scheduler,events}=await fixture();
  const sms=0x1000102c,session=call(34,observer)!,registry=call(249,session)!;
  assert.throws(()=>call(250,registry,0x1234),/leave -1$/);
  const mtm=call(250,registry,sms)!;
  assert.equal(call(832,mtm),sms);
  assert.equal(call(829,mtm),session);
  assert.equal(call(830,mtm),0);
  assert.equal(call(827,mtm,1234),0);
  assert.equal(call(338,mtm,1234,sp),-5);
  assert.equal(call(630,session,42,sp),-1);
  assert.throws(()=>call(631,session,42),/leave -1$/);
  assert.throws(()=>call(343,mtm,42),/leave -1$/);
  assert.equal(cpu.u32(sp),0xffeeddcc);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.deepEqual(events,[]);
  for(const ptr of [mtm,registry,session])assert.equal(method(ptr,1),0);
  assert.equal(heap.allocations.size,0);
});

test('message clients are thread private and cannot reconnect to a recycled session address',async()=>{
  const {cpu,heap,call,method,messaging,scheduler}=await fixture();
  const foreign=new ActiveScheduler(cpu,async()=>0);
  const session=call(34,observer)!,registry=call(249,session)!,mtm=call(250,registry,0x1000102c)!;
  cpu.reg(0,mtm);
  assert.equal(messaging.call('msgs.dll',829,foreign),undefined);
  assert.equal(messaging.call('msgs.dll',346,foreign),undefined);
  method(session,1);
  assert.equal(call(34,observer),session);
  assert.throws(()=>call(829,mtm),/leave -8/);
  assert.throws(()=>call(250,registry,0x1000102c),/leave -8/);
  messaging.closeThread(foreign);
  assert.equal(heap.allocations.size,3);
  messaging.closeThread(scheduler);
  assert.equal(heap.allocations.size,0);
});

test('CMsvSession rejects offline MTM access, never modifies progress and discards stale notifications',async()=>{
  const {cpu,heap,call,method,messaging,scheduler,events}=await fixture();
  const session=call(18,observer)!;
  assert.throws(()=>call(249,session),/leave -18/);
  for(const n of [250,343])assert.throws(()=>call(n,session),/leave -1$/);
  assert.equal(call(625,session,0,sp),-1);
  assert.equal(cpu.u32(sp),0xffeeddcc);
  method(session,1);
  assert.equal(call(625,session),-8);
  assert.equal(call(18,observer),session);
  const foreign=new ActiveScheduler(cpu,async()=>0);
  messaging.closeThread(foreign);
  assert.equal(heap.allocations.size,1);
  messaging.closeThread(scheduler);
  assert.equal(heap.allocations.size,0);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.deepEqual(events,[]);
  heap.alloc(heap.left);
  assert.throws(()=>call(18,observer),/leave -4/);
});

test('CMsvEntrySelection uses the regular four-byte flat array and owns no message content',async()=>{
  const {cpu,heap,call,method,fixed}=await fixture();
  const selection=heap.alloc(24);
  assert.equal(call(254,selection,123),selection);
  assert.equal(cpu.reg(1),123);
  assert.deepEqual([4,8,12].map(i=>cpu.u32(selection+i)),[0,32,4]);
  cpu.reg(0,selection);cpu.reg(1,0);cpu.reg(2,sp);
  assert.equal(fixed.call(250),0);
  assert.equal(cpu.u32(selection+4),1);
  assert.equal(cpu.u32(fixed.call(243)!),0xffeeddcc);
  assert.equal(method(selection,1),0);
  assert.equal(heap.allocations.has(selection),false);
});
