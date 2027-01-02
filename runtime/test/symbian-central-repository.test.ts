import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {CentralRepository} from '../src/core/symbian/central-repository';
import {hasHandler} from '../src/core/symbian/services';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const profile=0x101f8798,fep=0x101f876d,active=0x7e000001,output=RAM_BASE+64;
async function setup(push?:()=>void){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const cleanup:number[]=[],traps:[string,number][]=[];
  const repo=new CentralRepository(cpu,n=>heap.alloc(n),p=>heap.free(p,0),
    (dll,n)=>TRAP_BASE+4*(traps.push([dll,n])-1),p=>{push?.();cleanup.push(p);},
    code=>{throw Error('Leave '+code);});
  function call(n:number,a:number,b=0,c=0){
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
    return repo.call(n);
  }
  function destroy(ptr:number,slot=1){
    const fn=cpu.u32(cpu.u32(ptr)+4*slot);
    const [dll,n]=traps[(fn-TRAP_BASE)/4];
    assert.equal(dll,'centralrepository.dll');
    assert.ok(hasHandler(dll,n));
    assert.equal(call(n,ptr),ptr);
  }
  return {cpu,heap,cleanup,call,destroy};
}

test('CRepository reads profile and FEP settings, follows NewLC and CBase ownership',async()=>{
  const {cpu,heap,cleanup,call,destroy}=await setup();
  const input=call(14,fep)!,audio=call(16,profile)!;
  assert.deepEqual(cleanup,[audio]);
  for(const [ptr,key,value] of [[input,5,0],[audio,active,0],[audio,0x7e000004,2],[audio,0x7e000008,7],[audio,0x7e000020,1]]){
    cpu.u32(output,1234);
    assert.equal(call(9,ptr,key,output),0);
    assert.equal(cpu.u32(output),value);
  }
  assert.equal(call(9,audio,5,output),-1);
  for(const n of [6,7,8])assert.equal(call(n,audio,active,output),-6);
  for(const n of [10,11,12,13])assert.equal(call(n,audio,active,output),-46);
  assert.equal(cpu.u32(output),1);
  assert.equal(call(9,audio,active,output),0);
  assert.equal(cpu.u32(output),0);
  destroy(cleanup.pop()!);
  assert.equal(call(9,audio,active,output),-8);
  destroy(input,0);
  assert.ok(heap.allocations.has(input));
  heap.free(input,0);
  assert.equal(heap.allocations.size,0);
});

test('CRepository isolates pending notifications and cancels with KUnspecifiedKey',async()=>{
  const {cpu,call,destroy}=await setup();
  const first=call(14,profile)!,second=call(14,profile)!;
  cpu.u32(output,19);cpu.u32(output+4,1);
  assert.equal(call(3,first,42,output),-1);
  assert.equal(cpu.u32(output),19);
  assert.throws(()=>call(3,first,active,RAM_BASE+cpu.size-4),/越界/);
  assert.equal(call(3,first,active,output),0);
  assert.equal(cpu.u32(output),0x80000001);
  assert.equal(cpu.u32(output+4),3);
  assert.equal(call(3,first,active,output+8),0);
  assert.equal(cpu.u32(output+8)|0,-11);
  assert.equal(call(3,second,active,output+16),0);
  assert.equal(call(1,first,active),0);
  assert.equal(call(1,first,active),0);
  assert.equal(cpu.u32(output),0xffffffff);
  assert.equal(cpu.u32(output+4),1);
  assert.equal(cpu.u32(output+16),0x80000001);
  assert.equal(call(3,first,active,output),0);
  assert.equal(call(5,first),0);
  assert.equal(cpu.u32(output),0xffffffff);
  destroy(first);
  destroy(second);
  assert.equal(cpu.u32(output+16),0xffffffff);
  assert.equal(cpu.u32(output+20),0);
});

test('CRepository leaves cleanly for missing UIDs, cleanup stack failure and handle exhaustion',async()=>{
  const {heap,call,destroy}=await setup(()=>{throw Error('stack');});
  assert.throws(()=>call(16,0xdeadbeef),/Leave -1$/);
  assert.throws(()=>call(16,profile),/stack/);
  assert.equal(heap.allocations.size,0);
  const handles=Array.from({length:256},()=>call(14,profile)!);
  assert.throws(()=>call(14,profile),/Leave -4$/);
  for(const handle of handles)destroy(handle);
  assert.equal(heap.allocations.size,0);
});
