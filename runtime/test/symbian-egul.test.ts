import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {egulCall} from '../src/core/symbian/egul';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const bitmap=RAM_BASE+0x100,alias=bitmap+32,session=alias+32,stack=session+32;

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const maps=new Bitmaps(cpu,()=>RAM_BASE+0x1000);
  function fbs(n:number,self:number,b=0){
    cpu.reg(0,self);cpu.reg(1,b);
    return maps.call('fbscli.dll',n);
  }
  function create(length:number,orientation:number,start:number,end:number,ws=session){
    cpu.reg(13,stack);
    [bitmap,ws,length,orientation].forEach((v,i)=>cpu.reg(i,v));
    cpu.u32(stack,start);cpu.u32(stack+4,end);
    return egulCall(cpu,maps,21);
  }
  return {cpu,maps,fbs,create};
}

test('EGUL #21 reads stacked TRgb values and fills a two-pixel-wide EColor64K vertical gradient',async()=>{
  const {cpu,maps,fbs,create}=await setup();
  fbs(31,bitmap);
  assert.equal(create(5,0,0x000000ff,0xffff8000),0);
  const source=maps.bitmapSource(bitmap)!;
  assert.deepEqual([source.width,source.height,source.mode],[2,5,7]);
  for(const x of [0,1]){
    assert.equal(source.read(x,0)>>>0,0xff0000ff);
    assert.equal(source.read(x,2)>>>0,0xff84417b);
    assert.equal(source.read(x,4)>>>0,0xffff8200);
  }
  assert.equal(fbs(225,bitmap),4);
  const data=fbs(108,bitmap)!;
  assert.equal(cpu.u16(data),31);
  assert.equal(cpu.u16(data+16),0xfc00);
});

test('EGUL #21 dithers low-contrast horizontal runs, preserving duplicates on recreation',async()=>{
  const {maps,fbs,create}=await setup();
  fbs(31,bitmap);
  fbs(31,alias);
  assert.equal(create(9,1,0,0x100000),0);
  assert.equal(fbs(30,alias,fbs(130,bitmap)),0);
  assert.equal(create(1,0,0x00ff00,0xff0000),0);
  const old=maps.bitmapSource(alias)!;
  assert.deepEqual([old.width,old.height],[9,2]);
  const red=(x:number,y:number)=>(old.read(x,y)>>>16)&255;
  assert.deepEqual(Array.from({length:9},(_,i)=>[red(i,0),red(i,1)]),
    [[0,0],[0,8],[8,0],[8,8],[8,8],[8,16],[16,8],[16,16],[16,16]]);
  assert.equal(maps.bitmapSource(bitmap)!.read(0,0)>>>0,0xff00ff00);
  assert.equal(create(2,1,0,0xffffff),0);
  assert.equal(maps.bitmapSource(bitmap)!.read(0,0)>>>0,0xff000000);
  assert.equal(maps.bitmapSource(bitmap)!.read(1,1)>>>0,0xffffffff);
});

test('EGUL #21 rejects invalid clients, geometry and oversized requests before drawing',async()=>{
  const {maps,fbs,create}=await setup();
  assert.equal(create(8,1,0,1),-8);
  fbs(31,bitmap);
  assert.equal(create(8,1,0,1,0),-8);
  assert.equal(create(8,1,0,1,0xffffffff),-8);
  assert.equal(create(0,1,0,1),-6);
  assert.equal(create(-1,1,0,1),-6);
  assert.equal(create(9,2,0,1),-6);
  assert.equal(create(0x7fffffff,0,0,1),-40);
  assert.equal(maps.bitmapSource(bitmap),undefined);
  assert.equal(create(8192,0,0x234567,0x234567),0);
  const source=maps.bitmapSource(bitmap)!;
  assert.equal(source.read(0,0),source.read(1,8191));
});

test('EGUL FontUtils converts signed points to twips with 32-bit arithmetic',async()=>{
  const {cpu,maps}=await setup();
  for(const value of [0,12,-9,0x7fffffff]){
    cpu.reg(0,value);
    assert.equal(egulCall(cpu,maps,108),Math.imul(value,20));
  }
  cpu.reg(0,230);
  assert.equal(egulCall(cpu,maps,106),12);
  assert.equal(egulCall(cpu,maps,107),undefined);
});
