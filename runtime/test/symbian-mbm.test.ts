import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {mbmFile,mbmRecord,readMbm} from '../src/core/symbian/mbm';

// Hand-built file store with a trailing directory. Each record has a
// SEpocBitmapHeader followed by the exact on-disk pixel bytes.
function words(...values:number[]) {
  return values.flatMap(v=>[v&255,(v>>>8)&255,(v>>>16)&255,v>>>24]);
}
function record(width:number,height:number,bits:number,color:number,rle:number,...data:number[]) {
  return [...words(40+data.length,40,width,height,0,0,bits,color,0,rle),...data];
}
function mbm(...records:number[][]) {
  const data:number[]=[], offsets:number[]=[];
  for (const rec of records) {
    offsets.push(20+data.length);
    data.push(...rec);
  }
  return Uint8Array.from([
    ...words(0x10000037,0x10000042,0,0x47396439,20+data.length),...data,
    ...words(records.length,...offsets),
  ]);
}
const red=[255,0,0,255], green=[0,255,0,255], blue=[0,0,255,255];
const gray=(v:number)=>[v,v,v,255];
const pixels=(rec:number[])=>Array.from(readMbm(mbm(rec),0).rgba);

test('single-frame MBM encoding preserves packed rows, display modes and scanline padding',()=>{
  for(const frame of [
    record(3,1,1,0,0,5,0,0,0),
    record(2,1,8,0,0,128,255,0,0),
    record(2,1,4,1,0,0x95,0,0,0),
    record(2,1,8,1,0,128,147,0,0),
    record(1,1,12,1,0,0x23,0x01,0,0),
    record(1,1,16,1,0,0,248,255,255),
    record(1,1,24,1,0,0,0,255,0,0,0,0,0,0,0,0,0),
    record(1,1,32,1,0,12,34,56,0),
    record(1,1,32,2,0,12,34,56,78),
    record(1,1,32,3,0,0,64,128,128),
  ]){
    const source=mbm(frame),layout=mbmRecord(source,0),rows=layout.decode();
    const file=mbmFile(layout,rows)!;
    assert.equal(file.size,source.length);
    const copy=file.encode();
    rows.fill(0);
    assert.deepEqual(copy,source);
  }
  const valid={width:1,height:1,mode:7,stride:4};
  for(const bad of [{width:0},{height:-1},{height:1.5},{mode:0},{mode:9},{mode:14},{stride:8},{height:2}])
    assert.equal(mbmFile({...valid,...bad},new Uint8Array(4)),undefined);
});

test('MBM selects a record inside a byte slice and skips raw RGB565 scanline padding',()=>{
  const file=mbm(
    record(1,1,8,0,1,3,10),
    record(1,2,16,1,0,0,248,0,0,224,7,255,255),
  );
  const slice=Uint8Array.from([99,...file,99]).subarray(1,-1);
  assert.deepEqual(readMbm(slice,1),{width:1,height:2,rgba:Uint8Array.from([...red,...green])});
  assert.deepEqual(Array.from(readMbm(slice,0).rgba),gray(10));
});

test('RGB565 RLE uses signed tags, words and runs spanning scanlines',()=>{
  const rec=record(2,2,16,1,3,255,0,248,1,224,7,0,31,0);
  assert.deepEqual(pixels(rec),[...red,...green,...green,...blue]);
  const literals=Array.from({length:128},(_,i)=>i);
  assert.deepEqual(pixels(record(128,1,8,0,1,128,...literals)),literals.flatMap(gray));
  assert.deepEqual(pixels(record(128,1,8,0,1,127,42)),Array(128).fill(42).flatMap(gray));
});

test('RGB444 occupies 16 bits and RLE stores length minus one in the high nibble',()=>{
  const rec=record(3,1,12,1,2,0x23,0x11,0x0f,0x00,0xff,0x0f);
  assert.deepEqual(pixels(rec),[17,34,51,255,17,34,51,255,...blue]);
  assert.deepEqual(pixels(record(1,1,12,1,0,0,15,0,0)),red);
});

test('masks keep gray levels, unpack low bits first and handle byte RLE before unpacking',()=>{
  assert.deepEqual(pixels(record(3,1,1,0,1,255,5,2,0)),[255,0,255].flatMap(gray));
  assert.deepEqual(pixels(record(4,1,2,0,0,0xe4,0,0,0)),[0,85,170,255].flatMap(gray));
  assert.deepEqual(pixels(record(2,1,4,0,0,0xa5,0,0,0)),[85,170].flatMap(gray));
  assert.deepEqual(pixels(record(3,1,8,0,1,254,0,128,1,255)),[0,128,255].flatMap(gray));
});

test('default Color16 and Color256 palettes differ from grayscale',()=>{
  assert.deepEqual(pixels(record(2,1,4,1,0,0x95,0,0,0)),[...red,...blue]);
  assert.deepEqual(pixels(record(4,1,8,1,0,5,30,220,108)),[...red,...green,...blue,...gray(17)]);
  assert.deepEqual(pixels(record(2,1,8,1,0,128,147,0,0)),[0,0,136,255,...gray(238)]);
});

test('BGR24 pads to four pixels, BGRx ignores spare bytes, BGRA returns straight alpha',()=>{
  assert.deepEqual(pixels(record(1,2,24,1,4,3,0,0,255,3,255,0,0)),[...red,...blue]);
  assert.deepEqual(pixels(record(2,1,32,1,5,254,0,0,255,255,0,0)),[...red,...blue]);
  assert.deepEqual(pixels(record(1,1,32,2,6,0,10,20,30,40)),[30,20,10,40]);
  assert.deepEqual(pixels(record(2,1,32,3,0,0,64,128,128,0,0,0,0)),[255,128,0,128,0,0,0,0]);
});

test('invalid file, directory, index, dimensions, bitmap header and formats fail before decoding',()=>{
  const rec=record(1,1,16,1,0,0,0,0,0);
  const file=mbm(rec,rec);
  for (const i of [-1,2,NaN,1.5,Infinity]) assert.throws(()=>readMbm(file,i),/索引/);
  for (const size of [0,20,file.length-1]) assert.throws(()=>readMbm(file.subarray(0,size),0),/MBM/);
  const table=20+rec.length*2;
  for (const [offset,value] of [
    [0,0],[4,0],[8,1],[12,0],[16,1],[16,0xffffffff],[table,0xffffffff],
    [table+4,0],[table+4,table],[table+8,61],[table+8,table+1],
    [20,39],[20,rec.length+1],[24,36],[28,0],[32,0xffffffff],[28,4194305],
    [44,15],[48,2],[52,2],[56,2],[56,255],
  ]) {
    const bad=file.slice();
    bad.set(words(value),offset);
    assert.throws(()=>readMbm(bad,0),/MBM/,String(offset));
  }
});

test('rejects incomplete, excessive, truncated and trailing bitmap data',()=>{
  for (const rec of [
    record(1,1,16,1,0,0,0),record(1,1,16,1,0,0,0,0,0,1),
    record(1,1,1,0,1,255),record(1,1,1,0,1,3,0,0,0),
    record(1,1,12,1,2,0,0,0),record(1,1,12,1,2,0,0xf0),
    record(1,1,16,1,3,0,0,0),record(1,1,16,1,3,254,0,0),
    record(1,1,16,1,3,2,0,0),record(2048,2048,16,1,3,0,0,0),
  ]) assert.throws(()=>pixels(rec),/MBM/);
});

const first=RAM_BASE+256, second=first+64;
async function server() {
  const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
  const cpu=await ArmCpu.create(wasm);
  let next=RAM_BASE+4096;
  const maps=new Bitmaps(cpu,size=>{
    const address=next;
    next+=size;
    return address;
  });
  function call(n:number,a:number,b=0,c=0) {
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
    return maps.call('fbscli.dll',n)!;
  }
  call(31,first);
  call(31,second);
  return {cpu,maps,call};
}

test('FBS Load retains native RGB565 and mask rows, duplicates survive replacement',async()=>{
  const {cpu,maps,call}=await server();
  const file=mbm(record(2,1,16,1,3,1,0,248),record(2,1,8,0,1,254,0,130,1,0));
  assert.equal(maps.load(first,file,0),0);
  assert.equal(call(109,first),7);
  assert.equal(call(30,second,call(130,first)),0);
  assert.equal(maps.load(first,file,1),0);
  assert.equal(call(109,first),4);
  assert.deepEqual(maps.bitmapPixels(first),{width:2,height:1,rgba:Uint8Array.from([...gray(0),...gray(130)])});
  assert.deepEqual(maps.bitmapPixels(second),{width:2,height:1,rgba:Uint8Array.from([...red,...red])});
  const data=call(108,second);
  assert.equal(cpu.u16(data),0xf800);
  cpu.u16(data,0x07e0);
  assert.deepEqual(Array.from(maps.bitmapPixels(second)!.rgba),[...green,...red]);
  const snapshot=maps.bitmapPixels(second)!;
  snapshot.rgba.fill(0);
  assert.equal(cpu.u16(data),0x07e0);
  assert.deepEqual(Array.from(maps.bitmapPixels(second)!.rgba),[...green,...red]);
});

test('FBS preserves packed layouts and does not alias uncompressed package data',async()=>{
  const {cpu,maps,call}=await server();
  const file=mbm(
    record(2,1,1,0,0,2,0,0,0),
    record(2,1,12,1,2,0x23,0x11),
    record(2,1,4,1,0,0x95,0,0,0),
    record(1,1,32,3,0,0,64,128,128),
  );
  const original=file.slice();
  for (const [index,mode] of [1,10,5,13].entries()) {
    assert.equal(maps.load(first,file,index),0);
    assert.equal(call(109,first),mode);
    assert.equal(call(225,first),4);
    assert.deepEqual(maps.bitmapPixels(first),readMbm(original,index));
    cpu.u32(call(108,first),0);
    assert.deepEqual(file,original);
  }
});

test('failed Load drops its own reference and charges expansion against the live budget',async()=>{
  const {maps,call,cpu}=await server();
  const file=mbm(record(2,1,16,1,3,1,0,248));
  assert.equal(maps.load(first+4,file,0),-8);
  assert.equal(maps.load(first,file,0),0);
  const handle=call(130,first);
  assert.equal(call(30,second,handle),0);
  assert.equal(maps.load(first,file,1),-6);
  assert.equal(maps.bitmapPixels(first),undefined);
  assert.equal(call(130,second),handle);
  assert.equal(maps.load(first,mbm(record(1,1,16,1,3,2,0,0)),0),-20);
  assert.equal(call(130,first),0);
  const size=second+64;
  cpu.u32(size,2048);cpu.u32(size+4,2048);
  assert.equal(call(26,second,size,12),0);
  assert.equal(maps.load(first,file,0),-4);
  call(25,second);
  assert.equal(maps.load(first,file,0),0);
});
