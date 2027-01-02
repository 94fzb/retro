import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Vibra} from '../src/core/symbian/vibra';
import {probeS60} from '../src/core/symbian/process';
import {readSis} from '../src/core/symbian/sis';
import {exe,sample} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const dll='hwrmvibraclient.dll';
async function setup(mode:'unsupported'|'disabled'|'enabled'|'error'='enabled'){
  const cpu=await ArmCpu.create(await wasm,8*1024*1024);
  let next=RAM_BASE+128,time=0;
  const freed:number[]=[],cleanup:number[]=[],requests:number[]=[];
  const methods=new Map<number,[string,number]>();
  const vibrate=mode==='unsupported'?undefined:mode==='disabled'?null:(ms:number)=>{
    if(mode==='error')throw Error('device unavailable');
    requests.push(ms);
  };
  const vibra=new Vibra(cpu,size=>{const addr=next;next+=size;return addr;},
    addr=>freed.push(addr),(library,slot)=>{
      const address=TRAP_BASE+methods.size*4;
      methods.set(address,[library,slot]);
      return address;
    },addr=>cleanup.push(addr),code=>{throw Error('leave '+code);},()=>time,vibrate);
  function create(n=2){
    cpu.reg(0,n===1||n===3?RAM_BASE+32:0);
    return vibra.call(dll,n)!;
  }
  function call(ptr:number,slot:number,b=0,c=0){
    cpu.reg(0,ptr);cpu.reg(1,b);cpu.reg(2,c);
    const address=cpu.u32(cpu.u32(ptr)+slot*4);
    return vibra.call(...methods.get(address)!);
  }
  return {cpu,vibra,methods,requests,cleanup,freed,create,call,advance:(ms:number)=>{time+=ms;}};
}

test('unsupported devices leave during construction and a disabled profile rejects starts without a host request',async()=>{
  const noDevice=await setup('unsupported');
  for(const n of [1,2,3,4])assert.throws(()=>noDevice.create(n),/leave -5$/);
  assert.deepEqual(noDevice.cleanup,[]);
  const {create,call,requests}=await setup('disabled');
  const ptr=create();
  assert.equal(call(ptr,9),2);
  assert.equal(call(ptr,15),2);
  assert.equal(call(ptr,10),1);
  assert.throws(()=>call(ptr,6,100),/leave -21$/);
  assert.throws(()=>call(ptr,11),/leave -21$/);
  assert.equal(call(ptr,8),0);
  assert.deepEqual(requests,[]);
});

test('NewL and NewLC create CBase-compatible handles with deleting and nondeleting destructors',async()=>{
  const {cpu,vibra,create,call,requests,methods,cleanup,freed}=await setup();
  const [a,b,c,d]=[1,2,3,4].map(create);
  assert.deepEqual(cleanup,[c,d]);
  for(const ptr of [a,b,c,d]){
    const table=cpu.u32(ptr);
    assert.deepEqual(methods.get(cpu.u32(table+8)),['euser.dll',2129]);
    assert.equal(call(ptr,9),1);
    assert.equal(call(ptr,10),2);
  }
  assert.equal(vibra.call(dll,5),undefined);
  assert.equal(vibra.call('other.dll',1),undefined);
  call(a,6,99);
  assert.equal(call(a,0),a);
  assert.equal(call(a,8),undefined);
  assert.equal(call(b,1),0);
  assert.deepEqual(freed,[b]);
  assert.deepEqual(requests,[99,0]);
  vibra.close();
  assert.equal(call(c,10),undefined);
});

test('durations expire on the guest clock, zero duration is bounded, zero intensity stops and close is idempotent',async()=>{
  const {vibra,create,call,requests,advance}=await setup();
  const ptr=create();
  assert.equal(call(ptr,6,200),0);
  advance(199);
  assert.equal(call(ptr,10),3);
  advance(1);
  assert.equal(call(ptr,10),2);
  call(ptr,8);
  call(ptr,7,0,-100);
  call(ptr,7,300,0);
  call(ptr,6,5000);
  call(ptr,8);
  call(ptr,11);
  advance(60);
  call(ptr,12,30);
  advance(30);
  call(ptr,13,50,100);
  vibra.close();vibra.close();
  assert.deepEqual(requests,[200,2000,0,2000,0,40,30,50,0]);
});

test('foreground reservation protects the motor and release cancels the owner only',async()=>{
  const {create,call,requests}=await setup();
  const a=create(),b=create();
  assert.throws(()=>call(a,4,0,1),/leave -21$/);
  assert.equal(call(a,3),0);
  assert.equal(call(a,4,0,0),0);
  call(a,6,99);
  assert.throws(()=>call(b,3),/leave -14$/);
  assert.throws(()=>call(b,6,99),/leave -14$/);
  assert.throws(()=>call(b,8),/leave -14$/);
  call(b,5);
  assert.equal(call(a,10),3);
  call(a,5);
  assert.equal(call(a,10),2);
  call(b,3);
  assert.deepEqual(requests,[99,0]);
});

test('invalid durations and intensities, unavailable host and excess objects fail without a false running status',async()=>{
  const {create,call,requests}=await setup();
  const ptr=create();
  for(const [slot,ms,intensity] of [[6,-1,0],[6,2147483,0],[7,1,-101],[7,1,101],[12,-1,0],[13,20,0],[13,20,101]])
    assert.throws(()=>call(ptr,slot,ms,intensity),/leave -6$/);
  assert.deepEqual(requests,[]);
  for(let i=1;i<32;i++)create();
  assert.throws(()=>create(),/leave -4$/);
  const bad=await setup('error');
  const other=bad.create();
  assert.throws(()=>bad.call(other,6,300),/leave -2$/);
  assert.equal(bad.call(other,10),2);
});

test('ARM SIS invokes the virtual start and status slots and process teardown cancels the motor',async()=>{
  const code=[
    0xe92d4010,0xe59fc028,0xe12fff3c,0xe1a04000, // push {r4,lr}, call NewL, r4 = object
    0xe3a01078,0xe5902000,0xe592c018,0xe12fff3c, // StartVibraL(120)
    0xe1a00004,0xe5902000,0xe592c028,0xe12fff3c, // VibraStatus()
    0xe8bd8010,2, // pop {r4,pc}, import
  ];
  const pkg=await readSis(sample({app:exe(code,[13],dll)}));
  const requests:number[]=[];
  const report=await probeS60(pkg,await wasm,undefined,undefined,undefined,undefined,undefined,{
    vibrate:ms=>requests.push(ms),clock:{wallMs:()=>0,monotonicMs:()=>0},
  });
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,3);
  assert.deepEqual(requests,[120,0]);
});
