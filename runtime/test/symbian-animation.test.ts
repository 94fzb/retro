import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {ActiveScheduler} from '../src/core/symbian/active';
import {BasicAnimations} from '../src/core/symbian/animation';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {ImageConversion} from '../src/core/symbian/image-conversion';
import {AppUi} from '../src/core/symbian/ui';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const fsPtr=RAM_BASE+128,owner=fsPtr+32,name=owner+128,pos=name+160,config=pos+8;
const gif=Buffer.from('47494638396101000100800000ff00000000ff'+
  '21f904000a0000002c0000000001000100000202440100'+
  '21f90400140000002c00000000010001000002024c01003b','hex');

async function setup(bytes=gif){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x20001234,vendor:'Test',name:'Test',version:'1',warnings:[],
    files:[{index:0,path:'!:\\images\\test.gif',operation:1,bytes}]});
  const fs=new FileServer(cpu,des,drives);
  fs.connect(fsPtr);
  let next=RAM_BASE+0x10000;
  const freed:number[]=[],alloc=(size:number)=>{const address=next;next+=size;return address;};
  const free=(address:number)=>freed.push(address);
  const traps:{library:string;ordinal:number}[]=[];
  const virtual=(library:string,ordinal:number)=>TRAP_BASE+4*(traps.push({library,ordinal})-1);
  const leave=(n:number):never=>{throw Error('leave '+n);};
  const scheduler=new ActiveScheduler(cpu,async()=>0);
  const ui=new AppUi(cpu,des,alloc,virtual,fs,undefined,free);
  const images=new ImageConversion(cpu,des,fs,ui.bitmaps,alloc,free,virtual,leave);
  const service=new BasicAnimations(cpu,fs,images,ui,scheduler,alloc,free,virtual,leave);
  const cone=(ordinal:number,a=0)=>ui.call({library:'cone.dll',identity:'cone.dll',ordinal},a,0)!;
  cpu.reg(13,RAM_BASE+2048);
  cone(64,owner);cone(25,owner);
  const session=cone(182)+44,window=cpu.u32(owner+40),gc=cone(287,owner);
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    if(n>=0)return service.call('animation.dll',n);
    const trap=traps[(cpu.u32(cpu.u32(args[0])-4*n)-TRAP_BASE)/4];
    return service.call(trap.library,trap.ordinal);
  }
  des.initBuf16(name,64);des.write16(name,'C:\\images\\test.gif');
  const provider=alloc(96);
  assert.equal(call(23,provider),provider);
  const load=()=>call(22,provider,fsPtr,name);
  const create=()=>call(6,provider,pos,session,window)!;
  const draw=(address:number,x=0)=>{
    assert.equal(call(29,address,gc),0);
    return [...ui.display.snapshot()!.rgba.subarray(x*4,x*4+3)];
  };
  return {cpu,call,load,create,draw,provider,scheduler,freed,window};
}

test('CBasicAnimation follows guest time, pause, position and finite loops',async()=>{
  const {cpu,call,load,create,draw,provider,scheduler,freed}=await setup();
  assert.equal(load(),0);
  const ptr=create(),red=[255,0,0],blue=[0,0,255];
  assert.deepEqual([cpu.u32(ptr+56),cpu.u32(ptr+60)],[1,1]);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.deepEqual(draw(ptr),red);
  assert.throws(load,/leave -14/);
  assert.equal(call(-3,ptr,config),0);
  await scheduler.runSlice(8,60000);
  assert.equal(call(-5,ptr),0);
  assert.equal((await scheduler.runSlice(8,1000000)).callbacks,0);
  assert.equal(call(-6,ptr),0);
  assert.equal((await scheduler.runSlice(8,39999)).callbacks,0);
  assert.deepEqual(draw(ptr),red);
  assert.equal((await scheduler.runSlice(8,1)).callbacks,1);
  assert.deepEqual(draw(ptr),blue);
  cpu.u32(pos,3);assert.equal(call(-9,ptr,pos),0);assert.equal(cpu.u32(ptr+28),3);
  assert.deepEqual(draw(ptr,3),blue);
  assert.equal((await scheduler.runSlice(8,300000)).callbacks,1);
  assert.deepEqual(draw(ptr,3),red);
  cpu.u32(config,0x61);cpu.u32(config+4,2);
  call(-3,ptr,config);
  assert.equal((await scheduler.runSlice(8,300000)).callbacks,2);
  assert.deepEqual(draw(ptr,3),blue);
  call(-4,ptr);assert.deepEqual(draw(ptr,3),red);
  call(-3,ptr,config);
  assert.equal(call(-1,ptr),0);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.deepEqual(freed.slice(-2),[provider,ptr]);
  assert.equal(call(25,provider),undefined);
});

test('provider rejects invalid files, sessions and observers before transferring ownership',async()=>{
  const bad=await setup(gif.subarray(0,21));
  assert.throws(bad.load,/leave -20/);
  assert.throws(bad.create,/leave -18/);
  assert.equal(bad.call(25,bad.provider),0);
  const {cpu,call,load,create,provider,window}=await setup();
  assert.throws(()=>call(22,provider,0,name),/leave -8/);
  load();
  assert.throws(()=>call(6,provider,pos,0,window),/leave -8/);
  cpu.u32(cpu.reg(13),owner);
  assert.throws(create,/leave -5/);
  cpu.u32(cpu.reg(13),0);
  const ptr=create();
  assert.throws(create,/leave -14/);
  assert.equal(call(8,ptr),0);
});
