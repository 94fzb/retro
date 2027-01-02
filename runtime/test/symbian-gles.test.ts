import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {Display} from '../src/core/symbian/display';
import {SymbianGles} from '../src/core/symbian/gles';
import {hasHandler} from '../src/core/symbian/services';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const out=RAM_BASE+512,window=out+32,attr=out+64,vertices=out+128,indices=out+192,data=out+256,bmp=out+512;
const one=65536;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,2*1024*1024);
  const heap=new Heap(cpu,RAM_BASE+65536,RAM_BASE+cpu.size);
  const bitmaps=new Bitmaps(cpu,n=>heap.alloc(n));
  const display=new Display(cpu,bitmaps);
  const egl=new SymbianGles(cpu,display,p=>p===window?{origin:{x:3,y:4},size:{x:8,y:8}}:undefined,
    n=>heap.alloc(n),p=>heap.free(p),bitmaps);
  cpu.reg(13,RAM_BASE+256);
  const on=(thread:number)=>(n:number,...args:number[])=>{
    assert.ok(hasHandler('libgles_cm.dll',n));
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    for(let i=4;i<9;i++)cpu.u32(cpu.reg(13)+4*(i-4),args[i]??0);
    return egl.call(n,thread);
  };
  const call=on(1);
  const d=call(14,0)!;
  assert.ok(d);
  assert.equal(call(17,d,out,out+4),1);
  assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[1,0]);
  assert.equal(call(10,d,out,1,out+4),1);
  const config=cpu.u32(out);
  function words(p:number,...values:number[]){values.forEach((v,i)=>cpu.u32(p+i*4,v));return p;}
  function bind(){
    const ctx=call(3,d,config,0,0)!,surface=call(6,d,config,window,0)!;
    assert.ok(ctx&&surface);
    assert.equal(call(18,d,surface,surface,ctx),1);
    function swap(){
      assert.equal(call(22,d,surface),1);
      const {rgba,width}=display.snapshot()!;
      const pix=new DataView(rgba.buffer,rgba.byteOffset,rgba.byteLength);
      return (x:number,y:number)=>pix.getUint32(4*((y+4)*width+x+3))>>>8;
    }
    return {ctx,surface,swap};
  }
  function quad(){
    words(vertices,-one,-one,0,one,-one,0,one,one,0,-one,one,0);
    cpu.write(indices,[0,1,2,0,2,3]);
    call(131,3,0x140c,0,vertices);
    call(57,0x8074);
    return ()=>assert.equal(call(55,4,6,0x1401,indices),0);
  }
  return {cpu,heap,bitmaps,egl,call,on,words,d,config,bind,quad};
}

test('EGL config selection uses the stacked count pointer and only advertises supported surfaces',async()=>{
  const {cpu,call,words,d,config}=await setup();
  words(attr,0x3020,16,0x3025,16,0x3033,2,0x3038);
  assert.equal(call(1,d,attr,out,1,out+4),1);
  assert.equal(cpu.u32(out+4),0);
  cpu.u32(attr+20,4);
  assert.equal(call(1,d,attr,out,1,out+4),1);
  assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[config,1]);
  assert.deepEqual([0x3024,0x3023,0x3022,0x3025].map(key=>{
    assert.equal(call(9,d,config,key,out),1);
    return cpu.u32(out);
  }),[5,6,5,16]);
  assert.equal(call(6,d,config,0,0),0);
  assert.equal(call(15),0x300b);
  assert.equal(call(15),0x3000);
});

test('EGL current objects, errors and deferred release follow the guest thread',async()=>{
  const {heap,call,on,egl,bind,d,config}=await setup();
  const {ctx,surface}=bind(),other=on(2);
  assert.equal(other(11),0);
  assert.equal(other(18,d,surface,surface,ctx),0);
  assert.equal(call(15),0x3000);
  assert.equal(other(15),0x3002);
  assert.equal(call(13,0x3059),surface);
  assert.equal(call(8,d,surface),1);
  assert.equal(heap.allocations.size,1);
  assert.equal(call(18,d,0,0,0),1);
  assert.equal(heap.allocations.size,0);
  const next=other(6,d,config,window,0)!;
  assert.equal(other(18,d,next,next,ctx),1);
  assert.ok(other(70,0x1f02));
  assert.equal(other(7,d,ctx),1);
  assert.equal(other(8,d,next),1);
  assert.equal(heap.allocations.size,2);
  egl.releaseThread(2);
  assert.equal(other(11),0);
  assert.equal(heap.allocations.size,0);
});

test('EGL swap and CFbsBitmap copy preserve RGB565 and flip the GL scissor into LCD rows',async()=>{
  const {cpu,bitmaps,call,bind,d}=await setup();
  const {surface,swap}=bind();
  call(33,one,0,0,one);call(31,0x4100);
  call(56,0xc11);call(115,1,2,3,2);
  call(33,0,one,0,one);call(31,0x4000);
  const pixel=swap();
  assert.equal(pixel(-1,0),0xffffff);
  assert.equal(pixel(0,0),0xff0000);
  assert.equal(pixel(1,4),0x00ff00);
  assert.equal(pixel(3,5),0x00ff00);
  assert.equal(pixel(4,5),0xff0000);
  assert.equal(call(2,d,surface,bmp),0);
  assert.equal(call(15),0x300a);
  cpu.reg(0,bmp);bitmaps.call('fbscli.dll',31);
  bitmaps.createSurface(bmp,8,8,7);
  assert.equal(call(2,d,surface,bmp),1);
  assert.equal(bitmaps.bitmapSource(bmp)!.read(1,4)>>>0,0xff00ff00);
});

test('GLES clips indexed fixed vertices, culls back faces and preserves nearer fragments',async()=>{
  const {cpu,call,bind,quad}=await setup();
  const {swap}=bind(),draw=quad();
  call(56,0xb71);call(56,0xb44);call(31,0x4100);
  call(90,0x1700);call(106);call(130,one,0,-one/2);
  call(39,one,0,0,one);draw();call(105);
  call(39,0,one,0,one);draw();
  call(64,0x900);call(130,0,0,-one);call(39,0,0,one,one);draw();
  const pixel=swap();
  assert.equal(pixel(3,4),0x00ff00);
  assert.equal(pixel(4,4),0xff0000);
  call(105);
  assert.equal(call(68),0x504);
  assert.equal(call(68),0);
  assert.throws(()=>call(55,4,6,0x1401,RAM_BASE+cpu.size-2),/越界/);
});

test('GLES tracks light direction and transformed vertex normals for colour material',async()=>{
  const {call,bind,words,quad}=await setup();
  const {swap}=bind(),draw=quad();
  call(56,0xb50);call(56,0x4000);call(56,0xb57);
  call(97,0x140c,0,words(data,0,0,one,0,0,one,0,0,one,0,0,one));call(57,0x8075);
  call(39,one,0,0,one);
  call(79,0x4000,0x1203,words(attr,0,0,one,0));draw();
  assert.equal(swap()(3,3),0xff0000);
  call(79,0x4000,0x1203,words(attr,0,0,-one,0));draw();
  const shade=swap()(3,3)>>>16;
  assert.ok(shade>=45&&shade<=55);
});

test('GLES copies texture bytes, blends shared triangle edges once and frees guest storage',async()=>{
  const {cpu,heap,call,bind,quad}=await setup();
  const {swap}=bind(),draw=quad();
  call(33,0,0,one,one);call(31,0x4100);
  call(67,1,out);call(29,0xde1,cpu.u32(out));
  cpu.write(data,[255,0,0,128]);
  call(125,0xde1,0,0x1908,1,1,0,0x1908,0x1401,data);
  cpu.fill(data,0,4);
  call(125,0xde1,0,0x1908,1024,1024,0,0x1908,0x1401,0);
  assert.equal(call(68),0x505);
  call(56,0xde1);call(56,0xbe2);call(30,0x302,0x303);
  draw();
  const pixel=swap(),colour=pixel(2,3);
  assert.ok((colour>>>16)>=120&&(colour>>>16)<=135);
  assert.ok((colour&255)>=120&&(colour&255)<=135);
  assert.equal(colour&0xff00,0);
  for(let i=0;i<8;i++)assert.equal(pixel(i,7-i),colour);
  assert.equal(heap.allocations.size,2);
  call(47,1,out);
  assert.equal(heap.allocations.size,1);
});

test('GLES samples two rows of padded alpha data with texture coordinates and alpha test',async()=>{
  const {cpu,call,bind,words,quad}=await setup();
  const {swap}=bind(),draw=quad();
  call(31,0x4100);
  cpu.write(data,[255,0,99,99,0,255]);
  call(125,0xde1,0,0x1906,2,2,0,0x1906,0x1401,data);
  call(127,0xde1,0x2800,0x2600);
  call(120,2,0x140c,0,words(attr,0,0,one,0,one,one,0,one));call(57,0x8078);
  call(56,0xde1);call(56,0xbc0);call(27,0x204,0x3f000000);
  draw();
  const pixel=swap();
  assert.equal(pixel(1,1),0);assert.equal(pixel(6,1),0xffffff);
  assert.equal(pixel(1,6),0xffffff);assert.equal(pixel(6,6),0);
});
