import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import type {HandsetPixelDecoder} from '../src/core/handset/image';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {ImageConversion} from '../src/core/symbian/image-conversion';
import {hasHandler} from '../src/core/symbian/services';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const fsPtr=RAM_BASE+0x100,src=fsPtr+16,mime=src+256,status=mime+64,bitmap=status+32,mask=bitmap+32;
const pixels=Uint8ClampedArray.of(255,0,0,255,0,0,255,64);
// Synthetic headers for the isolated ABI tests. Full PNG files are decoded
// with the browser's ImageBitmap implementation in the UC smoke test.
const png=Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,
  0,0,0,2,0,0,0,1,8,6,0,0,0,0,0,0,0);
const indexed=Uint8Array.of(...png,0,0,0,2,116,82,78,83,255,0,0,0,0,0);
indexed[25]=3;

async function setup(decode?:HandsetPixelDecoder){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+65536);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x20001234,vendor:'Test',name:'Test',version:'1',warnings:[],
    files:[{index:0,path:'!:\\images\\test.png',operation:1,bytes:indexed}]});
  const fs=new FileServer(cpu,des,drives),bitmaps=new Bitmaps(cpu,n=>heap.alloc(n));
  assert.equal(fs.connect(fsPtr),0);
  const scheduler=new ActiveScheduler(cpu,async()=>0);
  const images=new ImageConversion(cpu,des,fs,bitmaps,n=>heap.alloc(n),p=>heap.free(p),
    (library,slot)=>{assert.equal(library,'CImageDecoder');return TRAP_BASE+slot*4;},
    n=>{throw Error('leave '+n);},decode);
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.u32(cpu.reg(13),args[4]??0);
    return images.call(n<0?'CImageDecoder':'imageconversion.dll',Math.abs(n),scheduler);
  }
  function create(ptr:number,mode:number){
    cpu.reg(0,ptr);bitmaps.call('fbscli.dll',31);
    assert.equal(typeof bitmaps.createSurface(ptr,2,1,mode),'object');
  }
  function set(bytes:Uint8Array){
    cpu.u32(src,bytes.length);cpu.write(src+4,bytes);
  }
  cpu.reg(13,RAM_BASE+0x800);
  create(bitmap,8);create(mask,4);set(png);
  return {cpu,images,des,bitmaps,heap,scheduler,call,create,set};
}

test('DataNewL #33 returns a stable TFrameInfo and vtable, Convert writes colour and alpha once',async()=>{
  let runs=0;
  const {cpu,bitmaps,heap,scheduler,call}=await setup(async(bytes,info,w,h)=>{
    runs++;assert.deepEqual(bytes,png);
    assert.deepEqual(info,{format:'png',width:2,height:1});
    assert.deepEqual([w,h],[2,1]);return pixels;
  });
  for(const n of [30,31,32,33,34,36,38,45,46,47,287,295,298,299])assert.ok(hasHandler('imageconversion.dll',n));
  const decoder=call(33,fsPtr,src)!;
  assert.equal(cpu.u32(cpu.u32(decoder)+16),TRAP_BASE+16);
  assert.equal(call(287,decoder),1);
  const frame=call(298,decoder,0)!;
  assert.equal(frame,call(298,decoder,0));
  assert.deepEqual([0,4,8,12,24,40,44,48,52,68,72,76].map(i=>cpu.u32(frame+i)),
    [0,0,2,1,24,51,2,1,8,3,2,1]);
  cpu.fill(src,0,40);
  cpu.u32(status+4,1);
  assert.equal(call(-4,decoder,status,bitmap,mask,0),0);
  assert.equal(cpu.u32(status),0x80000001);assert.equal(cpu.u32(status+4),3);
  assert.equal(runs,0);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.equal(cpu.u32(status),0);assert.equal(cpu.u32(status+4),1);
  assert.deepEqual([...bitmaps.bitmapPixels(bitmap)!.rgba],[255,0,0,255,0,0,255,255]);
  assert.deepEqual([...bitmaps.bitmapPixels(mask)!.rgba],[255,255,255,255,64,64,64,255]);
  assert.equal(call(-1,decoder),0);
  assert.equal(heap.usage.used,0);
});

test('an already-completed nested wait can return before queued image conversions start',async()=>{
  const {scheduler,cpu,call}=await setup(async()=>pixels);
  const decoder=call(33,fsPtr,src)!;
  assert.equal(call(32,decoder,status,bitmap),0);
  const ao=mask+64;
  await scheduler.call(1091,ao,0);
  cpu.u32(ao,ao+32);
  await scheduler.call(424,ao);
  cpu.u32(ao+4,0);
  await scheduler.call(1090,ao);
  assert.equal((await scheduler.runSlice(1,0)).callbacks,1);
  assert.equal(cpu.u32(status),0x80000001);
  assert.equal((await scheduler.runSlice(8,0)).callbacks,1);
  assert.equal(cpu.u32(status),0);
  assert.equal(call(-1,decoder),0);
});

test('FileNewL #36 uses RFs and detects indexed PNG transparency, WaitForRequest handles the exact status',async()=>{
  const {cpu,des,bitmaps,call,create,images,scheduler}=await setup(async()=>pixels);
  des.initBuf16(src,100);des.write16(src,'C:\\images\\test.png');
  assert.throws(()=>call(36,0,src),/leave -8/);
  const decoder=call(36,fsPtr,src,0,0x101f45c9)!;
  const frame=call(298,decoder)!;
  assert.equal(cpu.u32(frame+40),19);assert.equal(cpu.u32(frame+24),8);
  create(mask,1);
  call(31,decoder,status,bitmap,mask,0);
  assert.equal(await images.wait(scheduler,status+8),false);
  assert.equal(await images.wait(scheduler,status+8,status),true);
  assert.equal(cpu.u32(status),0);
  assert.equal(scheduler.takeRequest(status),true);
  assert.equal(scheduler.takeRequest(status),false);
  assert.equal(bitmaps.bitmapSource(mask)!.read(1,0)&255,0);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  des.initBuf8(mime,20);des.write8(mime,'IMAGE/PNG');
  assert.ok(call(38,fsPtr,src,mime));
  des.write8(mime,'image/jpeg');
  assert.throws(()=>call(38,fsPtr,src,mime),/leave -1/);
});

test('Cancel, stale FBS targets and deleting a decoder suppress delayed writes and preserve old pixels',async()=>{
  const pending=Promise.withResolvers<Uint8ClampedArray>();
  const {cpu,scheduler,call,create,bitmaps,images,heap}=await setup(()=>pending.promise);
  const decoder=call(33,fsPtr,src)!;
  call(-3,decoder,status,bitmap);
  const draining=scheduler.runSlice();
  assert.equal(call(30,decoder),0);
  assert.equal(cpu.u32(status)|0,-3);
  pending.resolve(pixels);await draining;
  assert.equal(cpu.u32(status)|0,-3);
  assert.equal(scheduler.takeRequest(status),true);
  assert.equal(scheduler.takeRequest(status),false,'cancel and stale completion emit only one signal');
  assert.ok(bitmaps.bitmapPixels(bitmap)!.rgba.every(x=>x===255));
  call(32,decoder,status,bitmap);
  create(bitmap,7);
  await scheduler.runSlice();
  assert.equal(cpu.u32(status)|0,-8);
  call(-3,decoder,status,bitmap);call(45,decoder);
  assert.equal(cpu.u32(status)|0,-3);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.ok(bitmaps.bitmapPixels(bitmap)!.rgba.every(x=>x===255));
  assert.ok(call(33,fsPtr,src));
  images.closeThread(scheduler);
  assert.equal(heap.usage.used,0);
});

test('CBufferedImageDecoder reuses one client for successive complete descriptors, including an alpha plane',async()=>{
  const seen:Uint8Array[]=[];
  const {cpu,call,scheduler,set,des,bitmaps,heap}=await setup(async bytes=>{seen.push(bytes);return pixels;});
  for(const n of [229,230,231,232,233,234,235,236,237,238,358,359,365,367])
    assert.ok(hasHandler('imageconversion.dll',n));
  assert.throws(()=>call(229,0),/leave -8/);
  const decoder=call(229,fsPtr)!;
  assert.equal(call(359,decoder),0);
  assert.equal(call(365,decoder),0);
  assert.throws(()=>call(230,decoder,src,0,0x101f45b0),/leave -1/);
  assert.equal(call(230,decoder,src,0,0x101f45c9),0);
  assert.equal(call(359,decoder),1);
  assert.equal(call(365,decoder),1);
  assert.equal(call(358,decoder),1);
  const frame=call(367,decoder)!;
  assert.equal(cpu.u32(frame+40),51);
  set(indexed); // source descriptor can now be overwritten
  assert.throws(()=>call(230,decoder,src),/leave -14/);
  call(234,decoder,status,bitmap,mask,1);
  await scheduler.runSlice();
  assert.equal(cpu.u32(status)|0,-6);
  call(234,decoder,status,bitmap,mask,0);
  assert.equal(cpu.u32(status),0x80000001);
  await scheduler.runSlice();
  assert.equal(cpu.u32(status),0);
  assert.equal(bitmaps.bitmapSource(mask)!.read(1,0)&255,64);
  assert.equal(call(232,decoder),0);
  assert.equal(call(359,decoder),0);
  des.initBuf8(mime,20);des.write8(mime,'image/png');
  call(231,decoder,src,mime);
  assert.equal(cpu.u32(call(367,decoder)!+40),19);
  call(235,decoder,status,bitmap);
  await scheduler.runSlice();
  assert.equal(cpu.u32(status),0);
  assert.deepEqual(seen,[png,indexed]);
  assert.equal(call(236,decoder),0);
  assert.equal(heap.usage.used,0);
});

test('buffered cancel, reset, deleting destructor and thread end invalidate queued writes',async()=>{
  let runs=0;
  const {cpu,call,scheduler,images,heap}=await setup(async()=>{runs++;return pixels;});
  const decoder=call(229,fsPtr)!;
  call(230,decoder,src);
  for(const op of [233,232,-1]){
    call(235,decoder,status,bitmap);
    call(op,decoder);
    assert.equal(cpu.u32(status)|0,-3);
    assert.equal((await scheduler.runSlice()).callbacks,0);
    if(op===233)assert.equal(call(359,decoder),1);
    if(op===232)call(230,decoder,src);
  }
  assert.equal(heap.usage.used,0);
  call(229,fsPtr);
  const opened=call(229,fsPtr)!;
  call(230,opened,src);
  call(235,opened,status,bitmap);
  images.closeThread(scheduler);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.equal(heap.usage.used,0);
  assert.equal(runs,0);
});

test('decoder work budget recovers on host yield and retained requests can complete',async()=>{
  const {images,call,cpu,set,scheduler}=await setup(async()=>pixels);
  const large=png.slice();
  new DataView(large.buffer).setUint32(16,2048);
  new DataView(large.buffer).setUint32(20,2048);
  set(large);
  const decoder=call(33,fsPtr,src)!;
  for(const expected of [0,0,0,-4]){
    call(32,decoder,status,bitmap);
    await scheduler.runSlice();
    assert.equal(cpu.u32(status)|0,expected);
  }
  call(32,decoder,status,bitmap);
  images.nextSlice();
  await scheduler.runSlice();
  assert.equal(cpu.u32(status),0);
});

test('Invalid headers, missing codecs, invalid masks and failed decode report Symbian errors',async()=>{
  const {cpu,call,set,scheduler}=await setup();
  set(png.slice(0,24));assert.throws(()=>call(33,fsPtr,src),/leave -22/);
  set(new Uint8Array(20));assert.throws(()=>call(33,fsPtr,src),/leave -1/);
  const huge=png.slice();huge[16]=1;
  set(huge);assert.throws(()=>call(33,fsPtr,src),/leave -40/);
  set(png);
  const decoder=call(33,fsPtr,src)!;
  call(32,decoder,status,bitmap);await scheduler.runSlice();
  assert.equal(cpu.u32(status)|0,-5);
  call(31,decoder,status,bitmap,bitmap);await scheduler.runSlice();
  assert.equal(cpu.u32(status)|0,-6);
  call(32,decoder,status,bitmap,1);await scheduler.runSlice();
  assert.equal(cpu.u32(status)|0,-6);
  const failed=await setup(async()=>{throw Error('broken');});
  failed.call(32,failed.call(33,fsPtr,src)!,status,bitmap);
  await failed.scheduler.runSlice();
  assert.equal(failed.cpu.u32(status)|0,-20);
  assert.ok(failed.bitmaps.bitmapPixels(bitmap)!.rgba.every(x=>x===255));
});
