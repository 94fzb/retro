import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {softFloat,symbianMath} from '../src/core/symbian/soft-float';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
async function setup() {
  const cpu=await ArmCpu.create(await wasm);
  return (ordinal:number,...args:number[])=>{
    for (let i=0;i<4;i++) cpu.reg(i,args[i]??0);
    return [softFloat(cpu,ordinal),cpu.reg(1)];
  };
}

test('dfpaeabi float helpers use r0/r1 and round results to binary32',async()=>{
  const call=await setup();
  const a=0x3fc00000,b=0x40000000; // 1.5f, 2.0f
  assert.deepEqual(call(37,a,b),[0x40400000,b]);
  assert.equal(call(36,a,b)[0],0x3f400000);
  assert.equal(call(40,a,b)[0],0xbf000000);
  assert.equal(call(39,a,b)[0],0x3f000000);
  assert.equal(call(29,0x3f800000,0x33800000)[0],0x3f800000); // 1 + 2^-24, halfway
  assert.equal(call(36,b,0x80000000)[0],0xff800000);
  assert.equal(call(38,0x7fa54321)[0],0xffa54321);
});

test('dfpaeabi double helpers combine both register pairs and return r1:r0',async()=>{
  const call=await setup();
  const args=[0,0x3ff80000,0,0x40000000]; // 1.5, 2.0
  assert.deepEqual(call(12,...args),[0,0x400c0000]);
  assert.deepEqual(call(19,...args),[0,0x3fe80000]);
  assert.deepEqual(call(20,...args),[0,0x40080000]);
  assert.deepEqual(call(23,...args),[0,0xbfe00000]);
  assert.deepEqual(call(22,...args),[0,0x3fe00000]);
  assert.deepEqual(call(12,1,0x3ff00000,2,0x3ff00000),[2,0x40000000]);
  assert.deepEqual(call(21,0x12345678,0x7ff00000),[0x12345678,0xfff00000]);
});

test('ordered comparisons and unordered NaNs return integers without writing r1',async()=>{
  const call=await setup();
  for (const [offset,...args] of [[0,0,0x3ff00000,0,0x40000000],[17,0x3f800000,0x40000000]]) {
    const compare=(n:number,values:number[])=>call(n+offset,...values)[0];
    const ops=[13,14,15,16,17,18];
    assert.deepEqual(ops.map(n=>compare(n,args)),[0,0,0,1,1,0]);
    const nan=offset ? [0x7fc00000,0] : [0,0,1,0x7ff00000];
    assert.deepEqual(ops.map(n=>compare(n,nan)),[0,0,0,0,0,1]);
  }
  assert.deepEqual(call(30,0,0x80000000),[1,0x80000000]);
});

test('integer casts truncate toward zero and precision conversions keep signed zero',async()=>{
  const call=await setup();
  assert.deepEqual(call(41,-3),[0,0xc0080000]);
  assert.equal(call(42,-3)[0],0xc0400000);
  assert.equal(call(8,0,0xc00e0000)[0],-3);
  assert.equal(call(25,0xc0700000)[0],-3);
  assert.equal(call(10,0,0x41f00000)[0],0xffffffff);
  assert.equal(call(27,0xbf800000)[0],0);
  assert.equal(call(7,0,0x80000000)[0],0x80000000);
  assert.deepEqual(call(24,0x80000000),[0,0x80000000]);
  assert.deepEqual(call(24,0x3f800001),[0x20000000,0x3ff00000]);
  for (const n of [0,49,99]) assert.deepEqual(call(n,1,2),[undefined,2]);
});

test('AEABI flag comparisons set C and Z without modifying argument registers or processor mode',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  for(const n of [1,2,3,4,5,6]){
    for(const [x,y] of [[-1,1],[1,-1],[0,-0],[2,2],[NaN,1],[1,NaN],[-Infinity,0]]){
      const bits=new DataView(new ArrayBuffer(16));
      if(n<=3){bits.setFloat64(0,x,true);bits.setFloat64(8,y,true);}
      else{bits.setFloat32(0,x,true);bits.setFloat32(4,y,true);bits.setFloat64(8,1234,true);}
      const words=[0,1,2,3].map(i=>bits.getUint32(4*i,true));
      words.forEach((value,i)=>cpu.reg(i,value));
      cpu.reg(16,0xf8000030);
      assert.equal(softFloat(cpu,n),words[0]);
      assert.deepEqual([0,1,2,3].map(i=>cpu.reg(i)),words);
      const psr=cpu.reg(16);
      assert.equal(psr&0x0fffffff,0x08000030);
      assert.equal(!!(psr&0x40000000),x===y);
      assert.equal(!!(psr&0x20000000),!(n===3||n===6?y<x:x<y));
    }
  }
});

test('64-bit soft-float casts preserve sign and truncate, saturate and round once',async()=>{
  const call=await setup();
  assert.deepEqual(call(9,0,0xc00e0000),[0xfffffffd,0xffffffff]); // -3.75
  assert.deepEqual(call(9,0,0xfff00000),[0,0x80000000]);
  assert.deepEqual(call(9,0,0x7ff00000),[0xffffffff,0x7fffffff]);
  assert.deepEqual(call(11,0,0x7ff00000),[0xffffffff,0xffffffff]);
  assert.deepEqual(call(11,1,0x7ff00000),[0,0]);
  assert.deepEqual(call(26,0xc0700000),[0xfffffffd,0xffffffff]);
  assert.deepEqual(call(28,0xc0700000),[0,0]);
  assert.deepEqual(call(28,0x4f800000),[0,1]);
  assert.deepEqual(call(43,0xffffffff,0xffffffff),[0,0xbff00000]);
  assert.deepEqual(call(47,0xffffffff,0xffffffff),[0,0x43f00000]);
  assert.equal(call(44,0xffffffff,0xffffffff)[0],0xbf800000);
  assert.equal(call(48,0xffffffff,0xffffffff)[0],0x5f800000);
  // 2^60 + 2^36 is halfway between binary32 values. Binary64 cannot
  // distinguish the adjacent integers on either side of that point.
  assert.equal(call(44,0,0x10000010)[0],0x5d800000);
  assert.equal(call(44,1,0x10000010)[0],0x5d800001);
  assert.equal(call(48,0xffffffff,0x1000002f)[0],0x5d800001);
  assert.equal(call(44,0xffffffff,0xefffffef)[0],0xdd800001);
});

test('EUSER Math operates on double references, including aliased input and output',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const memory=new DataView(cpu.bytes.buffer,cpu.bytes.byteOffset,cpu.size);
  const call=(ordinal:number,x:number,alias=false)=>{
    cpu.reg(0,RAM_BASE);
    cpu.reg(1,RAM_BASE+(alias?0:8));
    memory.setFloat64(alias?0:8,x,true);
    const status=symbianMath(cpu,ordinal);
    assert.equal(cpu.reg(1),RAM_BASE+(alias?0:8));
    return [status,memory.getFloat64(0,true)];
  };
  assert.deepEqual(call(532,0),[0,1]);
  assert.deepEqual(call(532,Math.PI),[0,-1]);
  assert.deepEqual(call(540,Math.PI/2,true),[0,1]);
  assert.deepEqual(call(540,-Math.PI/2),[0,-1]);
  assert.deepEqual(call(542,-1,true),[0,Math.PI]);
  assert.deepEqual(call(542,1),[0,0]);
  assert.deepEqual(call(542,1.1),[-6,NaN]);
  assert.deepEqual(call(549,2,true),[0,Math.SQRT2]);
  assert.deepEqual(call(549,-0),[0,-0]);
  assert.deepEqual(call(549,Infinity),[-9,Infinity]);
  for(const x of [NaN,-1,-Infinity])assert.deepEqual(call(549,x),[-6,NaN]);
  for(const n of [532,540]){
    for(const x of [NaN,Infinity,-Infinity,1e10,-1e10])assert.deepEqual(call(n,x),[-6,NaN]);
  }
});

test('Math::Pow reads its exponent before writing an aliased result and reports range errors',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const memory=new DataView(cpu.bytes.buffer,cpu.bytes.byteOffset,cpu.size);
  cpu.reg(0,RAM_BASE);cpu.reg(1,RAM_BASE+8);cpu.reg(2,RAM_BASE);
  for(const [x,y,status,result] of [
    [-2,3,0,-8],[-2,.5,-6,NaN],[1,Infinity,0,1],[0,3,0,0],
    [2,1024,-9,Infinity],[-2,-1075,-10,-0],[.5,Infinity,0,0]
  ]){
    memory.setFloat64(8,x,true);memory.setFloat64(0,y,true);
    assert.equal(symbianMath(cpu,539),status);
    assert.equal(memory.getFloat64(0,true),result);
  }
});

test('Math::Int 535 truncates before saturating and writes exactly four bytes',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const memory=new DataView(cpu.bytes.buffer,cpu.bytes.byteOffset,cpu.size);
  cpu.reg(0,RAM_BASE);cpu.reg(1,RAM_BASE+8);
  memory.setUint32(4,0xdeadbeef,true);
  for(const [x,status,value] of [
    [3.9,0,3],[-3.9,0,-3],[NaN,-6,0],[2147483647.9,0,2147483647],
    [-2147483648.5,0,-2147483648],[2147483648,-9,2147483647],
    [-2147483649,-10,-2147483648],[Infinity,-9,2147483647],[-Infinity,-10,-2147483648],
  ]){
    memory.setFloat64(8,x,true);
    assert.equal(symbianMath(cpu,535),status);
    assert.equal(memory.getInt32(0,true),value);
    assert.equal(memory.getUint32(4,true),0xdeadbeef);
  }
});

test('Math::FRand updates all 64 seed bits twice, returning the scaled fraction in r1:r0',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const memory=new DataView(cpu.bytes.buffer,cpu.bytes.byteOffset,cpu.size);
  cpu.reg(0,RAM_BASE);
  // Exact words computed separately with integer arithmetic and binary64 packing.
  for(const [seed,after,low,high] of [
    [0n,0x7e1e278e7an,0xc000000a,0x3f6f8789],
    [0x7e1e278e7an,0xebcc9df0098520c4n,0x8558fed3,0x3fcdf009],
    [0xffffffffffffffffn,0x73742b2671n,0xc0000009,0x3f6cdd0a],
    [0x123456789abcdef0n,0xaf37c0102d9ce4ean,0x671579be,0x3fe0040b],
  ] as const){
    memory.setBigUint64(0,seed,true);
    assert.equal(symbianMath(cpu,550),low);
    assert.equal(cpu.reg(1),high);
    assert.equal(memory.getBigUint64(0,true),after);
  }
  memory.setBigUint64(0,0x123456789abcdef0n,true);
  assert.equal(symbianMath(cpu,548),0x55e6f7f7);
  assert.equal(symbianMath(cpu,548),0x40102d9c);
  assert.equal(memory.getBigUint64(0,true),0xaf37c0102d9ce4ean);
});

test('EUSER Math leaves unknown ordinals to the dispatcher and bounds-checks output before writes',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.reg(0,0);cpu.reg(1,0);
  assert.equal(symbianMath(cpu,1),undefined);
  const last=RAM_BASE+cpu.size-4;
  cpu.reg(0,last);cpu.reg(1,RAM_BASE);cpu.u32(last,0xface1234);
  for(const n of [532,540,549,548,550]){
    assert.throws(()=>symbianMath(cpu,n),/越界/);
    assert.equal(cpu.u32(last),0xface1234);
  }
});
