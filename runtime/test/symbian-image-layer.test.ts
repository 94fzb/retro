import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Display,over,transferBitmap,type PixelTarget,type Rect} from '../src/core/symbian/display';
import {ScreenFonts} from '../src/core/symbian/fonts';
import {ImagePool,type ImageDraw} from '../src/core/symbian/image-layer';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const src=RAM_BASE+0x100,dst=src+32,mask=dst+32,point=mask+32,box=point+16,stack=box+16,util=stack+32;
// Two uncompressed RGB565 records. The second contains eight pixels.
const path='C:\\Private\\01020304\\Atlas.mbm';
const mbm=new Uint8Array(new Uint32Array([
  0x10000037,0x10000042,0,0x47396439,120,
  44,40,1,1,0,0,16,1,0,0,0,
  56,40,4,2,0,0,16,1,0,0,0x07e0f800,0xffff001f,0xf80007e0,0x001fffff,
  2,20,64,
]).buffer);
const red=0xffff0000,green=0xff00ff00,blue=0xff0000ff,white=0xffffffff;
async function setup(track=true){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  let next=RAM_BASE+0x1000;
  const alloc=(n:number)=>{const p=next;next+=Math.ceil(n/8)*8;return p;};
  const fonts=new ScreenFonts(cpu,new Descriptors(cpu),alloc,()=>{},()=>0);
  const maps=new Bitmaps(cpu,alloc,undefined,fonts);
  if(track)maps.trackImages(new ImagePool());
  function fbs(n:number,p:number,b=0){cpu.reg(0,p);cpu.reg(1,b);return maps.call('fbscli.dll',n)!;}
  function load(){
    assert.equal(fbs(31,src),src);
    assert.equal(maps.load(src,mbm,1,path),0);
    return maps.bitmapSource(src)!;
  }
  function surface(p:number,w:number,h:number,mode=11){
    assert.equal(fbs(31,p),p);
    const target=maps.createSurface(p,w,h,mode);
    if(typeof target==='number')throw Error('createSurface '+target);
    return target;
  }
  function put(p:number,values:number[]){values.forEach((v,i)=>cpu.u32(p+4*i,v));return p;}
  function blit(slot:number,target:PixelTarget,to:number[],from:number[]=[],clip?:Rect,invert=false){
    cpu.reg(1,put(point,to));
    cpu.reg(2,slot===56?box:src);
    cpu.reg(3,put(box,from));
    cpu.reg(13,put(stack,[mask,Number(invert)]));
    assert.equal(transferBitmap(cpu,slot,target,clip,p=>maps.bitmapSource(p)),0);
  }
  return {cpu,maps,fonts,load,fbs,surface,put,blit};
}

test('FBS tracks original MBM pixels only when enabled and frees shared handles independently',async()=>{
  const {maps,load,fbs,surface,blit}=await setup(false);
  assert.equal(load().imageLayer,undefined);
  maps.trackImages(new ImagePool());
  const original=load();
  const [image]=original.imageLayer!.snapshot();
  assert.deepEqual(image.source,{...maps.bitmapPixels(src),path,index:1});
  assert.equal(fbs(31,mask),mask);
  assert.equal(fbs(30,mask,fbs(130,src)),0);
  assert.equal(maps.bitmapSource(mask)!.imageLayer,original.imageLayer);
  const d=surface(dst,8,4);
  d.origin={x:1,y:1};
  blit(58,d,[2,0],[1,0,4,2],{left:4,top:1,right:7,bottom:3});
  const [sprite]=d.imageLayer!.snapshot();
  assert.deepEqual(sprite,{source:image.source,src:[2,0,2,2],rect:[4,1,2,2],region:[1,0,3,2]});
  assert.equal(d.read(4,1)>>>0,blue);
  assert.equal(fbs(34,src),0);
  assert.equal(original.imageLayer!.snapshot().length,1);
  assert.equal(fbs(34,mask),0);
  assert.deepEqual(original.imageLayer!.snapshot(),[]);
  assert.deepEqual(d.imageLayer!.snapshot(),[sprite]);
  d.write(4,1,blue);
  assert.deepEqual(d.imageLayer!.snapshot()[0].mask,Uint8Array.of(0,255,255,255));
  maps.trackImages(undefined);
  assert.deepEqual(d.imageLayer!.snapshot(),[]);
  assert.equal(d.read(4,1)>>>0,blue);
});

test('DrawBitmap clips fractional source edges, then overlapping CopyRect propagates the original region',async()=>{
  const {load,surface,blit}=await setup();
  load();
  const d=surface(dst,6,1);
  blit(40,d,[-1,0,5,2],[1,0,4,1]);
  const [a]=d.imageLayer!.snapshot();
  assert.deepEqual(a.rect,[0,0,5,1]);
  assert.deepEqual(a.src,[1.5,0,2.5,0.5]);
  assert.deepEqual(a.region,[1,0,3,1]);
  blit(56,d,[1,0],[0,0,5,1]);
  const [before,after]=d.imageLayer!.snapshot();
  assert.deepEqual(before.mask,Uint8Array.of(255,0,0,0,0));
  assert.deepEqual(after,{...a,rect:[1,0,5,1]});
  assert.deepEqual(Array.from({length:6},(_,x)=>d.read(x,0)>>>0),[green,green,blue,blue,white,white]);
  blit(39,d,[0,0,4,2]);
  assert.deepEqual(d.imageLayer!.snapshot().map(v=>v.region),[[1,0,3,1],[0,0,4,2]]);
});

test('opaque mask samples permit replacement, transparent preserve older draws and partial alpha stays native',async()=>{
  const {load,surface,blit}=await setup();
  load();
  const d=surface(dst,4,1);
  blit(58,d,[0,0],[0,1,4,2]);
  const m=surface(mask,2,1,1);
  m.write(0,0,0xff000000);
  blit(59,d,[0,0],[0,0,4,1],undefined,true);
  assert.deepEqual(d.imageLayer!.snapshot().map(r=>r.mask),
    [Uint8Array.of(0,255,0,255),Uint8Array.of(255,0,255,0)]);
  const gray=surface(mask,4,1,4);
  gray.write(0,0,0xff808080);
  gray.write(1,0,0xff000000);
  blit(59,d,[0,0],[0,1,4,2],undefined,true);
  assert.deepEqual(d.imageLayer!.snapshot().map(r=>r.mask),
    [Uint8Array.of(0,255,0,0),Uint8Array.of(0,0,255,255)]);
  assert.equal(d.read(0,0)>>>0,over(green,128,red)>>>0);
  assert.equal(d.read(1,0)>>>0,red);
});

test('an aliased mask keeps previous artwork where the original destination was transparent',async()=>{
  const {load,surface,blit}=await setup();
  load();
  // Alias the mask and destination. The blue channel of the first two
  // destination pixels is zero, so only the second pair is painted.
  const d=surface(mask,4,1);
  blit(58,d,[0,0],[0,0,4,1]);
  blit(59,d,[0,0],[0,1,4,2]);
  assert.deepEqual(d.imageLayer!.snapshot().map(r=>r.mask),
    [Uint8Array.of(255,255,0,0),Uint8Array.of(0,0,255,255)]);
  assert.deepEqual(Array.from({length:4},(_,x)=>d.read(x,0)>>>0),[red,green,white,blue]);
});

test('a full presentation pool leaves native loads and blits available',async()=>{
  const {load,maps,surface,blit}=await setup();
  const pool=new ImagePool();
  assert(pool.reserve(24*1024*1024));
  maps.trackImages(pool);
  const s=load(),d=surface(dst,4,2);
  blit(57,d,[0,0]);
  assert.deepEqual(s.imageLayer!.snapshot(),[]);
  assert.deepEqual(d.imageLayer!.snapshot(),[]);
  assert.deepEqual(maps.bitmapPixels(dst),maps.bitmapPixels(src));
  pool.release(24*1024*1024);
  assert.equal(load().imageLayer!.snapshot().length,1);
});

test('ARM DataAddress and TBitmapUtil same-colour writes invalidate tracked image and text pixels together',async()=>{
  const {load,surface,blit,cpu,fbs,put,maps}=await setup();
  const s=load();
  const original=maps.bitmapPixels(src)!;
  const addr=fbs(108,src);
  assert.ok(addr);
  const source=maps.bitmapSource(src)!;
  source.textLayer!.record(source,{kind:'text',x:0,y:1,text:'X',font:'10px sans-serif',color:'#111',rect:[0,0,4,1]});
  cpu.u16(addr+2,cpu.u16(addr+2));
  assert.deepEqual(source.imageLayer!.snapshot()[0].mask,Uint8Array.of(255,0,255,255,255,255,255,255));
  assert.deepEqual(source.textLayer!.snapshot()[0].mask,Uint8Array.of(1,0,1,1));
  cpu.u16(addr+6,cpu.u16(addr+6));
  fbs(56,util,src);
  fbs(47,util,put(point,[0,0]));
  fbs(55,util,0xf800);
  assert.deepEqual(source.textLayer!.snapshot()[0].mask,Uint8Array.of(0,0,1,0));
  const d=surface(dst,4,2);
  blit(57,d,[0,0]);
  assert.deepEqual(d.imageLayer!.snapshot()[0].mask,Uint8Array.of(0,0,255,0,255,255,255,255));
  assert.deepEqual(maps.bitmapPixels(src),original);
  assert.deepEqual(maps.bitmapPixels(dst),original);
  cpu.u16(addr,0x07e0);
  assert.equal(source.read(0,0)>>>0,green);
  assert.deepEqual(d.imageLayer!.snapshot()[0].source.rgba,original.rgba);
  surface(mask,240,320,7);
  assert.ok(fbs(108,mask));
  assert.equal(maps.bitmapSource(src)!.imageLayer,undefined);
  assert.deepEqual(s.imageLayer!.snapshot(),[]);
  assert.equal(d.imageLayer!.snapshot().length,1);
});

test('LCD renders matching images after the base and before text, never altering native frame data',async t=>{
  const {cpu,maps,fonts,put,load,surface,blit,fbs}=await setup(false);
  const display=new Display(cpu,maps,fonts);
  const calls:string[]=[];
  class Canvas {
    canvas=this;
    constructor(readonly width:number,readonly height:number){}
    getContext(){return this;}
    putImageData(){} setTransform(){} save(){} restore(){} beginPath(){} rect(){} clip(){}
    drawImage(){calls.push('base');}
    fillText(){calls.push('text');}
    getImageData(){return {data:new Uint8ClampedArray(this.width*this.height*4)};}
  }
  for(const [key,value] of Object.entries({OffscreenCanvas:Canvas,ImageData:class {}})){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,key,previous);else Reflect.deleteProperty(globalThis,key);});
  }
  let active=false,draws:readonly ImageDraw[]=[];
  display.setImagePresenter({
    active(current){draws=current;return active;},
    render(ctx,current){assert.equal(ctx.canvas.width,480);assert.equal(current,draws);calls.push('image');},
  });
  load();
  const d=surface(dst,6,2);
  blit(58,d,[1,0],[1,0,4,2]);
  fbs(34,src);
  cpu.reg(1,put(point,[-2,1]));cpu.reg(2,dst);
  assert.equal(display.draw(57),0);
  const frame=display.snapshot(1)!;
  assert.deepEqual(display.snapshot(2),frame);
  assert.deepEqual(draws[0].region,[1,0,3,2]);
  assert.deepEqual(draws[0].rect,[0,1,2,2]);
  assert.deepEqual(draws[0].src,[2,0,2,2]);
  assert.deepEqual(calls,[]);
  active=true;
  assert.equal(display.snapshot(2,true),undefined);
  assert.equal(display.snapshot(2)!.width,480);
  assert.deepEqual(calls,['base','image']);
  assert.deepEqual(display.snapshot(1),frame);
  d.textLayer!.record(d,{kind:'text',x:4,y:1,text:'A',font:'10px sans-serif',color:'#111',rect:[4,0,1,1]});
  display.draw(57);
  fbs(34,dst);
  cpu.reg(1,put(point,[0,1,1,2]));
  display.draw(55);
  calls.length=0;
  display.snapshot(2);
  assert.deepEqual(calls,['base','image','text']);
  assert.deepEqual(draws[0].mask,Uint8Array.of(0,255,255,255));
  display.setImagePresenter(undefined);
  calls.length=0;
  display.snapshot(2);
  assert.deepEqual(calls,['base','text']);
});
