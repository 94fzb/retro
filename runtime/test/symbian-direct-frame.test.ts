import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Display} from '../src/core/symbian/display';
import {ScreenDevices} from '../src/core/symbian/screen-device';
import {resourceContinuation} from '../src/core/symbian/load-budget';

test('single-file decoders spend actual bytes across bounded host yields without resetting the per-frame budget',()=>{
  assert.equal(resourceContinuation(24e6,511,0),undefined);
  const small=resourceContinuation(24e6,512,0)!;
  assert.deepEqual(small,{steps:56e6,charged:512});
  assert.equal(resourceContinuation(small.steps,512,small.charged),undefined);
  assert.equal(resourceContinuation(256e6,8192,0),undefined);
  let charged=0;
  for(let step=144e6;step<272e6;step+=32e6){
    const next=resourceContinuation(step,320000,charged)!;
    assert.equal(next.steps,step+32e6);
    assert.equal(next.charged,(next.steps-16e6)/1024);
    assert.ok(next.charged>charged);
    charged=next.charged;
  }
  assert.equal(resourceContinuation(272e6,charged,charged),undefined);
  const final=resourceContinuation(272e6,320000,charged)!;
  assert.equal(final.steps,288e6);
  assert.equal(resourceContinuation(final.steps,64*1024*1024,final.charged),undefined);
});

test('screen hardware bitmap shares one guest-only RGB565 mapping with the LCD and GDI',async()=>{
  const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
  const cpu=await ArmCpu.create(wasm,1024*1024);
  const display=new Display(cpu,{bitmapPixels(){return undefined;}});
  const handle=RAM_BASE+4,info=handle+4,lcd=RAM_BASE+4096;
  let allocations=0;
  const devices=new ScreenDevices(cpu,display,size=>{
    assert.equal(size,32+240*320*2);
    allocations++;
    return lcd-32;
  },()=>{},()=>0);
  cpu.reg(0,handle);cpu.reg(1,info);
  cpu.fill(info,0xdd,32);
  const get=()=>devices.call('scdv.dll',10);
  cpu.u32(handle,0);assert.equal(get(),-19);
  cpu.u32(handle,-2);assert.equal(get(),-8);
  assert.equal(allocations,0);
  assert.equal(cpu.u32(info),0xdddddddd);
  cpu.u32(handle,-1);
  const first={left:0,top:0,right:1,bottom:1};
  display.background({x:0,y:0},first,0xff0000ff);
  assert.equal(get(),0);
  assert.deepEqual(Array.from({length:7},(_,i)=>cpu.u32(info+4*i)),[7,lcd,240,320,480,4,0]);
  assert.equal(cpu.u32(info+28),0xdddddddd);
  assert.equal(cpu.u16(lcd),31);
  cpu.u16(lcd,0xf800);
  cpu.u16(lcd+240*320*2-2,0x07e0);
  assert.equal(get(),0);
  assert.equal(allocations,1);
  const {rgba}=display.snapshot()!;
  assert.deepEqual([...rgba.subarray(0,4)],[255,0,0,255]);
  assert.deepEqual([...rgba.subarray(-4)],[0,255,0,255]);
  assert.equal(display.snapshot(1,true),undefined);
  display.background({x:0,y:0},first,0xff00ffff);
  assert.equal(cpu.u16(lcd),0x07ff);
  const bytes=Uint8Array.of(0x1f,0xf8);
  display.presentBitmap({identity:bytes,width:1,height:1,rgb565:{bytes,stride:2},
    read(){return 0xffff00ff;}},{x:0,y:0},first);
  assert.equal(cpu.u16(lcd),0xf81f);
  assert.equal(new Display(cpu,{bitmapPixels(){return undefined;}}).mapLcd(()=>0),0);
});

test('direct updates contain word-sized scanouts in guest RAM, detect pitch and revert after a new Create',async()=>{
  const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
  const cpu=await ArmCpu.create(wasm,1024*1024);
  const display=new Display(cpu,{bitmapPixels(){return undefined;}});
  let next=RAM_BASE+2048;
  function allocate(size:number){const p=next;next+=size;return p;}
  const devices=new ScreenDevices(cpu,display,allocate,()=>{},(_,slot)=>0xf0000000+slot*4);
  const bitmap=devices.call('scdv.dll',7)!;
  function call(slot:number,b:number,c=0){
    cpu.reg(0,bitmap);cpu.reg(1,b);cpu.reg(2,c);
    return devices.call('CDirectScreenBitmap',slot);
  }
  const rect=RAM_BASE+8,info=rect+16,status=info+28;
  cpu.u32(rect+8,240);cpu.u32(rect+12,320);
  assert.equal(call(3,rect),0);
  assert.equal(call(4,info),0);
  assert.equal(cpu.u32(info+16),480);
  const pixels=cpu.u32(info+4),idle=allocate(36);
  cpu.u32(idle,0x12345678);
  cpu.fill(pixels,0,240*320*4);
  cpu.u32(pixels,0x00443322);
  cpu.u32(pixels+240*320*4-4,0xff335577);
  assert.equal(cpu.u32(idle),0x12345678);
  assert.equal(call(5,status),0);
  const {rgba}=display.snapshot()!;
  assert.deepEqual([...rgba.subarray(0,4)],[0x44,0x33,0x22,255]);
  assert.deepEqual([...rgba.subarray(-4)],[0x33,0x55,0x77,255]);
  call(4,info);
  assert.equal(cpu.u32(info+16),960);
  assert.equal(cpu.u32(info+20),5);
  call(7,0);
  call(3,rect);call(4,info);
  assert.equal(cpu.u32(info+16),480);
  cpu.u16(cpu.u32(info+4),0xf800);
  call(5,status);
  assert.deepEqual([...display.snapshot()!.rgba.subarray(0,4)],[255,0,0,255]);
});
