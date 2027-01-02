import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {MmfServer} from '../src/core/symbian/mmf-server';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const ptr=RAM_BASE+64,data=ptr+64;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+0x4000),des=new Descriptors(cpu);
  const traps:[string,number][]=[];
  const server=new MmfServer(cpu,des,n=>heap.alloc(n),p=>heap.free(p,0),
    (name,slot)=>traps.push([name,slot]),(code,method)=>{throw Error(method+' Leave '+code);});
  function dispatch(name:string,n:number,a:number,b:number){
    cpu.reg(0,a);cpu.reg(1,b);
    return server.call(name,n);
  }
  const call=(n:number,a=0,b=0)=>dispatch('mmfserverbaseclasses.dll',n,a,b)!;
  function slot(address:number,index:number,b=0){
    const [name,n]=traps[cpu.u32(cpu.u32(address)+index*4)-1];
    return dispatch(name,n,address,b)!;
  }
  return {cpu,heap,des,call,slot};
}

test('MMF descriptor buffers store their live length, position and request size in ARM RAM',async()=>{
  const {cpu,heap,des,call,slot}=await setup();
  const available=heap.left;
  for(const n of [52,53,89,90]){
    const capacity=n===52||n===89?16:32;
    const address=call(n,16),desc=slot(address,8);
    assert.equal(cpu.u32(address+4),0x101f5d09);
    assert.equal(desc,address+44);
    assert.equal(slot(address,9),desc);
    assert.equal(cpu.u32(desc+4),capacity);
    assert.equal(cpu.u32(desc+8),cpu.u32(address+40));
    des.write8(desc,'test');
    assert.equal(slot(address,4),4);
    slot(address,5,9);
    assert.equal(slot(address,6),4);
    slot(address,10,capacity);
    assert.throws(()=>slot(address,10,-1),/Leave -10/);
    assert.throws(()=>slot(address,10,capacity+1),/Leave -9/);
    assert.equal(slot(address,7),capacity);
    slot(address,3,2);
    assert.equal(cpu.u32(address+8),2);
    assert.equal(slot(address,4),4);
    slot(address,3,0);
    assert.equal(slot(address,4),0);
    assert.equal(slot(address,6),0);
    assert.equal(slot(address,1),0);
    assert.equal(heap.left,available);
  }
});

test('MMF ReAllocBufferL keeps the previous storage on Leave and resets the new descriptor on success',async()=>{
  const {cpu,heap,des,call,slot}=await setup();
  const available=heap.left;
  assert.throws(()=>call(89,65536),/Leave -4/);
  assert.equal(heap.left,available);
  const address=call(89,8),desc=slot(address,8);
  des.write8(desc,'live');
  assert.throws(()=>call(88,address,65536),/Leave -4/);
  assert.equal(des.read8(desc),'live');
  assert.equal(call(88,address,9),0);
  assert.equal(cpu.u32(desc+4),9);
  assert.equal(des.read8(desc),'');
  assert.equal(call(91,address),0);
  assert.equal(heap.left,available);
});

test('MMF pointer buffers borrow data, copy the descriptor and never free the original',async()=>{
  const {cpu,heap,des,call,slot}=await setup();
  const available=heap.left;
  cpu.u32(ptr,0x20000003);cpu.u32(ptr+4,5);cpu.u32(ptr+8,data);
  cpu.write(data,Uint8Array.of(97,98,99));
  for(const n of [42,43]){
    const address=call(n,ptr);
    if(n===43)assert.equal(call(44,address,ptr),0);
    assert.equal(cpu.u32(address+4),0x101fd90b);
    const desc=slot(address,8);
    assert.equal(desc,address+40);
    assert.equal(des.read8(desc),'abc');
    des.write8(desc,'abcde');
    assert.equal(des.read8(ptr),'abc');
    assert.equal(cpu.read(data,5)[4],101);
    assert.equal(call(45,address),0);
    assert.equal(heap.left,available);
  }
});

test('MMF reports EKA2 buffer types and missing ECom codecs without claiming AMR encoding',async()=>{
  const {call}=await setup();
  for(const [uid,safe,supported] of [[0x101f5d09,1,1],[0x101fd90b,1,1],[0x101f5e66,0,1],[0,0,0]]){
    assert.equal(call(1,uid),safe);
    assert.equal(call(2,uid),supported);
  }
  assert.throws(()=>call(110,0x101faf68),/0x101faf68\) Leave -1/);
  for(const n of [111,112])assert.throws(()=>call(n,ptr,data),/Leave -5/);
});
