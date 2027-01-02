import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Objects} from '../src/core/symbian/objects';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const source=RAM_BASE+0x100,out=source+0x200,table=out+0x300;

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const des=new Descriptors(cpu);
  const heap=new Heap(cpu,RAM_BASE+0x2000,RAM_BASE+0x3000);
  const invoked:number[][]=[];
  const virtual=(library:string,ordinal:number)=>{
    assert.equal(library,'euser.dll');
    return TRAP_BASE+4*ordinal;
  };
  const objects=new Objects(cpu,des,n=>heap.alloc(n),p=>heap.free(p,0),virtual,async (entry,...args)=>{
    invoked.push([entry,...args]);
    if(entry===table+64){
      des.initBuf16(args[0],128);des.write16(args[0],'derived');
      return args[0];
    }
    if(entry===table+68){
      // A derived deleting destructor calls the base D2 then frees storage.
      assert.equal(call(1114,args[0]),args[0]);
      heap.free(args[0],0);return 0;
    }
    assert.equal(entry,TRAP_BASE+4*1112);
    return call(1112,args[0])!;
  },reason=>{throw Error('Leave '+reason);});
  function call(n:number,...args:number[]):number|Promise<number>|undefined{
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return objects.call(n);
  }
  function create(n=1110){
    const ptr=heap.alloc(32);
    cpu.u32(ptr+28,0x12345678);
    assert.equal(call(n,ptr),ptr);
    assert.equal(cpu.u32(ptr+28),0x12345678);
    return ptr;
  }
  des.initBuf16(source,160);
  const text=(value:string)=>{des.write16(source,value);return source;};
  return {cpu,des,heap,invoked,call,create,text};
}

test('CObject AccessCount is guest-visible, Open increments, last Close invokes D0',async()=>{
  const {cpu,heap,invoked,call,create,text}=await setup();
  const first=create(),second=create(1111);
  assert.equal(cpu.u32(first),cpu.u32(second));
  assert.deepEqual(Array.from({length:6},(_,i)=>cpu.u32(first+4*i+4)),[1,0,0,0,0,0]);
  assert.deepEqual(Array.from({length:7},(_,i)=>(cpu.u32(cpu.u32(first)+4*i)-TRAP_BASE)/4),
    [1113,1112,2129,1106,1107,1775,1776]);
  assert.equal(call(1106,first),0);
  assert.equal(cpu.u32(first+4),2);
  assert.equal(call(1107,first),0);
  assert.equal(cpu.u32(first+4),1);
  assert.equal(invoked.length,0);
  assert.equal(call(1108,first,text('one')),0);
  const name=cpu.u32(first+16);
  assert.equal(await call(1107,first),0);
  assert.deepEqual(invoked,[[TRAP_BASE+4*1112,first]]);
  assert.equal(heap.allocations.has(name),false);
  assert.equal(heap.allocations.has(first),false);
  cpu.u32(second,table);
  cpu.u32(table+4,table+68);
  assert.equal(await call(1107,second),0);
  assert.deepEqual(invoked[1],[table+68,second]);
  assert.equal(heap.allocations.has(second),false);
  assert.equal(heap.allocations.size,1); // one per-process CObject vtable
});

test('CObject SetName owns its UTF-16 copy, preserves empty names, and FullName walks virtual owner names',async()=>{
  const {cpu,des,heap,invoked,call,create,text}=await setup();
  const parent=create(),child=create(),grandchild=create();
  cpu.u32(child+8,parent);
  cpu.u32(grandchild+8,child);
  assert.equal(call(1775,out,child),out);
  assert.equal(cpu.u32(out+4),128);
  assert.equal(des.read16(out),'Local-'+child.toString(16).padStart(8,'0'));
  assert.equal(call(1108,child,text('')),0);
  assert.equal(call(1775,out,child),out);
  assert.equal(des.read16(out),'');
  const old=cpu.u32(child+16);
  assert.ok(old);
  assert.equal(call(1109,child,0),0);
  assert.equal(heap.allocations.has(old),false);
  assert.equal(cpu.u32(child+16),0);
  assert.equal(call(1108,child,text('群组')),0);
  assert.equal(call(1109,grandchild,text('联系人')),0);
  assert.equal(call(1108,parent,text('根')),0);
  text('source changed');
  assert.equal(await call(1776,out,grandchild),out);
  assert.equal(cpu.u32(out+4),256);
  assert.equal(des.read16(out),'根::群组::联系人');
  cpu.u32(parent,table);
  cpu.u32(table+20,table+64);
  assert.equal(await call(1776,out,grandchild),out);
  assert.deepEqual(invoked,[[table+64,out,parent]]);
  assert.equal(des.read16(out),'derived::群组::联系人');
  cpu.u32(parent+8,grandchild);
  await assert.rejects(Promise.resolve(call(1776,out,grandchild)),/循环引用/);
});

test('CObject separates SetName failures from SetNameL leaves, and validates reference counts',async()=>{
  const {cpu,heap,call,create,text}=await setup();
  const obj=create();
  assert.throws(()=>call(1108,obj,text('a'.repeat(129))),/USER 11/);
  assert.equal(call(1108,obj,text('a')),0);
  heap.alloc(heap.left);
  assert.equal(call(1108,obj,text('a'.repeat(40))),-4);
  assert.equal(cpu.u32(obj+16),0);
  assert.throws(()=>call(1109,obj,source),/Leave -4/);
  assert.throws(()=>call(1113,obj),/CBase 33/);
  cpu.u32(obj+4,0);
  assert.throws(()=>call(1107,obj),/CBase 34/);
  cpu.u32(out,123);
  assert.equal(call(2129,obj,0,out),-47);
  assert.equal(cpu.u32(out),0);
  cpu.u32(obj+12,source);
  assert.throws(()=>call(1113,obj),/CObjectCon/);
  cpu.u32(obj+12,0);
  assert.equal(call(1113,obj),obj);
  assert.equal(heap.allocations.has(obj),true);
  assert.equal(call(1115,obj),undefined);
});
