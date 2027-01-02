import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu} from '../src/core/mrp/cpu';
import {aeabiLong,rvctLong} from '../src/core/symbian/long-integer';
import {probeS60} from '../src/core/symbian/process';
import {exe,uid} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const words=(x:bigint)=>[Number(x&0xffffffffn),Number(x>>32n&0xffffffffn)];
function registers(cpu:ArmCpu,...values:number[]){
  values.forEach((word,i)=>cpu.reg(i,word));
}

test('RVCT signed comparisons use opposite subtractions while unsigned CMP preserves the arguments',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const values=[0n,1n,-1n,0xffffffffn,0x100000000n,-0x100000000n,0x7fffffffffffffffn,-0x8000000000000000n];
  for(const a of values)for(const b of values)for(const n of [49,50,51]){
    registers(cpu,...words(a),...words(b));
    cpu.reg(16,0xf8000030);
    const result=rvctLong(cpu,n);
    const psr=cpu.reg(16);
    assert.equal(psr&0x0fffffff,0x08000030);
    assert.deepEqual([cpu.reg(2),cpu.reg(3)],words(b));
    if(n===51){
      assert.deepEqual([result,cpu.reg(1)],words(a));
      assert.equal(!!(psr&0x40000000),a===b);
      assert.equal(!!(psr&0x20000000),BigInt.asUintN(64,a)>=BigInt.asUintN(64,b));
    }else{
      assert.deepEqual([result,cpu.reg(1)],words(n===49?a-b:b-a));
      assert.equal(!!(psr&0x80000000)===!!(psr&0x10000000),n===49?a>=b:a<=b);
    }
  }
});

test('ARM apps branch on RVCT and soft-float flags immediately after returning from a trap',async()=>{
  for(const [library,n,a,b,cond,expected] of [
    ['drtrvct2_2.dll',49,5,9,10,0], // GE, LT
    ['drtrvct2_2.dll',50,5,9,10,1],
    ['drtrvct2_2.dll',51,5,9,2,0], // HS, LO
    ['dfpaeabi.dll',2,5,9,2,0], // subnormal doubles
    ['dfpaeabi.dll',3,5,9,2,1],
  ] as const){
    const bytes=exe([
      0xe1a0400e,0xe3a00000+a,0xe3a01000,0xe3a02000+b,0xe3a03000,
      0xe59fc00c,0xe12fff3c, // ldr ip,slot 10 / blx ip
      cond*0x10000000+0x03a00001,(cond+1)*0x10000000+0x03a00000,0xe12fff14,n,
    ],[10],library);
    const report=await probeS60({uid,name:'Test',vendor:'Retro',version:'1.0.0',warnings:[],
      files:[{path:'!:\\sys\\bin\\probe.exe',index:0,operation:1,bytes}]},await wasm);
    assert.equal(report.exitCode,expected,report.reason);
  }
});

test('RVCT arithmetic distinguishes signed extended, unsigned extended and paired 32-bit inputs',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const x=0x100000002n,y=0x3ffffffffn;
  for(const [i,a,b] of [
    [0,x,y],[1,x,-1n],[2,x,0xffffffffn],[3,-1n,-2n],[4,0xffffffffn,0xfffffffen],
  ] as const){
    for(const [base,answer] of [[43,a+b],[55,a*b],[63,b-a],[69,a-b]] as const){
      if(i<3)registers(cpu,...words(x),...words(y));
      else registers(cpu,0xffffffff,0xfffffffe,3,4);
      assert.deepEqual([rvctLong(cpu,base+i),cpu.reg(1)],words(answer));
    }
  }
  const a=0x80000000ffffffffn;
  for(const [n,answer] of [[48,a&y],[52,a^y],[53,-1n],[54,0xffffffffn],[60,-a],[61,~a],[62,a|y]] as const){
    registers(cpu,...words(a),...words(y));
    assert.deepEqual([rvctLong(cpu,n),cpu.reg(1)],words(answer));
  }
  for(const n of [28,42,68,74])assert.equal(rvctLong(cpu,n),undefined);
});

test('AEABI long shifts, multiplication and divmod return complete low and high words',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const a=-0x7fffffffffffffffn,u=BigInt.asUintN(64,a),b=3n;
  for(const count of [0n,1n,31n,32n,63n,64n]){
    for(const [n,answer] of [[136,a>>count],[140,u<<count],[141,u>>count]] as const){
      registers(cpu,...words(a),Number(count),0);
      assert.deepEqual([aeabiLong(cpu,n),cpu.reg(1)],words(answer));
    }
  }
  registers(cpu,...words(a),0xffffffff,0);
  assert.deepEqual([aeabiLong(cpu,140),cpu.reg(1)],[0,0]);
  registers(cpu,...words(a),...words(b));
  assert.equal(aeabiLong(cpu,137),-1);
  assert.equal(aeabiLong(cpu,156),1);
  assert.deepEqual([aeabiLong(cpu,142),cpu.reg(1)],words(a*b));
  for(const [n,x] of [[139,a],[157,u]] as const){
    registers(cpu,...words(x),...words(b));
    assert.deepEqual([aeabiLong(cpu,n),cpu.reg(1),cpu.reg(2),cpu.reg(3)],[...words(x/b),...words(x%b)]);
    registers(cpu,...words(x),0,0);
    assert.throws(()=>aeabiLong(cpu,n),/除零/);
  }
  assert.equal(aeabiLong(cpu,138),undefined);
});
