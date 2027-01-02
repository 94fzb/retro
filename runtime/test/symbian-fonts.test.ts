import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test,{type TestContext} from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';
import type {LibraryCall} from '../src/core/symbian/linker';
import {AppUi} from '../src/core/symbian/ui';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const spec=RAM_BASE+0x100,out=spec+96,copy=out+16,text=RAM_BASE+0x400;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x20000001,name:'test',vendor:'vendor',version:'1',warnings:[],files:[]});
  const traps:LibraryCall[]=[],released:number[]=[];
  let heap=RAM_BASE+0x10000;
  const allocate=(size:number)=>{const addr=heap;heap+=size;return addr;};
  const virtual=(library:string,ordinal:number)=>TRAP_BASE+4*(traps.push({library,identity:library,ordinal})-1);
  const ui=new AppUi(cpu,des,allocate,virtual,new FileServer(cpu,des,drives),undefined,p=>released.push(p));
  function call(library:string,ordinal:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return ui.call({library,identity:library,ordinal});
  }
  function slot(object:number,n:number,...args:number[]){
    const entry=cpu.u32(cpu.u32(object)+4*n);
    const {library,ordinal}=traps[(entry-TRAP_BASE)/4];
    return call(library,ordinal,...args);
  }
  const gdi=(n:number,...args:number[])=>call('gdi.dll',n,...args);
  const screen=cpu.u32(call('cone.dll',182)!+72),map=screen+4;
  des.initBuf16(text,8193);
  des.write16(text,'宋体');
  gdi(169,spec,text,141);
  return {cpu,des,screen,map,slot,gdi,released,ui,call,allocate,virtual};
}

test('TBidiText uses the full TLanguage value to choose the default script direction',async()=>{
  const {gdi}=await setup();
  for(const language of [37,50,57,94])assert.equal(gdi(164,language),1);
  for(const language of [0,1,31,36,38,95,96,0x125,-1])assert.equal(gdi(164,language),0);
});

test('TLogicalFont copies category, style and zoom and borrows a cached system face',async()=>{
  const {cpu,gdi,call,slot,released}=await setup();
  const env=call('cone.dll',182)!;
  assert.equal(gdi(35,out),out);
  assert.equal(gdi(189,out),1000);
  assert.equal(cpu.u32(out+8),0);
  gdi(32,out,1500);
  assert.equal(call('egul.dll',51,copy,2,3,out),copy);
  gdi(32,out,1000);
  assert.equal(gdi(189,copy+12),1500);
  const title=call('eikcore.dll',346,env,copy)!;
  assert.equal(gdi(311,title),18);
  assert.equal(cpu.u32(title+64)&3,3); // TFontStyle bold + italic
  assert.equal(call('eikcore.dll',346,env,copy),title);
  assert.equal(slot(out,0,out),out);
  assert.deepEqual(released,[]);
  call('egul.dll',52,copy);
  assert.equal(gdi(189,copy+12),1000);
  assert.equal(call('eikcore.dll',346,env,copy),call('avkon.dll',379,0x100));
});

test('GDI effect masks preserve style and bitmap fields, packed colour accessors separate alpha',async()=>{
  const {cpu,gdi}=await setup();
  const style=spec+60;
  cpu.u32(style,0xabcd0003);
  gdi(327,style,0x20,1);
  assert.equal(gdi(329,style,0x20),0x20);
  assert.equal(gdi(330,style),0x20);
  gdi(328,style,0x0001005f);
  assert.equal(cpu.u32(style),0xabcd0053);
  gdi(327,style,0x10,0);
  assert.equal(gdi(330,style),0x40);
  cpu.u32(copy,0xabcd0003);
  assert.equal(gdi(337,style,copy),0);
  gdi(326,0x40,1,copy);
  assert.equal(gdi(325,0x40,cpu.u32(copy)),0x40);
  assert.equal(gdi(337,style,copy),1);
  cpu.u32(out,gdi(287,0x87123456)!);
  assert.equal(gdi(288,out),0x87123456);
  assert.equal(gdi(219,out),0x123456);
  assert.equal(gdi(222,out),0x123456);
});

test('TFontStyle, CCoeEnv and CFont agree on metrics and the measured UTF-16 prefix',async()=>{
  const {cpu,des,call,gdi,released}=await setup();
  const style=spec+60,env=call('cone.dll',182)!;
  gdi(16,style,1,1,2);
  assert.deepEqual([188,186,187].map(n=>gdi(n,style)),[1,1,2]);
  gdi(17,style);
  assert.equal(cpu.u32(style),0);
  const font=call('cone.dll',153,env,spec)!;
  assert.equal(gdi(135,font,0x1020498e),16);
  assert.equal(gdi(135,font,0x10204b11),4);
  assert.equal(gdi(135,font,0x1234),-1);
  des.write16(text,'a中 😀z');
  const params=copy+48;
  cpu.fill(params,0,36);
  cpu.u32(params,1);cpu.u32(params+4,6);
  cpu.u32(params+12,49);cpu.u32(params+16,200);
  assert.equal(gdi(223,font,text,params,copy),30);
  assert.deepEqual([0,4,8,12].map(i=>cpu.u32(copy+i)),[3,2,2,1]);
  cpu.u32(params+12,50);
  assert.equal(gdi(223,font,text,params,copy),50);
  assert.equal(cpu.u32(copy),5);
  assert.equal(gdi(223,font,text),70);
  assert.equal(call('cone.dll',336,env,font),0);
  assert.equal(call('cone.dll',336,env,font),undefined);
  assert.ok(!released.includes(font));
  assert.equal(call('cone.dll',153,env,spec),font);
  assert.equal(call('cone.dll',336,env,font),0);
});

test('TTypeface initializes name and flags without touching the enclosing TFontSpec height',async()=>{
  const {gdi,des,cpu}=await setup();
  for(const n of [183,184]){
    cpu.fill(spec,0xff,56);
    assert.equal(gdi(n,spec),spec);
    assert.equal(des.read16(spec),'');
    assert.equal(cpu.u32(spec+52),0);
    assert.equal(cpu.u32(spec+56),141);
  }
});

test('TTypeface flags change independently of the name and other attributes',async()=>{
  const {gdi,des}=await setup();
  gdi(181,spec,0x800);
  for(const [i,set] of [182,178,179].entries()){
    gdi(set,spec,1);
    assert.equal(gdi(257+i,spec),1);
    assert.equal(gdi(255,spec),0x800|(1<<i));
    gdi(set,spec,0);
    assert.equal(gdi(257+i,spec),0);
    assert.equal(gdi(255,spec),0x800);
  }
  assert.equal(des.read16(spec),'宋体');
});

test('CGraphicsDevice enumerates the browser typeface and each supported height at 200 dpi',async()=>{
  const {cpu,slot,screen,des}=await setup();
  assert.equal(slot(screen,7,screen),1);
  assert.equal(slot(screen,8,screen,spec,0),0);
  assert.equal(des.read16(spec),'Sans Serif');
  assert.deepEqual([52,56,60,64,68].map(n=>cpu.u32(spec+n)),[1,512,7,3686,1]);
  assert.equal(slot(screen,9,screen,0,0),7);
  assert.equal(slot(screen,9,screen,0,511),3686);
  assert.equal(slot(screen,9,screen,0,512),undefined);
  assert.equal(slot(screen,8,screen,spec,1),undefined);
});

test('offscreen bitmap devices enumerate and release fonts through their secondary map',async()=>{
  const {cpu,call,slot,allocate,des}=await setup();
  const bitmap=allocate(24);
  call('fbscli.dll',31,bitmap);
  cpu.u32(out,40);cpu.u32(out+4,40);
  assert.equal(call('fbscli.dll',26,bitmap,out,7),0);
  const device=call('bitgdi.dll',44,bitmap)!,map=device+4;
  assert.equal(slot(device,7,device),1);
  const support=allocate(72);
  assert.equal(slot(device,8,device,support,0),0);
  assert.equal(des.read16(support),'Sans Serif');
  assert.equal(slot(device,9,device,0,0),7);
  assert.equal(slot(device,17,device,out,spec),0);
  const face=cpu.u32(out);
  assert.ok(face);
  assert.equal(slot(map,9,map,face),0);
  assert.equal(slot(map,9,map,face),undefined);
  assert.equal(slot(device,0,device),0);
  assert.equal(slot(device,7,device),undefined);
});

test('CCoeEnv screen device and secondary MGraphicsDeviceMap agree at 200 dpi',async()=>{
  const {cpu,screen,map,slot}=await setup();
  assert.equal(slot(screen,3,screen),7);
  for(const [n,w,h] of [[4,240,320],[5,1728,2304]]){
    slot(screen,n,out,screen);
    assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[w,h]);
  }
  for(const [dim,px,twips] of [[2,240,1728],[3,-320,-2304]]){
    assert.equal(slot(map,dim,map,twips),px);
    assert.equal(slot(map,dim+2,map,px),twips);
  }
});

test('MGraphicsDeviceMap converts signed TPoints and TRects in-place only for the virtual screen',async()=>{
  const {cpu,map,gdi}=await setup();
  const point=[-240,320],rect=[...point,240,0];
  for(const n of [203,204]){
    const values=n===203?rect:point;
    cpu.fill(out,0xff,16);
    values.forEach((v,i)=>cpu.u32(out+i*4,v));
    assert.equal(gdi(n,out,0,out),undefined);
    assert.equal(gdi(n,out,map,out),out);
    assert.deepEqual(values.map((_,i)=>cpu.u32(out+i*4)|0),values.map(v=>Math.round(v*7.2)));
    assert.equal(gdi(n+2,out,map,out),out);
    assert.deepEqual(values.map((_,i)=>cpu.u32(out+i*4)|0),values);
    if(n===204)assert.equal(cpu.u32(out+8),0xffffffff);
  }
});

test('the inline CCoeEnv normal font is shared, measurable and not released by an application',async()=>{
  const {cpu,slot,call,map,gdi}=await setup();
  const env=call('cone.dll',182)!;
  const normal=cpu.u32(env+68);
  assert.ok(normal);
  assert.equal(gdi(311,normal),16);
  assert.equal(slot(normal,4,normal),16);
  assert.equal(slot(map,9,map,0),0);
  assert.equal(slot(map,9,map,normal),undefined);
  assert.equal(gdi(311,normal),16);
});

test('standalone window sessions use pixel font heights and keep the returned spec in twips',async()=>{
  const {cpu,slot,call,gdi}=await setup();
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  const session=RAM_BASE+0x220,device=session+16,screenSize=device+40;
  assert.equal(ws(76,session),session);
  assert.equal(ws(185,device,session),undefined);
  assert.equal(ws(70,session),0);
  assert.equal(ws(185,device,session),device);
  assert.equal(ws(184,device),0);
  assert.equal(ws(398,device),1);
  assert.equal(ws(401,device),0);
  assert.equal(ws(414,device,0,screenSize),0);
  assert.deepEqual([0,4,8].map(i=>cpu.u32(screenSize+i)),[240,320,0]);
  assert.equal(ws(414,device,1,screenSize),undefined);
  assert.equal(ws(416,device,screenSize),0);
  assert.deepEqual([0,4,8].map(i=>cpu.u32(screenSize+i)),[240,320,0]);
  cpu.u32(spec+56,16);
  cpu.u32(spec+60,11);
  assert.equal(slot(device,17,device,out,spec),0);
  const font=cpu.u32(out);
  assert.equal(gdi(311,font),16);
  assert.equal(gdi(312,copy,font),copy);
  assert.equal(cpu.u32(copy+56),115);
  assert.deepEqual([186,187,188].map(n=>gdi(n,copy+60)),[1,2,1]);
  assert.equal(ws(190,device),0);
  assert.equal(ws(68,session),0);
  assert.equal(ws(69,session),undefined);
});

test('CFont retains the rounded TFontSpec and GDI metrics in the twips cache',async()=>{
  const {cpu,des,map,slot,gdi,released,call}=await setup();
  gdi(12,spec+60,1);
  gdi(14,spec+60,1);
  assert.equal(cpu.u32(spec+60),3);
  gdi(12,spec+60,0);
  assert.equal(slot(map,6,map,out,spec),0);
  const font=cpu.u32(out);
  gdi(172,spec);
  assert.equal(des.read16(spec),'');
  slot(font,14,copy,font);
  assert.equal(des.read16(copy),'宋体');
  assert.equal(cpu.u32(copy+56),144);
  assert.equal(cpu.u32(copy+60),2);
  for(const [n,ordinal,value] of [[3,318,0x1000003e],[4,311,20],[5,310,16],[6,224,4],[12,315,20],[13,317,20]]){
    assert.equal(slot(font,n,font),value);
    assert.equal(gdi(ordinal,font),value);
  }
  assert.equal(call('fbscli.dll',168,font),0);
  assert.equal(gdi(226,font),gdi(313,font,48));
  assert.equal(gdi(321,font),4);
  cpu.fill(copy,0xff,20);
  assert.equal(call('fbscli.dll',172,font,copy),1);
  assert.deepEqual(Array.from({length:9},(_,i)=>cpu.u16(copy+2*i)),[20,16,4,16,4,20,0,0,65535]);
  assert.equal(slot(map,9,map,font),0);
  assert.equal(call('fbscli.dll',172,font,copy),1);
  assert.equal(gdi(311,font),20);
  assert.equal(slot(map,9,map,font),undefined);
  assert.deepEqual(released,[]);
});

test('CFont measures mixed Latin and CJK descriptors without a browser and bounds text length',async()=>{
  const {cpu,des,map,slot,gdi}=await setup();
  assert.equal(slot(map,7,map,out,spec),0);
  const font=cpu.u32(out);
  assert.equal(slot(font,7,font,65),10);
  assert.equal(gdi(313,font,'中'.charCodeAt(0)),20);
  des.write16(text,'A中');
  assert.equal(slot(font,8,font,text),30);
  assert.equal(gdi(319,font,text,30),2);
  assert.equal(slot(font,11,font,text,25,out),1);
  assert.equal(cpu.u32(out),15);
  des.write16(text,'甲😀B');
  assert.equal(slot(font,10,font,text,39),1);
  assert.equal(gdi(320,font,text,41,out),3);
  assert.equal(cpu.u32(out),1);
  des.write16(text,'');
  assert.equal(gdi(314,font,text),0);
  des.write16(text,'A'.repeat(8193));
  assert.throws(()=>gdi(314,font,text),/测量长度/);
});

function canvas(t:TestContext,ctor:unknown){
  const prior=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  Object.defineProperty(globalThis,'OffscreenCanvas',{configurable:true,value:ctor});
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,'OffscreenCanvas',prior);
    else Reflect.deleteProperty(globalThis,'OffscreenCanvas');
  });
}

// avkon.dll #120 receives the input, CArrayFix<TInt> widths, font and
// output in r0-r3. The 20 px fallback face measures ASCII at 10 px.
async function textWrapper(t:TestContext){
  canvas(t,undefined);
  const {cpu,des,map,slot,ui,allocate,virtual,released}=await setup();
  const fixed=new FixedArrays(cpu,allocate,p=>released.push(p),code=>assert.fail(String(code)),virtual,des);
  assert.equal(slot(map,7,map,out,spec),0);
  const font=cpu.u32(out),dest=RAM_BASE+0x5000;
  return (value:string,widths:number[],capacity=64,face=font)=>{
    const {self,data}=fixed.createRecords(4,widths.length);
    widths.forEach((width,i)=>cpu.u32(data+4*i,width));
    des.write16(text,value);
    des.initBuf16(dest,capacity);
    des.write16(dest,'?');
    cpu.reg(0,text);cpu.reg(1,self);cpu.reg(2,face);cpu.reg(3,dest);
    const status=ui.wrapText(fixed);
    assert.equal(des.read16(text),value);
    return [status,des.read16(dest)];
  };
}

test('WrapToStringAndClipL uses each row width and keeps UTF-16 pairs intact at a one-pixel boundary',async t=>{
  const wrap=await textWrapper(t);
  assert.deepEqual(wrap('A😀B',[30,10]),[0,'A😀\nB\n']);
  assert.deepEqual(wrap('A😀B',[29,30]),[0,'A\n😀B\n']);
  assert.deepEqual(wrap('AB CD',[40,20]),[0,'AB\nCD\n']);
  assert.deepEqual(wrap('甲乙丙',[20,40]),[0,'甲\n乙丙\n']);
});

test('WrapToStringAndClipL preserves empty rows and reserves an ellipsis only for omitted text',async t=>{
  const wrap=await textWrapper(t);
  assert.deepEqual(wrap('',[20]),[0,'']);
  assert.deepEqual(wrap('A\r\n\rB\u2028中\u2029',[10,10,10,20]),[0,'A\n\nB\n中\n']);
  assert.deepEqual(wrap('A中',[30]),[0,'A中\n']);
  assert.deepEqual(wrap('A中',[29]),[0,'…\n']);
  assert.deepEqual(wrap('中',[19]),[0,'\n']);
  assert.deepEqual(wrap('A😀B',[30]),[0,'A…\n']);
  assert.deepEqual(wrap('中\nAB\nC',[20,30]),[0,'中\nA…\n']);
});

test('WrapToStringAndClipL counts final LF in destination capacity and rejects invalid rows atomically',async t=>{
  const wrap=await textWrapper(t);
  assert.deepEqual(wrap('😀B',[20,10],5),[0,'😀\nB\n']);
  assert.deepEqual(wrap('😀B',[20,10],4),[-9,'?']);
  assert.deepEqual(wrap('😀B',[20,10],2),[-9,'?']);
  assert.deepEqual(wrap('AB',Array(1024).fill(20)),[0,'AB\n']);
  for(const widths of [[10,0],[10,-1],Array(1025).fill(20)])
    assert.deepEqual(wrap('AB',widths),[undefined,'?']);
  assert.deepEqual(wrap('AB',[20],64,0),[undefined,'?']);
});

test('browser measurement translates TFontStyle posture to italic and rounds glyph advances',async t=>{
  const {cpu,map,slot,gdi}=await setup();
  const ctx={font:'',lang:'',measureText:(s:string)=>{assert.equal(s,'宋体');return {width:34.6};}};
  canvas(t,class{getContext(){return ctx;}});
  gdi(12,spec+60,1);
  assert.equal(slot(map,6,map,out,spec),0);
  assert.equal(gdi(314,cpu.u32(out),text),35);
  assert.match(ctx.font,/^italic 20px /);
  assert.equal(ctx.lang,'zh-CN');
});

test('CFont character data without a rasterizer exposes metrics only and checks all EABI outputs',async t=>{
  canvas(t,undefined);
  const {cpu,slot,gdi,map}=await setup();
  slot(map,7,map,out,spec);
  const font=cpu.u32(out),size=copy+24;
  cpu.reg(13,stack);cpu.u32(stack,size);
  cpu.u32(out,123);cpu.fill(size,0xff,8);cpu.fill(copy,0xff,24);
  assert.equal(gdi(225,font,65,copy,out),1);
  assert.deepEqual(Array.from({length:10},(_,i)=>cpu.u16(copy+i*2)),[10,20,0,16,10,0,0,20,0,0]);
  assert.equal(cpu.u32(copy+20),0xffffffff);
  assert.deepEqual([cpu.u32(out),cpu.u32(size),cpu.u32(size+4)],[0,0,0]);
  assert.equal(gdi(323,font,0x4e00,copy,out),1);
  assert.equal(cpu.u16(copy+8),20);
  assert.equal(gdi(225,font,0x110000,copy,out),0);
  cpu.u32(out,123);cpu.u32(stack,RAM_BASE+cpu.size-4);
  assert.throws(()=>gdi(225,font,65,copy,out),/越界/);
  assert.equal(cpu.u32(out),123);
});

test('CFont returns antialiased coverage or bounded monochrome rows through the same handset font',async t=>{
  const {cpu,slot,gdi,map,released}=await setup();
  const size=copy+24;
  cpu.reg(13,stack);cpu.u32(stack,size);
  canvas(t,class{
    canvas=this;
    lang='';font='';textBaseline='';
    constructor(readonly width:number,readonly height:number){}
    getContext(){return this;}
    measureText(){return {width:4.4,actualBoundingBoxLeft:1,actualBoundingBoxRight:1,
      actualBoundingBoxAscent:15,actualBoundingBoxDescent:2};}
    clearRect(){}
    fillText(value:string,x:number,y:number){
      assert.equal(value,'字');assert.equal(this.lang,'zh-CN');
      assert.match(this.font,/^20px /);assert.equal(this.textBaseline,'alphabetic');
      assert.deepEqual([x,y],[1,15]);
    }
    getImageData(){
      const data=new Uint8ClampedArray(2*17*4);
      for(let i=0;i<17;i++){data[i*8+3]=255;data[i*8+7]=80;}
      return {data};
    }
  });
  for(const type of [1,2]){
    cpu.u32(spec+60,type<<16);slot(map,6,map,out,spec);
    const font=cpu.u32(out);
    assert.equal(slot(font,15,font,0x5b57,copy,out),2);
    const ptr=cpu.u32(out);
    assert.deepEqual(Array.from({length:10},(_,i)=>cpu.u16(copy+i*2)<<16>>16),[2,17,-1,15,4,0,0,20,type,0]);
    assert.deepEqual([cpu.u32(size),cpu.u32(size+4)],[2,17]);
    if(type===1){
      // Two literal runs of 15 and 2 rows. The second tag starts on bit 35.
      const bits=Array.from(cpu.read(ptr,6),byte=>byte.toString(2).padStart(8,'0').split('').reverse().join('')).join('');
      assert.equal(bits.slice(0,44),'11111'+'10'.repeat(15)+'10100'+'1010');
    }else assert.deepEqual(Array.from(cpu.read(ptr,34)),Array(17).fill([255,80]).flat());
    assert.equal(gdi(225,font,0x5b57,copy,out),2);
    assert.equal(cpu.u32(out),ptr);
    assert.equal(gdi(323,font,0x5b57,copy,out),1);
    assert.equal(cpu.u32(out),0);
    assert.equal(slot(map,9,map,font),0);
    assert.equal(released.at(-1),ptr);
    assert.ok(!released.includes(font));
  }
});

// A deterministic two-pixel glyph, with full and half coverage. Its RGB
// channels are zero so a successful coloured draw must use the GC pen.
class MaskCanvas {
  canvas=this;
  lang='';font='';textBaseline='';
  data:Uint8ClampedArray;
  constructor(readonly width:number,readonly height:number){this.data=new Uint8ClampedArray(width*height*4);}
  getContext(){return this;}
  measureText(){return {width:4,actualBoundingBoxAscent:2,actualBoundingBoxDescent:1};}
  clearRect(){this.data.fill(0);}
  fillText(value:string,x:number,y:number){
    assert.equal(value,'宋体');
    assert.match(this.font,/^bold 20px /);
    assert.equal(this.lang,'zh-CN');
    assert.equal(this.textBaseline,'alphabetic');
    if(y<1||y>this.height)return;
    for(const [dx,alpha] of [[x,255],[x+1,128]])
      if(dx>=0&&dx<this.width)this.data[4*((y-1)*this.width+dx)+3]=alpha;
  }
  fillRect(x:number,y:number,w:number,h:number){
    for(let v=Math.max(0,y);v<Math.min(this.height,y+h);v++)
      for(let u=Math.max(0,x);u<Math.min(this.width,x+w);u++)this.data[4*(v*this.width+u)+3]=255;
  }
  getImageData(_x:number,_y:number,w:number,h:number){
    const data=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)data.set(this.data.subarray(y*this.width*4,(y*this.width+w)*4),y*w*4);
    return {data};
  }
}

const bitmap=RAM_BASE+0x200,point=bitmap+24,box=point+8,stack=box+16;
async function surface(t:TestContext,twips=144){
  canvas(t,MaskCanvas);
  const env=await setup();
  const {cpu,map,call,slot,gdi}=env;
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,...args);
  const bit=(n:number,...args:number[])=>call('bitgdi.dll',n,...args);
  function set(at:number,...args:number[]){
    args.forEach((v,i)=>cpu.u32(at+i*4,v));
    return at;
  }
  fbs(31,bitmap);
  assert.equal(fbs(26,bitmap,set(point,16,10),12),0);
  const data=fbs(108,bitmap)!;
  const pixel=(x:number,y:number)=>cpu.u32(data+4*(16*y+x));
  const device=bit(44,bitmap)!;
  assert.equal(bit(14,device,out),0);
  const gc=cpu.u32(out);
  set(spec+56,twips);
  gdi(14,spec+60,1);
  slot(map,6,map,out,spec);
  const font=cpu.u32(out);
  const draw=(n:number,...args:number[])=>slot(gc,n,gc,...args);
  assert.equal(draw(9,font),0);
  assert.equal(draw(15,set(out,0xffff0000)),0);
  cpu.reg(13,stack);
  return {...env,set,draw,font,gc,bit,pixel,data};
}

test('off-screen DrawText retains the selected face, composites pen alpha and advances the cursor',async t=>{
  const {map,slot,gc,font,bit,draw,set,pixel,cpu,data}=await surface(t);
  assert.equal(slot(map,9,map,font),0);
  assert.equal(bit(199,gc),1);
  assert.equal(draw(43,text,set(point,1,4)),0);
  assert.equal(pixel(1,3),0xffff0000);
  assert.equal(pixel(2,3),0xffff7f7f);
  assert.equal(pixel(1,4),0xffffffff);
  cpu.fill(data,0,16*10*4);
  draw(15,set(out,0x80ff0000));
  assert.equal(bit(152,gc,text),0);
  assert.equal(pixel(5,3),0x80ff0000);
  assert.equal(pixel(6,3),0x40ff0000);
  assert.equal(draw(10),0);
  assert.equal(bit(199,gc),0);
  assert.equal(bit(156,gc,text,point),undefined);
});

test('DrawText applies the current origin to points, saved logical cursor and text boxes',async t=>{
  const {gc,bit,draw,set,pixel}=await surface(t);
  draw(4,set(point,4,2));
  assert.equal(draw(43,text,set(point,-2,1)),0);
  assert.equal(pixel(2,2),0xffff0000);
  draw(4,set(point,1,4));
  assert.equal(bit(152,gc,text),0);
  assert.equal(pixel(3,4),0xffff0000);
  draw(18,set(out,0xff0000ff));draw(19,1);
  assert.equal(draw(44,text,set(box,2,0,9,5),3),0);
  assert.equal(pixel(3,6),0xffff0000);
  assert.equal(pixel(9,7),0xff0000ff);
  assert.equal(pixel(10,7),0xffffffff);
});

test('boxed DrawText uses signed stack margins, uncut alignment and clipped brush background',async t=>{
  const {gc,bit,draw,set,pixel}=await surface(t);
  draw(18,set(out,0xff0000ff));
  draw(19,1);
  draw(6,set(box,8,1,13,6));
  set(stack,1,1);
  assert.equal(draw(44,text,set(box,3,3,14,8),3),0);
  assert.equal(pixel(8,2),0xffffffff);
  assert.equal(pixel(7,5),0xffffffff);
  assert.equal(pixel(8,5),0xff80007f);
  assert.equal(pixel(9,5),0xff0000ff);
  assert.equal(pixel(8,6),0xffffffff);
  draw(7);
  set(stack,999,2,1);
  assert.equal(bit(155,gc,text,box,3),0);
  assert.equal(pixel(9,5),0xffff0000);
  set(stack,0,-1);
  assert.equal(bit(154,gc,text,box,3),0);
  assert.equal(pixel(2,5),0xffffffff);
  assert.equal(pixel(3,5),0xff80007f);
  draw(8);
  assert.equal(bit(199,gc),0);
});

test('text charges shaping work before rasterizing long, clipped runs',async t=>{
  const {des,draw,set,ui}=await surface(t,3686);
  des.write16(text,'字'.repeat(65));
  assert.throws(()=>draw(43,text,set(point,-65536,0)),/超过预算/);
  ui.nextSlice();
  des.write16(text,'字');
  assert.equal(draw(43,text,point),0);
});

test('font decorations extend the glyph bounds and respect the surface edges',async t=>{
  const {draw,set,pixel}=await surface(t);
  assert.equal(draw(11,1),0);
  assert.equal(draw(12,1),0);
  assert.equal(draw(43,text,set(point,5,6)),0);
  assert.equal(pixel(8,0),0xffff0000);
  assert.equal(pixel(8,1),0xffffffff);
  assert.equal(pixel(8,8),0xffff0000);
  assert.equal(pixel(9,8),0xffffffff);
});

test('AknFontAccess accepts a by-value style and twips, falls back only for closest, and owns each handle',async()=>{
  const {cpu,des,screen,map,slot,call,gdi,released}=await setup();
  const sp=RAM_BASE+0x9000;
  cpu.reg(13,sp);cpu.u32(sp,108);cpu.u32(sp+4,text);
  des.write16(text,'Unknown family');
  assert.equal(call('avkon.dll',4073,screen,2),0);
  const ptr=call('avkon.dll',4069,screen,0xffff000e,1234,4567)!;
  assert.equal(gdi(311,ptr),15);
  assert.equal(gdi(312,spec,ptr),spec);
  assert.equal(des.read16(spec),'Sans Serif');
  assert.equal(cpu.u32(spec+60),2);
  assert.equal(slot(map,9,map,ptr),0);
  assert.deepEqual(released,[ptr]);
  assert.equal(call('avkon.dll',4069,screen+1,2),undefined);
  cpu.u32(sp+4,2);
  const serif=call('avkon.dll',4068,screen,1)!;
  gdi(312,spec,serif);
  assert.equal(des.read16(spec),'Serif');
  assert.equal(cpu.u32(spec+52),3);
  cpu.u32(sp+4,3);
  const mono=call('avkon.dll',4072,screen,0)!;
  gdi(312,spec,mono);
  assert.equal(des.read16(spec),'Monospace');
  assert.equal(cpu.u32(spec+52),0);
  cpu.u32(sp,0);
  assert.equal(call('avkon.dll',4068,screen,0),0);
});

test('twips clients share a live font by requested spec, with separate holds and pixel requests',async()=>{
  const {cpu,screen,map,slot,gdi,released}=await setup();
  assert.equal(slot(screen,25,screen,out,spec),0);
  const font=cpu.u32(out);
  cpu.u32(spec+48,0xffffffff); // unused TBufC<24> storage
  assert.equal(slot(map,7,map,out,spec),0);
  assert.equal(cpu.u32(out),font);
  cpu.u32(spec+56,144); // same rounded height, different requested spec
  assert.equal(slot(map,6,map,out,spec),0);
  const second=cpu.u32(out);
  assert.notEqual(second,font);
  cpu.u32(spec+56,20);
  assert.equal(slot(screen,17,screen,out,spec),0);
  const pixel=cpu.u32(out);
  assert.notEqual(pixel,second);
  assert.equal(slot(screen,28,screen,font),0);
  assert.equal(gdi(311,font),20);
  assert.deepEqual(released,[]);
  for(const p of [font,second,pixel]){
    assert.equal(slot(map,9,map,p),0);
    assert.equal(gdi(311,p),p===pixel?undefined:20);
    assert.equal(slot(map,9,map,p),undefined);
  }
  assert.deepEqual(released,[pixel]);
});

test('32-entry twips LRU promotes hits, reclaims idle faces and leaves evicted live clients usable',async()=>{
  const {cpu,slot,map,gdi,released}=await setup();
  const nearest=(height:number,keep=false)=>{
    cpu.u32(spec+56,height);
    assert.equal(slot(map,6,map,out,spec),0);
    const ptr=cpu.u32(out);
    if(!keep)assert.equal(slot(map,9,map,ptr),0);
    return ptr;
  };
  const idle=nearest(140),live=nearest(141,true),old=nearest(142);
  for(let i=143;i<172;i++)nearest(i);
  assert.equal(nearest(140),idle);
  nearest(172);
  assert.deepEqual(released,[]);
  assert.equal(gdi(311,live),20);
  nearest(173);
  assert.deepEqual(released,[old]);
  assert.equal(gdi(311,old),undefined);
  assert.equal(gdi(311,idle),19);
  assert.equal(slot(map,9,map,live),0);
  assert.equal(gdi(311,live),undefined);
  assert.deepEqual(released,[old,live]);
  assert.equal(nearest(140),idle);
});

test('invalid twips requests clear stale pointers and ReleaseFont restores the shared quota',async()=>{
  const {cpu,des,map,slot,gdi}=await setup();
  des.write16(text,'A'.repeat(25));
  assert.throws(()=>gdi(171,spec,text,144),/名称过长/);
  assert.equal(des.read16(spec),'宋体');
  for(const height of [0,-144,100000]){
    cpu.u32(out,123);
    cpu.u32(spec+56,height);
    assert.equal(slot(map,6,map,out,spec),-6);
    assert.equal(cpu.u32(out),0);
  }
  cpu.u32(out,123);
  cpu.u32(spec+56,144);
  const end=RAM_BASE+cpu.size;
  assert.throws(()=>slot(map,6,map,out,end-71),/内存越界/);
  assert.throws(()=>slot(map,6,map,end-3,spec),/内存越界/);
  assert.equal(cpu.u32(out),123);
  for(let i=0;i<256;i++)assert.equal(slot(map,6,map,out,spec),0);
  const last=cpu.u32(out);
  assert.equal(slot(map,7,map,out,spec),-4);
  assert.equal(cpu.u32(out),last);
  assert.equal(slot(map,9,map,last),0);
  assert.equal(slot(map,7,map,out,spec),0);
});

test('CFbsFont uses the shared browser face and preserves ink overhang for TextWidthInPixels',async t=>{
  const {cpu,des,map,slot,gdi,call}=await setup();
  const ctx={font:'',lang:'',measureText:(s:string)=>{
    assert.equal(s,'甲😀B');
    return {width:37.5,actualBoundingBoxLeft:1,actualBoundingBoxRight:39};
  }};
  canvas(t,class{getContext(){return ctx;}});
  assert.equal(slot(map,6,map,out,spec),0);
  const font=cpu.u32(out),fbs=(n:number,...args:number[])=>call('fbscli.dll',n,...args);
  des.write16(text,'甲😀B');
  assert.equal(fbs(178,font,text),40);
  assert.equal(fbs(222,font,text),40);
  assert.equal(fbs(181,font,text),38);
  assert.equal(gdi(314,font,text),38);
  assert.equal(ctx.lang,'zh-CN');
  assert.match(ctx.font,/^20px /);
  assert.equal(fbs(178,0,text),undefined);
  des.write16(text,'x'.repeat(8193));
  assert.throws(()=>fbs(178,font,text),/测量长度/);
  cpu.u32(copy,123);
  assert.equal(fbs(170,font,copy),0);
  assert.equal(cpu.u32(copy),123);
  for(const code of [32,0x4e2d,0x1f600])assert.equal(fbs(169,font,code),1);
  for(const code of [0,0xd800,0x110000,0xffff])assert.equal(fbs(169,font,code),0);
  assert.equal(fbs(174,copy,font),copy);
  assert.equal(des.read16(copy),'宋体');
  for(const [n,base] of [[171,310],[173,311],[180,315],[183,317]])assert.equal(fbs(n,font),gdi(base,font));
});

test('CFont CharactersJoin uses the visual order of Arabic base characters and fixed joiners',async()=>{
  const {gdi}=await setup();
  for(const [left,right] of [[0x627,0x628],[0x6d2,0x6cc],[0x640,0x628],[0x627,0x200d]])
    assert.equal(gdi(134,left,right),1);
  for(const [left,right] of [[0x628,0x627],[0x640,0x200d],[0x64b,0x628],[65,66],[0x4e2d,0x6587]])
    assert.equal(gdi(134,left,right),0);
});

test('screen number and focus screen agree on the single LCD and reject closed sessions',async()=>{
  const {cpu,call,screen}=await setup();
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  const env=call('cone.dll',182)!;
  assert.equal(ws(469,screen),0);
  assert.equal(ws(470,env+44),0);
  assert.equal(ws(70,spec),0);
  cpu.write(copy,cpu.read(spec,12));
  assert.equal(ws(470,copy),0);
  assert.equal(ws(185,text,spec),text);
  assert.equal(ws(184,text),0);
  assert.equal(ws(469,text),0);
  assert.equal(ws(68,spec),0);
  assert.equal(ws(469,text),undefined);
  assert.equal(ws(470,copy),undefined);
});
