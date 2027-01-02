import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {restoreDrawingBackground} from '../src/core/handset/drawing-replay';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Bitmaps} from '../src/core/symbian/bitmaps';
import {BitmapText} from '../src/core/symbian/bitmap-text';
import {Descriptors} from '../src/core/symbian/descriptors';
import {over,transferBitmap,type PixelTarget,type Rect} from '../src/core/symbian/display';
import {ScreenFonts} from '../src/core/symbian/fonts';
import {TextLayer,TextPool,TextPresenter,type GlyphRun} from '../src/core/symbian/text-layer';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const src=RAM_BASE+0x100,dst=src+32,mask=dst+32,point=mask+32,box=point+16,stack=box+16,text=stack+32;
const blue=(value:number)=>0xff000000+value;
const rgba=(...values:number[])=>new Uint8ClampedArray(values.flatMap(v=>[0,0,v,255]));
function label(rect:GlyphRun['rect'],text='A'):Omit<GlyphRun,'background'>{
  return {kind:'text',x:rect[0],y:rect[1]+rect[3],rect,text,font:'10px sans-serif',color:'#123456',baseline:'alphabetic'};
}

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  let next=RAM_BASE+0x1000;
  const alloc=(n:number)=>{const p=next;next+=Math.ceil(n/8)*8;return p;};
  const des=new Descriptors(cpu);
  const fonts=new ScreenFonts(cpu,des,alloc,()=>{},()=>0);
  const maps=new Bitmaps(cpu,alloc,undefined,fonts);
  function fbs(n:number,p:number){cpu.reg(0,p);return maps.call('fbscli.dll',n);}
  function surface(p:number,w:number,h:number,mode=11){
    assert.equal(fbs(31,p),p);
    const target=maps.createSurface(p,w,h,mode);
    if(typeof target==='number')throw Error('createSurface '+target);
    return target;
  }
  function put(p:number,values:number[]){values.forEach((v,i)=>cpu.u32(p+4*i,v));return p;}
  function blit(slot:number,target:PixelTarget,to:number[],from:number[],clip?:Rect){
    cpu.reg(1,put(point,to));
    cpu.reg(2,slot===56?box:src);
    cpu.reg(3,put(box,from));
    cpu.reg(13,put(stack,[mask,0]));
    assert.equal(transferBitmap(cpu,slot,target,clip,p=>maps.bitmapSource(p)),0);
  }
  function raw(p:number){return new Uint8ClampedArray(maps.bitmapPixels(p)!.rgba);}
  function clean(p:number){
    const s=maps.bitmapSource(p)!;
    return restoreDrawingBackground(raw(p),s.width,s.textLayer!.snapshot());
  }
  return {cpu,des,fonts,maps,put,fbs,surface,blit,raw,clean};
}

// Paint distinguishable pixels through the bitmap's actual CFbsBitmap storage.
function stamp(target:PixelTarget,rect:GlyphRun['rect'],start:number){
  const retained=target.textLayer!.record(target,label(rect));
  assert.equal(retained,true);
  const [x,y,w,h]=rect;
  for(let i=0;i<w*h;i++)target.write(x+i%w,y+Math.floor(i/w),blue(start+i),retained);
}

test('overlapping text restores the original bitmap and later same-colour writes hide every covered run',async()=>{
  const {surface,clean,raw}=await setup();
  const s=surface(src,4,1);
  for(let x=0;x<4;x++)s.write(x,0,blue(x+1));
  stamp(s,[0,0,3,1],10);
  stamp(s,[1,0,3,1],20);
  const runs=s.textLayer!.snapshot();
  assert.deepEqual(runs.map(r=>r.background),[rgba(1,2,3),rgba(11,12,4)]);
  assert.deepEqual(raw(src),rgba(10,20,21,22));
  assert.deepEqual(clean(src),rgba(1,2,3,4));
  s.write(2,0,s.read(2,0));
  assert.deepEqual(clean(src),rgba(1,2,21,4));
  assert.deepEqual(s.textLayer!.snapshot().map(r=>r.mask),[Uint8Array.of(1,1,0),Uint8Array.of(1,0,1)]);
  for(let x=0;x<4;x++)s.write(x,0,s.read(x,0));
  assert.deepEqual(s.textLayer!.snapshot(),[]);
  assert.deepEqual(raw(src),rgba(10,20,21,22));
});

test('BitBlt crops backgrounds and masks while translating the original text baseline, then survives source release',async()=>{
  const {surface,blit,clean,fbs,maps}=await setup();
  const s=surface(src,6,3),d=surface(dst,9,5);
  for(let y=0;y<3;y++)for(let x=0;x<6;x++)s.write(x,y,blue(1+6*y+x));
  stamp(s,[1,0,4,3],100);
  s.write(3,1,blue(55));
  d.origin={x:1,y:1};
  blit(58,d,[3,1],[2,1,6,3],{left:5,top:2,right:8,bottom:4});
  const [run]=d.textLayer!.snapshot();
  assert.deepEqual(run.rect,[5,2,2,2]);
  assert.deepEqual([run.x,run.y],[3,4]);
  assert.deepEqual(run.background,rgba(10,11,16,17));
  assert.deepEqual(run.mask,Uint8Array.of(0,1,1,1));
  s.write(4,1,blue(77));
  assert.equal(fbs(34,src),0);
  assert.equal(maps.bitmapSource(src),undefined);
  assert.equal(s.textLayer!.snapshot().length,0);
  assert.deepEqual(d.textLayer!.snapshot(),[run]);
  assert.equal(d.read(6,2)>>>0,blue(107));
  assert.deepEqual(clean(dst).slice(4*(2*9+5),4*(2*9+8)),rgba(55,11,12));
});

test('CopyRect stages both pixels and text before moving an overlapping region of the same bitmap',async()=>{
  const {surface,blit,clean,raw}=await setup();
  const d=surface(dst,5,1);
  for(let x=0;x<5;x++)d.write(x,0,blue(x+1));
  stamp(d,[0,0,3,1],10);
  blit(56,d,[1,0],[0,0,3,1]);
  assert.deepEqual(raw(dst),rgba(10,10,11,12,5));
  assert.deepEqual(clean(dst),rgba(1,1,2,3,5));
  const [original,moved]=d.textLayer!.snapshot();
  assert.deepEqual(original.mask,Uint8Array.of(1,0,0));
  assert.deepEqual(moved.rect,[1,0,3,1]);
  assert.equal(moved.mask,undefined);
  assert.equal(moved.x,1);
});

test('scaling, mask transfers and direct guest mapping keep native pixels without stale high-resolution text',async()=>{
  const {surface,blit,raw,fbs,maps,cpu}=await setup();
  const s=surface(src,2,1,8),d=surface(dst,4,1),m=surface(mask,2,1,4); // 24-bit rows fall back on direct access
  stamp(s,[0,0,2,1],10);
  stamp(d,[0,0,4,1],90);
  blit(39,d,[0,0,4,1],[]);
  assert.deepEqual(raw(dst),rgba(10,10,11,11));
  assert.deepEqual(d.textLayer!.snapshot(),[]);
  m.write(0,0,0xff000000);m.write(1,0,0xffffffff);
  blit(59,d,[0,0],[0,0,2,1]);
  assert.deepEqual(raw(dst),rgba(10,11,11,11));
  assert.deepEqual(d.textLayer!.snapshot(),[]);
  const ptr=fbs(108,src)!;
  assert.ok(ptr);
  assert.equal(maps.bitmapSource(src)!.textLayer,undefined);
  cpu.write(ptr,Uint8Array.of(88));
  blit(57,d,[2,0],[]);
  assert.deepEqual(raw(dst),rgba(10,11,88,11));
  assert.deepEqual(d.textLayer!.snapshot(),[]);
});

test('DataAddress retains untouched RGB565 text and tracks same-colour writes through the shared ARM core',async()=>{
  const {surface,blit,fbs,maps,cpu}=await setup();
  const s=surface(src,4,2,7),d=surface(dst,4,2);
  stamp(s,[0,0,4,1],32);
  const ptr=fbs(108,src)!;
  assert.ok(ptr);
  assert.equal(fbs(108,src),ptr);
  const layer=maps.bitmapSource(src)!.textLayer!;
  assert.equal(layer.snapshot()[0].mask,undefined);
  cpu.u16(ptr+2,cpu.u16(ptr+2));
  cpu.fill(ptr+6,0xff,2);
  blit(57,d,[0,0],[]);
  assert.deepEqual(d.textLayer!.snapshot()[0].mask,Uint8Array.of(1,0,1,0));
  assert.equal(d.read(3,0)>>>0,0xffffffff);
  // A later full-screen bitmap takes the hardware watch range. Old
  // sources become raster-only, but existing copies remain independent.
  surface(mask,240,320,7);
  assert.ok(fbs(108,mask));
  assert.equal(maps.bitmapSource(src)!.textLayer,undefined);
  assert.deepEqual(layer.snapshot(),[]);
  assert.equal(d.textLayer!.snapshot().length,1);
  blit(57,d,[0,0],[]);
  assert.equal(d.textLayer!.snapshot().length,0);
});

// A 5×5 mask with blank margins and ink to the left of the first set bit.
const ink=[7,11,12,13,16,18];
function remember(fonts:ScreenFonts,char='A',pixels=ink){
  const data=new Uint8ClampedArray(5*5*4);
  data[3]=127;
  for(const i of pixels)data[i*4+3]=i===pixels[0]?128:255;
  fonts.mono.remember(char,'10px sans-serif',5,5,1,4,data);
}

function paintMono({cpu,fbs,maps}:Awaited<ReturnType<typeof setup>>,left:number,top:number,pixels=ink,mixed=false){
  const width=maps.bitmapSource(src)!.width;
  assert.equal(fbs(133,src),0); // LockHeap before the first DataAddress.
  const ptr=fbs(108,src)!;
  assert.ok(ptr);
  for(const i of pixels){
    const offset=(top+Math.floor(i/5))*width+left+i%5;
    cpu.u32(ptr+offset*4,mixed&&i===pixels[0]?0xff336699:0xff112233);
  }
  assert.equal(fbs(107,src),0);
  return ptr;
}

test('EColor16MU glyph locks retain native pixels, pre-lock backgrounds and a movable CFont baseline',async()=>{
  const env=await setup();
  const {cpu,fonts,maps,surface,raw,clean,blit}=env;
  const s=surface(src,10,10),d=surface(dst,12,12);
  for(let y=0;y<10;y++)for(let x=0;x<10;x++)s.write(x,y,blue(y*10+x));
  const background=raw(src);
  remember(fonts);
  const ptr=paintMono(env,2,3);
  const layer=maps.bitmapSource(src)!.textLayer!;
  const [run]=layer.snapshot();
  assert.deepEqual(run,{kind:'text',mono:true,text:'A',font:'10px sans-serif',color:'#112233',
    baseline:'alphabetic',x:1,y:7,rect:[2,3,5,5],
    background:rgba(...Array.from({length:25},(_,i)=>32+Math.floor(i/5)*10+i%5))});
  const native=background.slice();
  for(const i of ink)native.set([17,34,51,255],4*(32+Math.floor(i/5)*10+i%5));
  assert.deepEqual(clean(src),background);
  assert.deepEqual(raw(src),native);
  blit(57,d,[2,1],[]);
  const [copy]=d.textLayer!.snapshot();
  assert.deepEqual([copy.mono,copy.rect,copy.x,copy.y],[true,[4,4,5,5],3,8]);
  assert.deepEqual(copy.background,run.background);
  assert.equal(d.read(6,5)>>>0,0xff112233);
  // Either halfword invalidates exactly one pixel, even when RGB is unchanged.
  for(const p of [ptr+44*4,ptr+53*4+2])cpu.u16(p,cpu.u16(p));
  const mask=new Uint8Array(25).fill(1);
  mask[7]=mask[11]=0;
  assert.deepEqual(layer.snapshot()[0].mask,mask);
  assert.deepEqual(raw(src),native);
  assert.equal(copy.mask,undefined);
});

test('clipped, unchanged, mixed, solid and ambiguous guest drawings stay raster-only',async()=>{
  const env=await setup();
  const {fonts,maps,surface,raw,clean}=env;
  const s=surface(src,10,10);
  for(const i of ink)s.write(5+i%5,Math.floor(i/5),0xff112233);
  const before=raw(src);
  const layer=maps.bitmapSource(src)!.textLayer!;
  remember(fonts);
  paintMono(env,5,0);
  assert.deepEqual(layer.snapshot(),[]);
  assert.deepEqual(raw(src),before);
  paintMono(env,-1,1); // Only the blank left margin would be out of bounds.
  assert.deepEqual(layer.snapshot(),[]);
  paintMono(env,2,2,ink,true);
  assert.deepEqual(layer.snapshot(),[]);
  const block=[6,7,11,12];
  remember(fonts,'■',block);
  paintMono(env,5,5,block);
  assert.deepEqual(layer.snapshot(),[]);
  remember(fonts,'B');
  paintMono(env,1,4);
  assert.deepEqual(layer.snapshot(),[]);
  assert.deepEqual(clean(src),raw(src));
});

test('mapping a taller scrolling page keeps the 240×320 LCD write tracker and subsequent glyphs',async()=>{
  const env=await setup();
  const {fonts,maps,surface,fbs}=env;
  surface(src,240,320);
  remember(fonts);
  paintMono(env,1,2);
  surface(dst,240,460);
  assert.ok(fbs(108,dst));
  assert.equal(maps.bitmapSource(dst)!.textLayer,undefined);
  paintMono(env,3,300);
  const runs=maps.bitmapSource(src)!.textLayer!.snapshot();
  assert.deepEqual(runs.map(r=>r.rect),[[1,2,5,5],[3,300,5,5]]);
});

test('the text pool evicts old layers and refuses oversized patches and strings',()=>{
  const pool=new TextPool();
  const source={width:241,height:320,identity:{},read:()=>0xff123456};
  const layer=new TextLayer(241,320,pool);
  assert.equal(layer.record(source,label([0,0,241,320])),undefined);
  assert.equal(layer.record(source,label([0,0,1,1],'x'.repeat(1025))),undefined);
  assert.deepEqual(layer.snapshot(),[]);
  for(let i=0;i<257;i++)layer.record(source,label([0,0,1,1],String(i)));
  assert.equal(layer.snapshot().length,1);
  assert.equal(layer.snapshot()[0].text,'256');
  // Even without masks, the backgrounds alone exceed 8 MiB.
  for(let i=0;i<30;i++){
    const current=new TextLayer(241,320,pool);
    current.record(source,label([0,0,240,320]));
    assert.equal(current.snapshot().length,1);
  }
  assert.deepEqual(layer.snapshot(),[]);
  assert.equal(layer.record(source,label([0,0,1,1])),true);
  assert.deepEqual(layer.snapshot()[0].background,Uint8ClampedArray.of(18,52,86,255));
});

test('BitmapText and TextPresenter preserve font, pen alpha, baseline, clip and decorations without changing guest pixels',async t=>{
  const {cpu,fonts,des,maps,surface,put,raw}=await setup();
  const draws:unknown[][]=[];
  let restored:Uint8ClampedArray|undefined;
  class Canvas {
    canvas=this;
    font='';
    textBaseline='';
    fillStyle='';
    imageSmoothingEnabled=true;
    constructor(readonly width:number,readonly height:number){}
    getContext(){return this;}
    measureText(){return {width:4,actualBoundingBoxAscent:2,actualBoundingBoxDescent:1};}
    fillText(s:string,x:number,y:number){draws.push(['text',s,x,y,this.font,this.fillStyle,this.textBaseline]);}
    fillRect(...args:number[]){draws.push(['line',...args]);}
    clearRect(){}
    save(){}
    restore(){}
    beginPath(){}
    rect(...args:number[]){draws.push(['clip',...args]);}
    clip(){}
    putImageData(image:ImageData){restored=image.data.slice();}
    setTransform(...args:number[]){draws.push(['transform',...args]);}
    drawImage(base:Canvas){draws.push(['base',base.width,base.height,this.imageSmoothingEnabled]);}
    getImageData(_x:number,_y:number,w:number,h:number){
      const data=new Uint8ClampedArray(w*h*4);
      for(let i=3;i<data.length;i+=4)data[i]=255;
      return {data};
    }
  }
  function mock(name:string,value:unknown){
    const old=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>{
      if(old)Object.defineProperty(globalThis,name,old);
      else Reflect.deleteProperty(globalThis,name);
    });
  }
  mock('OffscreenCanvas',Canvas);
  mock('ImageData',class {constructor(readonly data:Uint8ClampedArray){}});
  const s=surface(src,6,8);
  s.write(2,1,0xff214365);
  const before=raw(src),pen=0x800c34af;
  const font=fonts.fontAt(fonts.systemFont(10))!;
  des.initBuf16(text,8);des.write16(text,'字');
  cpu.reg(1,text);cpu.reg(2,put(point,[1,5]));
  const gc={font,pen,underline:true,strike:true,clip:{left:2,top:0,right:6,bottom:8}};
  assert.equal(new BitmapText(cpu,fonts).draw(156,gc,s,()=>0),0);
  assert.equal(s.read(2,1)>>>0,over(pen,128,0xff214365)>>>0);
  assert.equal(s.read(1,1)>>>0,0xffffffff);
  const runs=s.textLayer!.snapshot();
  assert.equal(runs.length,1);
  assert.deepEqual(runs[0].rect,[2,1,3,6]);
  assert.deepEqual(runs[0].background.slice(0,4),Uint8ClampedArray.of(0x21,0x43,0x65,255));
  assert.equal(runs[0].mask,undefined);
  const presenter=new TextPresenter();
  const frame=maps.bitmapPixels(src)!,original=frame.rgba.slice();
  draws.length=0;
  assert.equal(presenter.render(frame,1,runs),frame);
  assert.deepEqual(draws,[]);
  const scaled=presenter.render(frame,3,runs);
  assert.deepEqual([scaled.width,scaled.height,scaled.rgba.length],[18,24,18*24*4]);
  assert.deepEqual(restored,before);
  assert.deepEqual(draws,[
    ['transform',3,0,0,3,0,0],['base',6,8,false],['clip',2,1,3,6],
    ['text','字',1,5,font.css,'#0c34af80','alphabetic'],
    ['line',1,6,4,1],['line',1,1,4,1],
  ]);
  draws.length=0;
  const native=presenter.render(frame,1,[{...runs[0],mono:true}]);
  assert.deepEqual([native.width,native.height],[6,8]);
  assert.deepEqual(draws[0],['transform',1,0,0,1,0,0]);
  assert.deepEqual(draws[3],['text','字',1,5,font.css,'#0c34af80','alphabetic']);
  assert.deepEqual(frame.rgba,original);
  assert.deepEqual(maps.bitmapPixels(src)!.rgba,original);
});
