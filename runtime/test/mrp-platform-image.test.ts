// SPDX-License-Identifier: MIT
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {handsetImageInfo} from '../src/core/handset/image';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {MrpVM} from '../src/core/mrp/vm';
import {app} from './mrp-fixture';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
// Minimal header for a two-pixel synthetic decoder, not a complete asset.
const png=Uint8Array.of(137,80,78,71,13,10,26,10,0,0,0,13,73,72,68,82,0,0,0,2,0,0,0,1);
const jpeg=Uint8Array.of(255,216,255,224,0,3,0,255,192,0,8,8,0,1,0,2,1);
const gif=Uint8Array.of(71,73,70,56,57,97,2,0,1,0,0,0,0);
const bmp=new Uint8Array(54);
bmp.set([66,77]);bmp[14]=40;bmp[18]=2;bmp[22]=1;

test('Java auto size and MRP image query share bounded header parsing',()=>{
  for(const [format,bytes] of [['png',png],['jpeg',jpeg],['bmp',bmp],['gif',gif]] as const){
    assert.deepEqual(handsetImageInfo(bytes),{format,width:2,height:1});
    assert.equal(handsetImageInfo(bytes.subarray(0,bytes.length-1)),undefined);
    const data=new Uint8Array(bytes.length+10);data.set(bytes,7);
    assert.equal(handsetImageInfo(data.subarray(7))?.format,format);
  }
  const corrupt=jpeg.slice();corrupt[5]=255;
  assert.equal(handsetImageInfo(corrupt),undefined);
  assert.equal(handsetImageInfo(new Uint8Array()),undefined);
});

async function setup(platform=1){
  const stats={decoded:0,closed:0};
  const vm=await MrpVM.create(await wasm,{
    decodeImage:async(bytes:Uint8Array)=>{
      stats.decoded++;
      assert.deepEqual(bytes,png);
      return {width:2,height:1,close(){stats.closed++;}};
    },
    createCanvas:(width:number,height:number)=>({getContext(){
      const pixels=new Uint8ClampedArray(width*height*4);
      return {drawImage(){
        for(let i=0;i<width*height;i++)pixels.set(i%width<width/2?[255,0,0,255]:[0,0,255,128],i*4);
      },getImageData:()=>({data:pixels})};
    }}),
  });
  await vm.load(app(240,320,platform));
  const c=vm.cpu,sp=RAM_BASE+c.size-128,request=vm.allocate(64),out=vm.allocate(16),src=vm.allocate(64);
  c.write(src,png);
  const call=(op:number,fields:number[],output=out,lengthOut=out+4,callbackOut=out+8)=>{
    fields.forEach((value,i)=>c.u32(request+4*i,value));
    [op,request,fields.length*4,output].forEach((v,i)=>c.reg(i,v));
    c.reg(13,sp);c.u32(sp,lengthOut);c.u32(sp+4,callbackOut);
    return vm.api(0x98);
  };
  const draw=(x=0,y=0,w=0,h=0)=>call(3010,[src,png.length,1,x,y,w,h],0,0,0);
  return {vm,c,src,out,call,draw,stats};
}
for(const platform of [1,2]){
  test('platform '+platform+' query returns dimensions, type and ownership for streams and mounted paths',async()=>{
    const {vm,c,src,out,call,stats}=await setup(platform);
    for(const [index,bytes] of [bmp,jpeg,png,gif].entries()){
      c.write(src,bytes);
      assert.equal(await call(3001,[src,bytes.length,1]),0);
      const p=c.u32(out);
      assert.deepEqual([c.u32(p),c.u32(p+4),c.u32(p+8)],[2,1,index]);
      assert.equal(c.u32(out+4),12);assert.equal(c.u32(out+8),0);
    }
    vm.files.mount('test.png',png);
    assert.equal(await call(3001,[vm.putString('TEST.png'),0,0]),0);
    assert.equal(c.u32(c.u32(out)+8),2);
    assert.equal(await call(3001,[vm.putString('../other'),0,0]),-1);
    assert.equal(await call(3001,[src,gif.length,1],out,out+2),-1);
    assert.equal(stats.decoded,0);
  });
  test('platform '+platform+' image decoding writes RGB565 using guest order, clipping and inline alpha',async()=>{
    const {vm,c,src,call,draw,stats}=await setup(platform);
    const target=vm.allocate(16);c.fill(target,0x77,16);
    assert.equal(await call(3002,[src,png.length,2,1,1,target],0,0,0),0);
    assert.equal(c.u16(target),0xf800);assert.equal(c.u16(target+2),31);assert.equal(c.u16(target+4),0x7777);
    assert.deepEqual([...c.read(target,4)],platform===1?[0,248,31,0]:[248,0,0,31]);
    assert.equal(await draw(-1,0),0);
    assert.equal(c.u16(vm.framebuffer),16);
    const sprite=vm.displayList.snapshot().at(-1);
    assert.deepEqual(sprite.rect,[0,0,1,1]);
    assert.equal(sprite.x,-1);assert.equal(sprite.width,2);
    assert.deepEqual([...sprite.rgba],[255,0,0,255,0,0,255,128]);
    assert.equal(await draw(0,1),0);
    assert.equal(c.u16(vm.framebuffer+480),0xf800);
    assert.deepEqual(stats,{decoded:1,closed:1});
    assert.equal(await draw(239,319,4,3),0);
    assert.equal(c.u16(vm.framebuffer+240*320*2-2),0xf800);
    assert.deepEqual(stats,{decoded:2,closed:2});
    const before=c.read(vm.framebuffer,240*320*2).slice();
    const records=vm.displayList.snapshot();
    c.u32(c.u32(vm.table+0x16c),target);c.u32(c.u32(vm.table+0x170),2);c.u32(c.u32(vm.table+0x174),1);
    c.fill(target,0,16);
    assert.equal(await draw(),0);
    assert.equal(c.u16(target),0xf800);
    assert.deepEqual(c.read(vm.framebuffer,240*320*2),before);
    assert.deepEqual(vm.displayList.snapshot(),records);
  });
}

test('short, unrecognized and oversized images or invalid destinations never write',async()=>{
  const {vm,c,src,out,call,draw,stats}=await setup();
  const target=vm.allocate(16);c.fill(target,0x55,16);c.fill(out,0x77,16);
  assert.equal(await call(3001,[src,4,1]),-1);
  assert.equal(await call(3001,[src,png.length,9]),-1);
  assert.equal(await call(3001,[src,png.length]),-1);
  assert.equal(await call(3001,[src,4*1024*1024+1,1]),-1);
  assert(c.read(out,16).every(x=>x===0x77));
  assert.equal(await call(3002,[src,png.length,2,1,1,0]),-1);
  assert.equal(await draw(0,0,0,2),-1);
  assert.equal(await draw(0,0,2048,2048),-1);
  await assert.rejects(call(3002,[src,png.length,2,1,1,RAM_BASE+c.size-2]),/越界/);
  await assert.rejects(call(3002,[src,png.length,2,1,1,vm.framebuffer-2]),/缓冲区/);
  c.write(src+16,Uint8Array.of(255,255,255,255));
  assert.equal(await call(3001,[src,png.length,1]),-1);
  assert.equal(stats.decoded,0);
  c.write(src,png);
  vm.host.decodeImage=async()=>{throw Error('invalid image');};
  assert.equal(await call(3002,[src,png.length,2,1,1,target]),-1);
  assert(c.read(target,16).every(x=>x===0x55));
  c.chargeImage(31*1024*1024);
  assert.throws(()=>c.chargeImage(1024*1024),/超过/);
});
test('replaying repeated translucent images retains both compositing steps',async()=>{
  const {vm,c,draw,stats}=await setup();
  await draw();
  const first=c.u16(vm.framebuffer+2);
  await draw();
  assert.equal(first,16);
  assert.equal(c.u16(vm.framebuffer+2),24);
  assert.equal(stats.decoded,1);
  const layers=vm.displayList.snapshot().filter(r=>r.kind==='bitmap');
  assert.equal(layers.length,2);
  assert.deepEqual([...layers[1].background.subarray(4)],[0,0,132,255]);
});

test('a pending decode cannot overwrite the screen after exit',async()=>{
  const {vm,c,draw}=await setup();
  const ready=Promise.withResolvers<{width:number;height:number;close:()=>void}>();
  vm.host.decodeImage=()=>ready.promise;
  const pending=draw();
  vm.stop();
  let closed=false;ready.resolve({width:2,height:1,close:()=>{closed=true;}});
  assert.equal(await pending,-1);assert(closed);
  assert.equal(c.u16(vm.framebuffer),0);
});
