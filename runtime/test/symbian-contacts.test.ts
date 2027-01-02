import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Contacts} from '../src/core/symbian/contacts';
import {Descriptors} from '../src/core/symbian/descriptors';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';
import {PtiEngine} from '../src/core/symbian/pti-engine';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const scratch=RAM_BASE+0x100;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu),cleanup:number[]=[];
  const alloc=(size:number)=>heap.alloc(size);
  const free=(ptr:number)=>heap.free(ptr,0);
  const leave=(code:number):never=>{throw Error('Leave '+code);};
  const virtual=(_:string,n:number)=>n;
  const fixed=new FixedArrays(cpu,alloc,free,leave,virtual,des);
  const contacts=new Contacts(cpu,des,fixed,alloc,free,virtual,p=>cleanup.push(p),leave);
  const args=(a=0,b=0,c=0,d=0)=>{cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);};
  const invoke=async(n:number,...params:number[])=>{
    args(...params);
    return fixed.call(n)??leave(-5);
  };
  const pti=new PtiEngine(cpu,des,alloc,free,virtual,leave,invoke);
  const call=(n:number,...values:number[])=>{args(...values);return contacts.call(n)!;};
  const input=(n:number,...values:number[])=>{args(...values);return pti.call(n);};
  const language=(n:number,...values:number[])=>{args(...values);return pti.language(n);};
  return {cpu,heap,des,cleanup,call,input,language,fixed,args};
}

test('S60 empty contacts are local and independent of caller-selected database filenames',async()=>{
  const {cpu,des,call,cleanup,heap}=await setup();
  const iter=scratch+128;
  des.initBuf16(scratch,50);
  call(151,scratch);
  assert.equal(call(589,scratch),1);
  const first=call(219),second=call(220,scratch,1);
  assert.notEqual(first,second);
  des.write16(scratch,'C:foreign.cdb');
  assert.equal(call(589,scratch),0);
  assert.throws(()=>call(220,scratch),/Leave -1$/);
  des.write16(scratch,'C:\\private\\another\\file');
  assert.throws(()=>call(220,scratch),/Leave -28/);
  assert.equal(call(222,first),0);
  assert.equal(call(438,second),-1);
  assert.equal(call(66,iter,first),iter);
  for(const n of [64,62,61,65])assert.equal(call(n,iter),-1);
  assert.equal(cpu.u32(iter+4),0xffffffff);
  assert.throws(()=>call(121,first,1),/Leave -1$/);
  assert.equal(call(126,first,1),0);
  const sorted=call(124,first);
  assert.equal(sorted,call(124,first));
  const matches=call(169,first,scratch,7),search=call(223,first,scratch);
  assert.deepEqual(cleanup,[search]);
  assert.equal(cpu.u32(cpu.u32(matches+4)+4),0);
  for(const p of [first,second,matches,search])assert.equal(call(cpu.u32(cpu.u32(p)+4),p),0);
  assert.equal(heap.allocations.has(sorted),false);
  assert.equal(call(222,first),undefined);
  assert.equal(call(62,iter),undefined);
});

test('S60 contact ID arrays share inline Count, indexed access, copy and reset with euser',async()=>{
  const {cpu,call,cleanup,fixed,args}=await setup();
  const ptr=call(85),items=cpu.u32(ptr+4);
  assert.deepEqual(cleanup,[ptr]);
  for(const value of [13,6,3,7,99])assert.equal(call(80,ptr,value),0);
  assert.equal(cpu.u32(items+4),5);
  call(83,ptr,0,3);
  call(79,ptr);
  assert.equal(call(414,ptr,13),1);
  const copy=call(81,ptr),copyItems=cpu.u32(copy+4);
  args(items);assert.equal(fixed.call(245),0);
  assert.equal(call(414,ptr,13),-1);
  assert.deepEqual([0,1,2,3,4].map(i=>fixed.pointerAt(copyItems,i)),[99,13,7,3,6]);
  assert.throws(()=>call(83,copy,3,7),/Leave -6/);
  assert.equal(call(86,copy),0);
  assert.equal(call(86,copy),undefined);
  assert.equal(call(86,ptr),0);
});

test('S60 CCntFilter owns its filtered array and retains the selected contact type on Reset',async()=>{
  const {cpu,heap,call}=await setup();
  const db=call(219),filter=call(11);
  call(4,filter,1);
  call(7,filter,1);
  assert.equal(call(2,filter,0x10001309),1);
  assert.equal(call(2,filter,0x1000130a),0);
  assert.equal(cpu.u32(filter+16),2);
  assert.equal(call(147,db,filter),0);
  const ids=cpu.u32(filter+4);
  call(80,ids,71);
  assert.equal(call(14,filter),0);
  assert.equal(call(414,ids,71),-1);
  assert.equal(cpu.u32(filter+16),0);
  assert.equal(call(2,filter,0x10001309),1);
  call(15,filter);
  assert.equal(heap.allocations.has(ids),false);
});

test('PtiEngine exposes MPtiLanguage and secondary mapping interfaces with bounded TDes16 output',async()=>{
  const {input,language,des,cpu,heap}=await setup();
  const ptr=Number(input(56,0));
  assert.equal(input(19,ptr),0);
  assert.equal(input(6,ptr,1),-1001);
  const lang=Number(input(147,ptr,1));
  assert.equal(input(147,ptr,9999),0);
  assert.equal(language(2,lang),1);
  assert.equal(input(227,lang,5),1);
  assert.equal(input(227,lang,2),0);
  assert.equal(language(3,scratch,lang),scratch);
  assert.equal(des.read16(scratch),'English');
  des.initBuf16(scratch,3);
  const keys=Number(input(161,lang-4))-56,qwerty=Number(input(162,lang-4))-56;
  assert.equal(input(65,keys,50,scratch,1),0);
  assert.equal(des.read16(scratch),'ABC');
  assert.equal(input(104,qwerty,65,scratch,0),0);
  assert.equal(des.read16(scratch),'a');
  assert.equal(input(104,qwerty,5,scratch,0),0);
  assert.equal(des.read16(scratch),' ');
  assert.equal(input(22,ptr,1,0),0);
  assert.equal(input(19,ptr),lang);
  assert.equal(input(159,ptr),1);
  assert.equal(input(6,ptr,2),-1003);
  assert.equal(input(6,ptr,4),0);
  assert.equal(input(252,ptr,50,scratch),0);
  assert.equal(des.read16(scratch),'2');
  assert.equal(input(22,ptr,9999,1),-1002);
  assert.equal(input(19,ptr),0);
  assert.equal(input(cpu.u32(cpu.u32(ptr)+4),ptr),0);
  assert.equal(heap.allocations.has(ptr),false);
  assert.equal(input(104,qwerty,65,scratch),undefined);
  assert.equal(language(2,lang),undefined);
});

test('PtiEngine populates CArrayFix input modes without moving the ARM stack',async()=>{
  const {input,language,cpu,fixed,args}=await setup();
  cpu.reg(13,scratch+64);
  const ptr=Number(input(56)),lang=Number(input(147,ptr,1));
  args(scratch,4);
  fixed.call(259);
  assert.equal(await language(1,lang,scratch),0);
  assert.equal(cpu.reg(13),scratch+64);
  assert.deepEqual([0,1,2].map(i=>fixed.pointerAt(scratch,i)),[1,4,5]);
  assert.equal(await input(197,Number(input(147,ptr,0x5000)),scratch),0);
  assert.equal(cpu.u32(scratch+4),1);
  assert.equal(fixed.pointerAt(scratch,0),4);
});
