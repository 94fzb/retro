import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE as base} from '../src/core/mrp/cpu';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {Display} from '../src/core/symbian/display';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
async function surface(){
  const c=await ArmCpu.create(await wasm,1024*1024);
  c.reg(13,base+4096);c.reg(1,base);c.reg(2,1);c.reg(3,base+16);
  c.u32(base+24,2);c.u32(base+28,1);
  const d=new Display(c,{bitmapPixels(p){
    if(![1,2].includes(p))return;
    return {width:2,height:1,rgba:p===1?Uint8Array.of(200,0,0,255,0,200,0,255):Uint8Array.of(255,255,255,255,0,0,0,255)};
  }});
  return {c,d};
}

test('screen starts undrawn and clips off-screen BitBlt, snapshots do not expose RAM',async()=>{
  const {c,d}=await surface();
  assert.equal(d.snapshot(),undefined);
  c.u32(base,-1);
  assert.equal(d.draw(57),0);
  const shot=d.snapshot()!;
  assert.deepEqual([shot.width,shot.height],[240,320]);
  assert.deepEqual([...shot.rgba.slice(0,8)],[0,200,0,255,255,255,255,255]);
  shot.rgba.fill(1);
  assert.equal(d.snapshot()!.rgba[1],200);
});

test('LCD patterns retain the source after client close and tile at the signed brush origin',async()=>{
  const {c}=await surface();
  let heap=base+256;
  const maps=new Bitmaps(c,n=>{heap+=n;return heap-n;}),d=new Display(c,maps);
  const src=base+64;
  c.reg(0,src);maps.call('fbscli.dll',31);
  c.u32(base,2);c.u32(base+4,1);c.reg(1,base);c.reg(2,7);
  assert.equal(maps.call('fbscli.dll',26),0);
  const handle=maps.call('fbscli.dll',130)!;
  c.u32(maps.call('fbscli.dll',108)!,0x001ff800);
  const draw=(slot:number,arg=0)=>{c.reg(1,arg);return d.draw(slot);};
  assert.equal(draw(21,src),0);
  maps.call('fbscli.dll',25);
  c.u32(base,-1);assert.equal(draw(20,base),0);
  assert.equal(draw(16,0),0);assert.equal(draw(19,2),0);
  c.u32(base+24,3);assert.equal(draw(34,base+16),0);
  assert.deepEqual([...d.snapshot()!.rgba.slice(0,12)],[0,0,255,255,255,0,0,255,0,0,255,255]);
  assert.equal(draw(54),0);
  assert.deepEqual([...d.snapshot()!.rgba.slice(0,12)],Array(12).fill(255));
  assert.equal(draw(22),0);
  c.reg(1,handle);assert.equal(maps.call('fbscli.dll',30),-19);
});

test('whole-window BitBlt ignores a constructed empty bitmap but rejects unknown clients',async()=>{
  const {c}=await surface();
  const maps=new Bitmaps(c,()=>base+256),d=new Display(c,maps);
  const src=base+64;
  c.reg(0,src);c.reg(2,src);
  assert.equal(d.draw(57),undefined);
  maps.call('fbscli.dll',31);
  assert.equal(maps.bitmapSource(src),undefined);
  assert.equal(d.draw(57),0);
  assert.equal(d.draw(58),undefined);
  assert.equal(d.snapshot(),undefined);
});

test('mask polarity and destination clipping respect the CBitmapContext arguments',async()=>{
  const {c,d}=await surface();
  c.u32(c.reg(13),2);
  d.draw(59);
  assert.deepEqual([...d.snapshot()!.rgba.slice(0,8)],[200,0,0,255,255,255,255,255]);
  c.u32(c.reg(13)+4,1);
  d.draw(59);
  assert.deepEqual([...d.snapshot()!.rgba.slice(0,8)],[200,0,0,255,0,200,0,255]);
  c.u32(base+8,1);c.u32(base+12,1);d.draw(6);d.draw(54);
  assert.deepEqual([...d.snapshot()!.rgba.slice(0,8)],[255,255,255,255,0,200,0,255]);
  assert.equal(d.draw(125),undefined);
});

test('screen SetOrigin moves lines and bitmap destinations until GC Reset',async()=>{
  const {c,d}=await surface();
  c.u32(base,2);c.u32(base+4,25);
  assert.equal(d.draw(4),0);
  c.u32(base,0);c.u32(base+4,0);
  c.reg(2,base+8);c.u32(base+8,2);
  assert.equal(d.draw(27),0);
  c.reg(2,1);c.u32(base+4,1);
  assert.equal(d.draw(57),0);
  d.draw(8);
  assert.equal(d.draw(57),0);
  const {width,rgba}=d.snapshot()!;
  const pixel=(x:number,y:number)=>rgba[4*(y*width+x)];
  assert.deepEqual([pixel(1,25),pixel(2,25),pixel(3,25),pixel(4,25)],[255,0,0,255]);
  assert.equal(pixel(2,26),200);
  assert.equal(pixel(0,1),200);
});

test('screen CopyRect protects overlapping pixels and uses offset plus source origin',async()=>{
  const {c,d}=await surface();
  c.u32(base,1);
  d.draw(57);
  c.reg(2,base+16);
  c.u32(base+16,1);c.u32(base+24,3);
  assert.equal(d.draw(56),0);
  const rgba=d.snapshot()!.rgba;
  assert.deepEqual([...rgba.slice(4,16)],[200,0,0,255,200,0,0,255,0,200,0,255]);
});

test('clipped RGB565 rows match individual pixel writes including live RAM, padding and popup coverage',async()=>{
  const {c}=await surface();
  const src=base+64,size=base+128;
  let next=base+256;
  const maps=new Bitmaps(c,n=>{next+=n;return next-n;});
  c.reg(0,src);
  maps.call('fbscli.dll',31);
  c.u32(size,3);c.u32(size+4,3);
  c.reg(1,size);c.reg(2,7);
  assert.equal(maps.call('fbscli.dll',26),0);
  const data=maps.call('fbscli.dll',108)!;
  for(let i=0;i<12;i++)c.u16(data+i*2,0x1111*i);
  const reference=new Display(c,{
    bitmapPixels:maps.bitmapPixels.bind(maps),
    bitmapSource:address=>({...maps.bitmapSource(address)!,rgb565:undefined})
  });
  const rows=new Display(c,{
    bitmapPixels:maps.bitmapPixels.bind(maps),
    bitmapSource:address=>({...maps.bitmapSource(address)!,read:()=>assert.fail('expected row copy')})
  });
  c.reg(1,base);c.reg(2,src);
  for(const foreground of [true,false]){
    c.u32(base,foreground?-1:1);c.u32(base+4,-1);
    for(const d of [reference,rows]){
      d.setForeground(foreground);
      assert.equal(d.draw(57),0);
    }
    const frame=rows.snapshot(1,true)!;
    assert.deepEqual(frame,reference.snapshot(1,true));
    assert.equal(rows.snapshot(1,true),undefined);
    assert.deepEqual(rows.foregroundMask,reference.foregroundMask);
    assert.deepEqual([...rows.foregroundMask!.slice(0,4)],foreground?[1,1,0,0]:[1,0,0,0]);
    if(!foreground)assert.deepEqual([...frame.rgba.slice(4,8)],[255,0,0,255]);
    c.exports.memory.grow(1);
    c.u16(data+8,0xf800);
  }
});

test('SetFaded accepts an unfaded LCD and rejects unsupported fade effects',async()=>{
  const {c,d}=await surface();
  c.reg(1,0);
  assert.equal(d.draw(60),0);
  c.reg(1,1);
  assert.equal(d.draw(60),undefined);
});

test('screen reads live FBS storage and respects EGray256 even when invert is set',async()=>{
  const {c}=await surface();
  const src=base+64, mask=base+96, size=base+128;
  let next=base+256;
  const maps=new Bitmaps(c,n=>{next+=n;return next-n;});
  const d=new Display(c,maps);
  function fbs(n:number,a:number,b=0,mode=0) {
    c.reg(0,a);c.reg(1,b);c.reg(2,mode);
    return maps.call('fbscli.dll',n)!;
  }
  c.u32(size,2);c.u32(size+4,1);
  fbs(31,src);fbs(31,mask);
  assert.equal(fbs(26,src,size,7),0);
  assert.equal(fbs(26,mask,size,4),0);
  const pixels=fbs(108,src);
  c.u32(pixels,0x07e0f800);
  c.u32(fbs(108,mask),0xff80);
  c.reg(1,base);c.reg(2,src);c.reg(3,base+16);
  c.u32(c.reg(13),mask);c.u32(c.reg(13)+4,1);
  assert.equal(d.draw(59),0);
  assert.deepEqual([...d.snapshot()!.rgba.slice(0,8)],[255,127,127,255,0,255,0,255]);
  c.u16(pixels+2,0x001f);
  c.u32(base+8,4);c.u32(base+12,1);
  assert.equal(d.draw(41),0);
  assert.deepEqual([...d.snapshot()!.rgba.slice(8,16)],[0,0,255,255,0,0,255,255]);
});
