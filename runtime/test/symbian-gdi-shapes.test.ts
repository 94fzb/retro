import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Display} from '../src/core/symbian/display';
import {ScreenFonts} from '../src/core/symbian/fonts';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const bitmap=RAM_BASE+128,brush=bitmap+32,size=brush+32,out=size+8;
const rect=out+8,from=rect+16,to=from+8,points=to+8,text=points+128,stack=text+128;
const white=0xffffffff,red=0xffff0000,blue=0xff0000ff;

async function fixture(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  cpu.reg(13,stack);
  let next=RAM_BASE+4096;
  function allocate(n:number){const addr=next;next+=Math.ceil(n/8)*8;return addr;}
  function set(addr:number,...words:number[]){
    words.forEach((v,i)=>cpu.u32(addr+i*4,v));
    return addr;
  }
  const des=new Descriptors(cpu);
  const fonts=new ScreenFonts(cpu,des,allocate,()=>{},()=>0);
  const maps=new Bitmaps(cpu,allocate,undefined,fonts);
  const screen=new Display(cpu,maps,fonts);
  function call(lib:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return lib==='screen' ? screen.draw(n) : maps.call(lib,n);
  }
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,...args);
  fbs(31,bitmap);
  assert.equal(fbs(26,bitmap,set(size,16,16),12),0);
  const data=fbs(108,bitmap)!;
  const device=call('bitgdi.dll',44,bitmap)!;
  assert.equal(call('bitgdi.dll',14,device,out),0);
  const gc=cpu.u32(out);
  const bit=(ordinal:number,...args:number[])=>call('bitgdi.dll',ordinal,gc,...args);
  const draw=(slot:number,...args:number[])=>call('OffscreenGc',slot,gc,...args);
  const show=(slot:number,...args:number[])=>call('screen',slot,0,...args);
  function compare(){
    const frame=screen.snapshot()!;
    assert.ok(frame);
    const pixels=maps.bitmapPixels(bitmap)!;
    for(let y=0;y<16;y++)assert.deepEqual(frame.rgba.subarray(4*frame.width*y,4*(frame.width*y+16)),
      pixels.rgba.subarray(64*y,64*(y+1)),'row '+y);
  }
  const pixel=(x:number,y:number)=>cpu.u32(data+4*(16*y+x));
  return {cpu,des,fonts,screen,fbs,draw,bit,show,compare,set,pixel,data};
}

test('screen and offscreen logical drawing combine colours, respect the origin and reset to pen mode',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(4,set(from,1,1));
    for(const [mode,color,height] of [[8,red,8],[4,blue,6],[2,red,4],[1,blue,2]]){
      assert.equal(gc(5,mode),0);
      gc(18,set(out,color));
      assert.equal(gc(55,set(rect,0,0,5,height)),0);
    }
    gc(8);
    gc(18,set(out,red));
    gc(55,set(rect,0,0,1,1));
  }
  compare();
  assert.equal(pixel(0,0),red);
  assert.equal(pixel(1,1),0xffffff00);
  assert.equal(pixel(1,4),blue);
  assert.equal(pixel(1,6),0xffff00ff);
  assert.equal(pixel(1,8),red);
  assert.equal(pixel(1,9),white);
});

test('screen and bitmap lines clip extreme signed endpoints and exclude the last pixel',async()=>{
  const {draw,show,compare,pixel,set,screen}=await fixture();
  for(const gc of [draw,show]){
    assert.equal(gc(27,set(from,3,3),set(to,3,3)),0);
    assert.equal(gc(16,0),0);
    assert.equal(gc(27,set(from,0,2),set(to,8,2)),0);
    assert.equal(screen.snapshot(),undefined);
    assert.equal(gc(16,1),0);
    assert.equal(gc(15,set(out,0x80ff0000)),0);
    assert.equal(gc(6,set(rect,2,1,10,9)),0);
    assert.equal(gc(27,set(from,-0x80000000,4),set(to,0x7fffffff,4)),0);
    assert.equal(gc(27,set(from,5,11),set(to,5,1)),0);
  }
  compare();
  assert.equal(pixel(3,2),white);
  assert.equal(pixel(1,4),white);
  assert.equal(pixel(2,4),0xffff7f7f);
  assert.equal(pixel(9,4),0xffff7f7f);
  assert.equal(pixel(10,4),white);
  assert.equal(pixel(5,4),0xffff3f3f);
  assert.equal(pixel(5,8),0xffff7f7f);
  assert.equal(pixel(5,9),white);
  assert.equal(pixel(5,1),white);
});

test('line cursors stay logical after clipping and follow moves on the bitmap and screen',async()=>{
  const {draw,show,bit,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(15,set(out,red));
    assert.equal(gc(23,set(from,1,1)),0);
    assert.equal(gc===draw?bit(141,set(to,2,2)):gc(24,set(to,2,2)),0);
    gc(4,set(from,2,1));
    assert.equal(gc(28,set(to,6,3)),0);
    assert.equal(gc===draw?bit(80,set(to,0,2)):gc(29,set(to,0,2)),0);
    gc(6,set(rect,0,0,1,1));
    gc(27,set(from,0,9),set(to,5,9)); // entirely clipped but advances the cursor
    gc(7);
    gc(4,set(from,0,0));
    assert.equal(gc(29,set(to,3,0)),0);
  }
  compare();
  assert.equal(pixel(4,4),white);
  assert.equal(pixel(5,4),red);
  assert.equal(pixel(8,5),red);
  assert.equal(pixel(8,6),white);
  assert.equal(pixel(5,9),red);
  assert.equal(pixel(8,9),white);
});

test('OffscreenGc #16, BitGDI #91 and window GCs use the native low-bit-first pen masks',async()=>{
  const {bit,draw,show,compare,pixel,set}=await fixture();
  const patterns=['0','1','1000','111000','1000111000','10001000111000','1'];
  for(const gc of [draw,show]){
    gc(15,set(out,red));
    for(const [style] of patterns.entries()){
      assert.equal(gc===draw&&style%2?bit(91,style):gc(16,style),0);
      assert.equal(gc(27,set(from,0,style),set(to,16,style)),0);
    }
  }
  compare();
  for(const [y,pattern] of patterns.entries())for(let x=0;x<16;x++)
    assert.equal(pixel(x,y),pattern[x%pattern.length]==='1'?red:white,'style '+y+' x='+x);
});

test('dashes retain phase through clipping, line calls and corners, excluding the last polyline point',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(15,set(out,red));
    gc(16,2);
    gc(6,set(rect,3,0,14,16));
    gc(27,set(from,-0x7fffffff,1),set(to,14,1));
    gc(7);
    gc(25,set(from,2,3)); // Plot is solid and consumes no steps.
    gc(27,set(from,0,2),set(to,10,2));
    gc(16,2);
    gc(31,set(points,1,5,4,5,4,10),3);
    gc(37,set(points,1,11,4,11,4,14,1,14),4,0);
  }
  compare();
  const ink=[];
  for(let y=0;y<16;y++)for(let x=0;x<16;x++)if(pixel(x,y)===red)ink.push([x,y]);
  assert.deepEqual(ink,[[5,1],[9,1],[13,1],[3,2],[7,2],[2,3],[1,5],[4,6],[1,11],[4,12],[2,14]]);
});

test('wide dashes scale with the larger dimension, SetPenSize restarts, Reset restores solid',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(15,set(out,0x80ff0000));
    gc(16,2);
    gc(27,set(from,0,0),set(to,3,0));
    gc(17,set(size,2,1));
    gc(27,set(from,0,2),set(to,16,2));
    gc(8);
    gc(27,set(from,0,4),set(to,16,4));
  }
  compare();
  for(let x=0;x<16;x++){
    assert.equal(pixel(x,2),x%8<3?0xffff7f7f:white);
    assert.equal(pixel(x,4),0xff000000);
    assert.equal(pixel(x,5),white);
  }
});

test('dotted rectangles count each corner once, leaving gaps untouched even with a brush',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(15,set(out,red));gc(18,set(out,blue));gc(19,1);
    gc(16,2);
    gc(27,set(from,0,0),set(to,2,0));
    gc(6,set(rect,3,1,12,8));
    gc(34,set(rect,1,1,7,5));
    gc(7);
    gc(34,set(rect,9,1,10,7));
    gc(27,set(from,0,8),set(to,8,8));
  }
  compare();
  assert.equal(pixel(1,1),white);
  assert.equal(pixel(3,1),white);
  assert.equal(pixel(5,1),red);
  assert.equal(pixel(6,3),white);
  assert.equal(pixel(6,4),red);
  assert.equal(pixel(3,2),blue);
  assert.equal(pixel(9,1),red);
  assert.equal(pixel(9,2),white);
  assert.equal(pixel(9,6),white);
  assert.equal(pixel(2,8),red);
});

test('patterned curves mirror the quadrants and preserve the line phase',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const shape of [33,35]){
    for(const gc of [draw,show]){
      gc(8);gc(54);
      gc(15,set(out,red));gc(16,2);
      gc(27,set(from,0,0),set(to,1,0));
      gc(shape,set(rect,1,1,14,14),set(size,4,4));
      gc(27,set(from,0,15),set(to,8,15));
    }
    compare();
    const x=shape===33?7:5;
    for(const y of [1,13]){
      assert.equal(pixel(x,y),red);
      assert.equal(pixel(x+1,y),white);
    }
    assert.equal(pixel(3,15),red);
    assert.equal(pixel(4,15),white);
  }
});

test('SetPenSize uses signed TSize independently of the origin and changes neither color nor style',async()=>{
  const {bit,draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(4,set(from,2,1));
    gc(15,set(out,red));
    set(size,-5,5);
    assert.equal(gc===draw?bit(82,size):gc(17,size),0);
    assert.equal(gc(25,set(from,5,5)),0);
    assert.equal(gc(17,set(size,4,-2)),0);
    assert.equal(gc(25,set(from,5,10)),0);
    gc(16,0);
    gc(17,set(size,3,3));
    gc(25,set(from,11,12));
  }
  compare();
  assert.equal(pixel(5,4),white); // elliptical nib
  assert.equal(pixel(7,4),red);
  assert.equal(pixel(5,6),red);
  assert.equal(pixel(9,6),red);
  assert.equal(pixel(10,6),white);
  assert.equal(pixel(5,11),white);
  assert.equal(pixel(6,11),red);
  assert.equal(pixel(9,12),red); // even size extends right and down
  assert.equal(pixel(9,13),white);
  assert.equal(pixel(13,13),white);
});

test('a zero pen dimension suppresses the outline but keeps the brush, Reset restores a unit pen',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(18,set(out,blue));gc(19,1);
    gc(17,set(size,0,4));gc(16,1);
    assert.equal(gc(34,set(rect,2,2,8,8)),0);
    gc(17,set(size,5,0));
    assert.equal(gc(27,set(from,0,9),set(to,12,9)),0);
    gc(8);
    assert.equal(gc(25,set(from,11,12)),0);
  }
  compare();
  assert.equal(pixel(2,2),blue);
  assert.equal(pixel(3,9),white);
  assert.equal(pixel(11,12),0xff000000);
  assert.equal(pixel(10,12),white);
});

test('wide translucent strokes blend once per path, including joins, closure and the final point',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(15,set(out,0x80ff0000));gc(17,set(size,3,3));
    assert.equal(gc(31,set(points,2,2,12,2,12,6),3),0);
    assert.equal(gc(37,set(points,2,9,7,9,2,14),3,0),0);
  }
  compare();
  for(const [x,y] of [[1,2],[6,3],[11,2],[12,2],[13,3],[12,7],[2,9],[3,10],[7,9],[2,14]])
    assert.equal(pixel(x,y),0xffff7f7f);
  assert.equal(pixel(6,4),white);
  assert.equal(pixel(12,8),white);
});

test('wide lines clip the whole nib even when the centerline is invisible or the extent is extreme',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const gc of [draw,show]){
    gc(15,set(out,red));
    gc(6,set(rect,3,0,11,12));
    gc(17,set(size,3,3));
    assert.equal(gc(27,set(from,-0x80000000,-1),set(to,0x7fffffff,-1)),0);
    gc(17,set(size,-0x80000000,1));
    assert.equal(gc(25,set(from,4,11)),0);
  }
  compare();
  assert.equal(pixel(2,0),white);
  assert.equal(pixel(3,0),red);
  assert.equal(pixel(8,1),white);
  assert.equal(pixel(10,11),red);
  assert.equal(pixel(11,11),white);
});

test('pen widths expand the original rectangle, rounded rectangle and ellipse before clipping',async()=>{
  const {draw,show,compare,pixel,set}=await fixture();
  for(const shape of [34,35,33]){
    for(const gc of [draw,show]){
      gc(8);gc(54);
      gc(17,set(size,3,4));
      gc(15,set(out,red));gc(18,set(out,blue));gc(19,1);
      gc(6,set(from,6,1,16,16));
      assert.equal(gc(shape,set(rect,3,3,13,13),set(to,4,4)),0);
    }
    compare();
    assert.equal(pixel(5,8),white);
    assert.equal(pixel(6,8),blue);
    assert.equal(pixel(8,2),red);
    assert.equal(pixel(8,5),red);
    assert.equal(pixel(8,6),blue);
    assert.equal(pixel(8,11),red);
    assert.equal(pixel(8,14),red);
    assert.equal(pixel(8,15),white);
    assert.equal(pixel(13,2),shape===34?red:white);
  }
});

test('DrawRoundRect clips the original border, falls back for tiny radii and caps at an ellipse',async()=>{
  const {cpu,draw,bit,set,pixel,data,show,compare}=await fixture();
  draw(15,set(out,red));
  draw(18,set(out,blue));
  draw(19,1);
  set(rect,1,1,15,13);
  assert.equal(bit(98,rect,set(size,1,6)),0);
  assert.equal(pixel(1,1),red);
  assert.equal(pixel(2,2),blue);
  cpu.fill(data,255,1024);
  assert.equal(draw(35,rect,set(size,4,4)),0);
  assert.equal(pixel(1,1),white);
  assert.equal(pixel(14,12),white);
  assert.equal(pixel(7,1),red);
  assert.equal(pixel(7,2),blue);
  assert.equal(pixel(7,12),red);
  assert.equal(pixel(7,13),white);
  cpu.fill(data,255,1024);
  draw(6,set(from,6,3,15,12));
  assert.equal(draw(35,rect,set(size,4000,4000)),0);
  assert.equal(pixel(5,7),white);
  assert.equal(pixel(6,7),blue);
  assert.equal(pixel(14,7),red);
  const ellipse=cpu.read(data,1024).slice();
  cpu.fill(data,255,1024);
  assert.equal(draw(33,rect),0);
  assert.deepEqual(cpu.read(data,1024),ellipse);
  assert.equal(show(57,set(from,0,0),bitmap),0);
  compare();
});

test('pattern style can precede the bitmap, preserving pattern origin and reset behavior',async()=>{
  const {cpu,fbs,bit,draw,set,pixel}=await fixture();
  assert.equal(draw(19,2),0);
  assert.equal(bit(200),0);
  draw(16,0);
  set(rect,0,0,16,16);
  assert.equal(draw(34,rect),undefined);
  assert.equal(pixel(3,3),white);
  fbs(31,brush);
  assert.equal(fbs(26,brush,set(size,2,1),12),0);
  set(fbs(108,brush)!,red,blue);
  assert.equal(draw(21,brush),0);
  assert.equal(draw(20,set(from,1,0)),0);
  assert.equal(fbs(25,brush),0);
  assert.equal(bit(98,rect,set(size,4,4)),0);
  assert.equal(pixel(0,0),white);
  assert.equal(pixel(7,7),red);
  assert.equal(pixel(8,7),blue);
  assert.equal(draw(22),0);
  assert.equal(bit(200),0);
  assert.equal(draw(34,rect),0);
  assert.equal(pixel(0,0),white);
});

test('DrawPolyLine includes only the requested final endpoint and never closes the path',async()=>{
  const {draw,bit,set,pixel,cpu,data}=await fixture();
  set(points,1,1,9,1,9,9);
  draw(15,set(out,red));
  assert.equal(draw(31,points,3),0);
  assert.equal(pixel(1,1),red);
  assert.equal(pixel(9,1),red);
  assert.equal(pixel(9,9),red);
  assert.equal(pixel(5,5),white);
  cpu.fill(data,255,1024);
  assert.equal(bit(128,points,3),0);
  assert.equal(pixel(9,8),red);
  assert.equal(pixel(9,9),white);
  assert.equal(draw(31,points,0),0);
  assert.throws(()=>draw(31,points,4097),/折线点数超过预算/);
});

test('screen and bitmap triangles fill inside the clip and close a translucent outline once per vertex',async()=>{
  const {draw,show,compare,bit,set,pixel,cpu,data}=await fixture();
  set(points,1,1,13,1,1,13);
  for(const gc of [draw,show]){
    gc(15,set(out,0x80ff0000));
    assert.equal(gc(37,points,3,0),0);
  }
  compare();
  for(const [x,y] of [[1,1],[13,1],[1,13],[1,7],[7,1],[7,7]])assert.equal(pixel(x,y),0xffff7f7f);
  assert.equal(pixel(3,3),white);
  for(const gc of [draw,show]){
    gc(54);
    gc(16,0);
    gc(19,1);
    gc(18,set(out,blue));
    gc(6,set(rect,3,2,12,14));
  }
  assert.equal(bit(86,points,3,1),0);
  assert.equal(show(37,points,3,1),0);
  compare();
  assert.equal(pixel(2,4),white);
  assert.equal(pixel(3,4),blue);
  assert.equal(pixel(4,1),white);
  assert.equal(pixel(4,2),blue);
  assert.equal(pixel(9,9),white);
  const forward=cpu.read(data,1024).slice();
  cpu.fill(data,255,1024);
  assert.equal(bit(86,set(points,1,13,13,1,1,1),3,1),0);
  assert.deepEqual(cpu.read(data,1024),forward);
});

test('alternate and winding fills distinguish repeated paths and reject invalid point arrays',async()=>{
  const {draw,show,compare,screen,set,pixel}=await fixture();
  const loop=[1,1,12,1,12,12,1,12];
  set(points,...loop,...loop);
  for(const gc of [draw,show]){
    gc(16,0);gc(19,1);gc(18,set(out,blue));
    for(const n of [0,1])assert.equal(gc(37,points,n,0),0);
    for(const n of [-1,1025])assert.equal(gc(37,points,n,0),-6);
    assert.equal(gc(37,0,3,0),-6);
    assert.equal(gc(37,points,3,2),-6);
    assert.equal(gc(37,points,8,0),0);
  }
  assert.equal(screen.snapshot(),undefined);
  assert.equal(pixel(6,6),white);
  for(const gc of [draw,show])assert.equal(gc(37,points,8,1),0);
  compare();
  assert.equal(pixel(6,6),blue);
  assert.equal(pixel(12,12),white);
});

test('boxed text on screen and bitmap uses the same baseline, clip, margin and alpha',async t=>{
  // Deterministic glyph mask permits checking text compositing without a
  // browser or machine-dependent font rasterization.
  const prior=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  class Canvas {
    canvas=this;
    constructor(readonly width:number,readonly height:number){}
    getContext(){return this;}
    measureText(){return {width:4,actualBoundingBoxAscent:2,actualBoundingBoxDescent:1};}
    clearRect(){}
    fillText(value:string,x:number,y:number){assert.deepEqual([value,x,y],['测',-1,2]);}
    getImageData(x:number,y:number,w:number,h:number){
      assert.deepEqual([x,y,w,h],[0,0,3,3]);
      return {data:new Uint8ClampedArray(w*h*4).fill(255)};
    }
  }
  Object.defineProperty(globalThis,'OffscreenCanvas',{configurable:true,value:Canvas});
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,'OffscreenCanvas',prior);
    else Reflect.deleteProperty(globalThis,'OffscreenCanvas');
  });
  const {fonts,draw,show,compare,pixel,set,des}=await fixture();
  const font=fonts.systemFont(12);
  des.initBuf16(text,16);
  des.write16(text,'测');
  set(stack,2,2); // right-aligned, two-pixel margin
  for(const gc of [draw,show]){
    assert.equal(gc(9,font),0);
    gc(15,set(out,0x80ff0000));
    gc(18,set(out,blue));
    gc(19,1);
    gc(6,set(from,8,4,11,9));
    assert.equal(gc(44,text,set(rect,1,2,13,10),5),0);
    assert.equal(gc(8),0);
    assert.equal(gc(43,text,from),undefined);
  }
  compare();
  assert.equal(pixel(7,6),white);
  assert.equal(pixel(8,4),blue);
  assert.equal(pixel(8,5),0xff80007f);
  assert.equal(pixel(10,7),0xff80007f);
  assert.equal(pixel(10,8),blue);
  assert.equal(pixel(11,7),white);
});
