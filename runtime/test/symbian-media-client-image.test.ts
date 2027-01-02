import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import type {HandsetPixelDecoder} from '../src/core/handset/image';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {Descriptors} from '../src/core/symbian/descriptors';
import {ImageConversion} from '../src/core/symbian/image-conversion';
import {MediaClientImage} from '../src/core/symbian/media-client-image';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const observer=RAM_BASE+0x100,table=observer+24,descriptor=observer+64,frame=descriptor+128;
const bitmap=frame+128,mask=bitmap+64,other=mask+64;
const opened=0x1000040,converted=0x1000044;
// A 2 x 1 RGBA PNG header. Only the browser's pixel decoder is substituted.
const png=Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,
  0,0,0,2,0,0,0,1,8,6,0,0,0,0,0,0,0);
const pixels=Uint8ClampedArray.of(255,0,0,255,0,0,255,64);

async function fixture(decode:HandsetPixelDecoder=async()=>pixels,
  readResource:ConstructorParameters<typeof ImageConversion>[2]['readResource']=()=>assert.fail('unexpected file read')){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  cpu.reg(13,RAM_BASE+0x800);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+0x10000);
  const allocate=(size:number)=>heap.alloc(size),free=(p:number)=>heap.free(p);
  const traps=new Map<number,[string,number]>();
  const virtual=(library:string,slot:number)=>{
    const addr=0xf0000000+4*traps.size;
    traps.set(addr,[library,slot]);
    return addr;
  };
  const leave=(code:number):never=>{throw Error('leave '+code);};
  const calls:number[][]=[];
  const hooks:{notify?:(address:number)=>void}={};
  const invoke=async(address:number,...args:number[])=>{
    calls.push([address,...args]);hooks.notify?.(address);return 0;
  };
  const scheduler=new ActiveScheduler(cpu,invoke);
  const bitmaps=new Bitmaps(cpu,allocate);
  const images=new ImageConversion(cpu,des,{session:()=>0,readResource},
    bitmaps,allocate,free,virtual,leave,decode);
  const media=new MediaClientImage(cpu,des,bitmaps,images,allocate,free,virtual,invoke,leave);
  cpu.u32(observer,table);cpu.u32(table+4,opened);cpu.u32(table+8,converted);
  cpu.u32(descriptor,png.length);cpu.write(descriptor+4,png);
  for(const ptr of [bitmap,mask,other]){
    cpu.reg(0,ptr);assert.equal(bitmaps.call('fbscli.dll',31),ptr);
  }
  const create=(ptr:number,w=2,h=1,mode=12)=>{
    const target=bitmaps.createSurface(ptr,w,h,mode);
    if(typeof target==='number')assert.fail('bitmap creation failed: '+target);
    return target;
  };
  const pixel=(ptr:number,x:number,y=0)=>bitmaps.bitmapSource(ptr)!.read(x,y)>>>0;
  function dispatch(library:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.u32(cpu.reg(13),args[4]??0);
    return media.call(library,n,scheduler);
  }
  const call=(n:number,...args:number[])=>dispatch('mediaclientimage.dll',n,...args);
  const method=(ptr:number,slot:number,...args:number[])=>{
    const [library,ordinal]=traps.get(cpu.u32(cpu.u32(ptr)+4*slot))!;
    assert.equal(ordinal,slot);
    return dispatch(library,slot,ptr,...args);
  };
  const run=async()=>(await scheduler.runSlice()).callbacks;
  return {cpu,heap,media,call,method,bitmaps,create,pixel,scheduler,run,calls,hooks};
}

test('MDA OpenComplete can query the legacy frame and start both ConvertL overloads',async()=>{
  const {cpu,heap,call,method,create,pixel,run,calls,hooks}=await fixture();
  const reader=call(29,observer,0)!;
  create(bitmap);create(mask,2,1,4);
  cpu.fill(frame,0xcc,88);
  assert.equal(call(30,reader,descriptor,0,0,0),0);
  assert.throws(()=>method(reader,7,bitmap,0),/leave -18/);
  assert.deepEqual(calls,[]);
  hooks.notify=address=>{
    if(address===opened){
      assert.equal(method(reader,11),1);
      assert.equal(method(reader,10,0,frame),0);
      assert.deepEqual([8,12,24,44,48,52].map(i=>cpu.u32(frame+i)),[2,1,24,2,1,0xcccccccc]);
      assert.equal(method(reader,8,bitmap,mask,0),0);
    }else if(calls.length===2){
      assert.equal(pixel(bitmap,1),0xff0000ff);
      assert.equal(pixel(mask,1)&255,64);
      assert.equal(method(reader,7,bitmap,0),0);
    }
  };
  assert.equal(await run(),3);
  assert.deepEqual(calls,[[opened,observer,0],[converted,observer,0],[converted,observer,0]]);
  assert.equal(pixel(bitmap,1),0x400000ff);
  assert.equal(method(reader,6),0);
  assert.equal(method(reader,1),0);
  assert.equal(heap.allocations.size,0);
});

test('MDA file open consumes the guest path immediately and defers the result, including errors',async()=>{
  let result:number|Uint8Array=png;
  const {call,method,create,pixel,run,calls,heap}=await fixture(undefined,(name,session,max)=>{
    assert.deepEqual([name,session,max],[descriptor,0,8*1024*1024]);
    return result;
  });
  const file=call(31,observer)!;
  create(bitmap);
  assert.equal(call(30,file,descriptor),undefined);
  assert.equal(call(32,file,descriptor),0);
  assert.equal(method(file,11),0);
  method(file,9);
  assert.equal(await run(),0);
  call(32,file,descriptor);
  result=-1;
  assert.deepEqual(calls,[]);
  assert.equal(await run(),1);
  assert.equal(method(file,11),1);
  method(file,7,bitmap,0);
  await run();
  assert.equal(pixel(bitmap,1),0x400000ff);
  call(32,file,descriptor);
  await run();
  assert.equal(method(file,11),0);
  call(32,file,0,1);
  await run();
  assert.deepEqual(calls,[[opened,observer,0],[converted,observer,0],[opened,observer,-1],[opened,observer,-5]]);
  method(file,1);
  assert.equal(heap.allocations.size,0);
});

test('MDA opens are replaceable, bounded and return errors through the observer',async()=>{
  const {cpu,call,method,calls,run}=await fixture();
  const reader=call(29,observer)!;
  call(30,reader,descriptor);
  cpu.u32(descriptor,0x10000000+8*1024*1024+1);
  call(30,reader,descriptor);
  assert.equal(await run(),1);
  cpu.u32(descriptor,0);call(30,reader,descriptor);await run();
  cpu.u32(descriptor,16);cpu.fill(descriptor+4,0,16);
  call(30,reader,descriptor);await run();
  assert.deepEqual(calls,[[opened,observer,-40],[opened,observer,-22],[opened,observer,-1]]);
  assert.equal(method(reader,11),0);
  call(30,reader,descriptor);
  call(9,reader);
  assert.equal(await run(),0);
});

test('MDA rejects replaced bitmap and mask handles, silent cancellation permits reuse',async()=>{
  const {call,method,create,pixel,run,calls}=await fixture();
  const reader=call(29,observer)!;
  call(30,reader,descriptor);await run();
  create(bitmap);create(mask,2,1,4);
  call(19,reader,bitmap,mask,0);
  create(mask,2,1,4);await run();
  call(20,reader,bitmap,0);
  create(bitmap);await run();
  assert.equal(pixel(bitmap,0),0xffffffff);
  call(20,reader,bitmap,1);await run();
  method(reader,7,bitmap,0);
  method(reader,9);
  assert.equal(await run(),0);
  call(20,reader,bitmap,0);
  method(reader,1);
  assert.equal(call(29,observer),reader);
  assert.equal(await run(),0);
  assert.deepEqual(calls,[[opened,observer,0],[converted,observer,-8],[converted,observer,-8],[converted,observer,-6]]);
});

test('MDA scaler replaces pending work, resizes to fit or stretches, and detects stale surfaces',async()=>{
  const {call,method,create,pixel,bitmaps,calls,run}=await fixture();
  const scaler=call(3)!;
  const src=create(bitmap);
  src.write(0,0,0xffff0000);src.write(1,0,0xff0000ff);
  create(other,4,4);
  call(5,scaler,observer,bitmap,other,0);
  call(5,scaler,observer,bitmap,other,1);
  assert.deepEqual(calls,[]);
  assert.equal(await run(),1);
  assert.equal(bitmaps.bitmapSource(other)!.height,2);
  assert.equal(pixel(other,1,1),0xffff0000);
  assert.equal(pixel(other,2,1),0xff0000ff);
  create(other,4,4);
  call(5,scaler,observer,bitmap,other,0);await run();
  assert.equal(pixel(other,3,3),0xff0000ff);
  call(5,scaler,observer,bitmap,other,1);
  create(other);await run();
  assert.equal(pixel(other,0),0xffffffff);
  call(5,scaler,observer,bitmap,other,1);
  create(bitmap);await run();
  call(5,scaler,observer,bitmap,other,1);
  call(2,scaler);
  assert.equal(await run(),0);
  call(5,scaler,observer,bitmap,other,1);
  method(scaler,1);
  assert.equal(await run(),0);
  assert.deepEqual(calls,[0,0,-8,-8].map(error=>[converted,observer,error]));
});

test('MDA thread teardown suppresses pending callbacks and releases objects and sources',async()=>{
  const {cpu,media,heap,call,create,run,calls,scheduler}=await fixture();
  const reader=call(29,observer)!,scaler=call(3)!;
  call(30,reader,descriptor);await run();
  create(bitmap);create(other);
  call(20,reader,bitmap,0);
  call(5,scaler,observer,bitmap,other,0);
  cpu.reg(0,reader);
  const foreign=new ActiveScheduler(cpu,async()=>0);
  assert.equal(media.call('mediaclientimage.dll',9,foreign),undefined);
  media.closeThread(foreign);
  assert.equal(heap.allocations.size,2);
  media.closeThread(scheduler);
  assert.equal(await run(),0);
  assert.equal(heap.allocations.size,0);
  assert.deepEqual(calls,[[opened,observer,0]]);
  heap.alloc(heap.left);
  assert.throws(()=>call(29,observer),/leave -4/);
});
