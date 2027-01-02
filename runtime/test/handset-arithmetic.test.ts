// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,RETURN_ADDRESS,TRAP_BASE} from '../src/core/handset/arm';
import {ArmService,ArmServices} from '../src/core/handset/arm-services';
import {softFloat} from '../src/core/symbian/soft-float';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const create=async()=>ArmCpu.create(await wasm,1024*1024);
async function harness(){
  const cpu=await create(),services=ArmServices.create(cpu)!;
  const sp=RAM_BASE+cpu.size-64,flags=0xb0000010;
  cpu.reg(13,sp);
  return (op:number)=>{
    const entry=TRAP_BASE+4*op;
    services.bind(op,op);
    return (args:number[],expected?:number[])=>{
      args.forEach((word,i)=>cpu.reg(i,word));
      cpu.reg(14,RETURN_ADDRESS);
      cpu.reg(16,flags);
      cpu.branch(entry);
      const status=services.run(20,64,RAM_BASE,RAM_BASE+cpu.size);
      assert.equal(status,expected?2:1);
      assert.equal(services.count,expected?1:0);
      const words=expected??args;
      assert.equal(cpu.reg(0),words[0]>>>0);
      assert.equal(cpu.reg(1),words[1]>>>0);
      assert.equal(cpu.reg(2),args[2]>>>0);
      assert.equal(cpu.reg(3),args[3]>>>0);
      assert.equal(cpu.reg(13),sp);
      assert.equal(cpu.reg(14),RETURN_ADDRESS);
      assert.equal(cpu.reg(15),expected?RETURN_ADDRESS:entry);
      assert.equal(cpu.reg(16),flags);
    };
  };
}

function randomWords(){
  let seed=0xb5727718;
  return ()=>seed=(Math.imul(seed,1664525)+1013904223)>>>0;
}

test('signed and unsigned divrem match the host, including INT_MIN / -1 and zero divisors',async()=>{
  const bind=await harness(),random=randomWords();
  const edges=[0,1,2,3,0x7fffffff,0x80000000,0x80000001,0xfffffffd,0xffffffff];
  for(const op of [ArmService.SignedDiv,ArmService.UnsignedDiv]){
    const run=bind(op);
    const check=(lo:number,hi:number)=>{
      const signed=op===ArmService.SignedDiv,x=signed?lo|0:lo,y=signed?hi|0:hi;
      run([lo,hi,123,456],y?[Math.trunc(x/y),x%y]:undefined);
    };
    for(const a of edges)for(const b of edges)check(a,b);
    for(let i=0;i<512;i++)check(random(),random());
  }
});

test('Wasm scalar operations match softFloat bits or preserve all inputs for NaN fallback',async()=>{
  const bind=await harness(),host=await create(),random=randomWords();
  const bits=new DataView(new ArrayBuffer(16));
  const edges=[0,-0,1,-3.75,2**31,2**32,-(2**32),Number.MIN_VALUE,2**-149,
    2**-24,Number.MAX_VALUE,Infinity,-Infinity,NaN];
  for(const n of [7,8,10,12,13,14,15,16,17,18,19,20,21,22,23,24,25,27,
                  29,30,31,32,33,34,35,36,37,38,39,40,41,42,45,46]){
    const run=bind(ArmService.FloatBase+n);
    const check=(args:number[])=>{
      args.forEach((word,i)=>host.reg(i,word));
      const lo=softFloat(host,n)!,hi=host.reg(1);
      bits.setUint32(0,lo,true);
      bits.setUint32(4,hi,true);
      // Sign inversion and unordered comparison have exact NaN behavior.
      // Only arithmetic/conversion yielding NaN must defer to JS.
      const fallback=[12,19,20,22,23,24].includes(n)&&Number.isNaN(bits.getFloat64(0,true))||
        [7,29,36,37,39,40].includes(n)&&Number.isNaN(bits.getFloat32(0,true));
      run(args,fallback?undefined:[lo,hi]);
    };
    for(const x of edges)for(const y of edges){
      if(n<=23){bits.setFloat64(0,x,true);bits.setFloat64(8,y,true);}
      else{bits.setFloat32(0,x,true);bits.setFloat32(4,y,true);bits.setFloat64(8,1,true);}
      check([0,4,8,12].map(i=>bits.getUint32(i,true)));
    }
    check([0x7fa54321,0xfff00001,0xffffffff,0x7ff12345]);
    for(let i=0;i<128;i++)check([random(),random(),random(),random()]);
  }
});

test('flag-changing comparisons and 64-bit integer conversions remain host calls',async()=>{
  const bind=await harness();
  for(const n of [1,2,3,4,5,6,9,11,26,28,43,44,47,48]){
    bind(ArmService.FloatBase+n)([0xffffffff,0x40000000,123,456]);
  }
});
