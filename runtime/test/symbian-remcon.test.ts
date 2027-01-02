import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {RemCon} from '../src/core/symbian/remcon';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const stack=RAM_BASE+128,status=stack+16,remotes=status+8;
async function fixture(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  cpu.reg(13,stack);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+0x3000);
  const observer=heap.alloc(16),allocator={fail:false};
  cpu.u32(observer,0x12345678);
  const traps:[string,number][]=[];
  const remcon=new RemCon(cpu,n=>allocator.fail?0:heap.alloc(n),p=>heap.free(p,0),
    (lib,n)=>traps.push([lib,n]),reason=>{throw Error('Leave '+reason);});
  function call(lib:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.u32(stack,args[4]??0);
    return remcon.call(lib,n);
  }
  const base=(n:number,...args:number[])=>call('remconinterfacebase.dll',n,...args);
  const core=(n:number,...args:number[])=>call('remconcoreapi.dll',n,...args);
  const destroy=(ptr:number,deleting=true)=>{
    const [lib,n]=traps[cpu.u32(cpu.u32(ptr)+(deleting?4:0))-1];
    return call(lib,n,ptr);
  };
  return {cpu,heap,observer,allocator,base,core,destroy};
}

test('AlternateReader sequence registers a local target and deleting the selector releases only owned interfaces',async()=>{
  const {cpu,heap,observer,base,core,destroy}=await fixture();
  const initial=heap.left;
  const selector=base(21)!;
  assert.equal(base(29,selector),0);
  assert.equal(base(11,selector,remotes),-18);
  const target=core(63,selector,observer)!;
  assert.deepEqual([4,8,12,20,28].map(offset=>cpu.u32(target+offset)),[0x10205e60,16,2,selector,observer]);
  assert.equal(base(2,target),selector);
  assert.equal(base(9,selector),0);
  assert.equal(base(29,selector),1);
  assert.equal(base(30,selector),0);
  cpu.u32(remotes,0);
  cpu.u32(remotes+4,remotes);
  assert.equal(base(11,selector,remotes),0);
  assert.equal(cpu.u32(remotes),0);
  assert.equal(cpu.u32(remotes+4),remotes);
  for(let n=133;n<=139;n++)assert.equal(core(n,observer),0);
  assert.equal(core(140,observer),undefined); // RTTI data, not a function
  assert.equal(base(3,target),0);
  assert.equal(destroy(selector),0);
  assert.equal(base(29,selector),undefined);
  assert.equal(base(2,target),undefined);
  assert.equal(core(64,target),undefined);
  assert.equal(heap.left,initial);
  assert.ok(heap.allocations.has(observer));
  assert.equal(cpu.u32(observer),0x12345678);
});

test('registrations are per selector and duplicate or late registration cannot replace a live target',async()=>{
  const {heap,observer,base,core,destroy}=await fixture();
  const a=base(21)!,b=base(21)!;
  const target=core(63,a,observer)!;
  const free=heap.left;
  assert.throws(()=>core(63,a,observer),/Leave -14/);
  assert.throws(()=>base(12,a),/Leave -18/);
  assert.equal(base(35,a),0);
  assert.throws(()=>base(9,a),/Leave -14/);
  assert.throws(()=>core(105,a,observer),/Leave -14/);
  assert.equal(heap.left,free);
  assert.equal(base(2,target),a);
  const other=core(63,b,observer)!;
  assert.equal(base(29,b),0);
  assert.equal(destroy(a),0);
  assert.equal(base(2,other),b);
  assert.equal(destroy(other),0);
  assert.equal(core(64,other),undefined);
  assert.equal(destroy(b,false),b);
  assert.equal(base(23,b),undefined);
  assert.deepEqual([...heap.allocations.keys()],[observer,b]);
});

test('offline controller commands and target responses complete immediately with no remote recipients',async()=>{
  const {cpu,heap,observer,base,core,destroy}=await fixture();
  const selector=base(21)!,controller=core(105,selector,observer)!,target=core(63,selector,observer)!;
  assert.equal(base(12,selector),0);
  assert.equal(base(9,selector),0);
  assert.equal(base(29,selector),1);
  assert.equal(base(30,selector),1);
  assert.equal(core(68,target,status,remotes),undefined);
  assert.equal(core(64,controller),undefined);
  function complete(fn:()=>number|undefined,sends:boolean){
    cpu.u32(status,0x80000001);
    cpu.u32(status+4,3);
    cpu.u32(remotes,123);
    assert.equal(fn(),0);
    assert.equal(cpu.u32(status)|0,-18);
    assert.equal(cpu.u32(status+4),1);
    assert.equal(cpu.u32(remotes),sends?0:123);
  }
  complete(()=>core(68,controller,status,remotes),true);
  complete(()=>core(6,target,status),false);
  complete(()=>base(22,selector,status,0,0,remotes),true);
  complete(()=>base(10,selector,status),false);
  assert.equal(base(31,selector),-18);
  assert.equal(base(8,selector),0);
  assert.equal(destroy(selector),0);
  assert.deepEqual([...heap.allocations.keys()],[observer]);
});

test('failed allocations, invalid observers and exhausted selector slots are recoverable',async()=>{
  const {cpu,heap,observer,allocator,base,core,destroy}=await fixture();
  allocator.fail=true;
  assert.throws(()=>base(21),/Leave -4/);
  allocator.fail=false;
  const selector=base(21)!;
  assert.equal(core(63,observer,observer),undefined);
  assert.throws(()=>core(63,selector,0),/Leave -6/);
  assert.throws(()=>core(63,selector,RAM_BASE+cpu.size-2),/越界/);
  allocator.fail=true;
  assert.throws(()=>core(63,selector,observer),/Leave -4/);
  allocator.fail=false;
  assert.ok(core(63,selector,observer));
  const others=Array.from({length:31},()=>base(21)!);
  assert.throws(()=>base(21),/Leave -4/);
  assert.equal(destroy(selector),0);
  assert.equal(destroy(base(21)!),0);
  for(const ptr of others)destroy(ptr);
  assert.deepEqual([...heap.allocations.keys()],[observer]);
});
