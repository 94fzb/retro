import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {md5Init,md5Append,md5Finish} from '../src/core/mrp/md5';
import {Descriptors} from '../src/core/symbian/descriptors';
import {MessageDigests} from '../src/core/symbian/message-digest';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const src=RAM_BASE+0x100,out=src+0x100;
const digest=(data:Buffer)=>createHash('md5').update(data).digest('hex');

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const md=new MessageDigests(cpu,des,n=>heap.alloc(n),ptr=>heap.free(ptr),
    (_,n)=>TRAP_BASE+n*4,reason=>{throw Error('Leave '+reason);});
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return md.call('hash.dll',n);
  }
  function slot(self:number,n:number,...args:number[]){
    assert.equal(cpu.u32(cpu.u32(self)+4*n),TRAP_BASE+n*4);
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return md.call('CMD5',n);
  }
  function source(data:Buffer){cpu.u32(src,data.length);cpu.write(src+4,data);return src;}
  function result(){
    assert.equal(cpu.u32(out),0x10000010);
    return Buffer.from(des.read8(out),'latin1').toString('hex');
  }
  return {call,slot,source,result,heap,cpu};
}

test('CMD5 Hash, CopyL, ReplicateL and both Final overloads preserve CMessageDigest state rules',async()=>{
  const {call,slot,source,result,heap}=await setup();
  const md=call(27)!;
  assert.equal(slot(md,6,md),64);
  assert.equal(slot(md,7,md),16);
  const a=Buffer.alloc(60,0x41),b=Buffer.of(0,0xff,0xfa,0,0x23),c=Buffer.alloc(65,0x09);
  assert.equal(slot(md,9,md,source(a)),0);
  assert.equal(slot(md,4,out,md,source(b)),out);
  assert.equal(result(),digest(Buffer.concat([a,b])));
  const copy=slot(md,5,md)!,fresh=slot(md,3,md)!;
  assert.equal(slot(md,10,out,md,source(c)),out);
  assert.equal(result(),digest(Buffer.concat([a,b,c])));
  assert.equal(slot(md,11,out,md),out);
  assert.equal(result(),digest(Buffer.alloc(0)));
  assert.equal(call(30,out,copy),out);
  assert.equal(result(),digest(Buffer.concat([a,b])));
  assert.equal(call(29,out,fresh,source(c)),out);
  assert.equal(result(),digest(c));
  call(32,md,source(b));
  assert.equal(slot(md,8,md),0);
  call(30,out,md);
  assert.equal(result(),digest(Buffer.alloc(0)));
  for(const obj of [md,copy,fresh]){
    assert.equal(slot(obj,1,obj),obj);
    assert.equal(call(35,obj),undefined);
  }
  assert.equal(heap.allocations.size,0);
});

test('original Mythroad MD5 exports and Symbian descriptors match the same binary fixtures',async()=>{
  const {call,source,result,cpu}=await setup();
  const md=call(27)!,state=out+0x100;
  for(const size of [0,1,55,56,64,128]){
    const bytes=Buffer.from(Array.from({length:size},(_,i)=>i*13));
    md5Init(cpu,state);
    md5Append(cpu,state,new Uint8Array(bytes.subarray(0,5)));
    md5Append(cpu,state,new Uint8Array(bytes.subarray(5)));
    md5Finish(cpu,state,out+16);
    assert.equal(Buffer.from(cpu.read(out+16,16)).toString('hex'),digest(bytes));
    assert.equal(call(29,out,md,source(bytes)),out);
    assert.equal(result(),digest(bytes));
  }
  assert.equal(call(35,md),md);
});
