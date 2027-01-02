import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {AknIcons} from '../src/core/symbian/akn-icon';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {mbmFile,mbmRecord} from '../src/core/symbian/mbm';
import {AppUi} from '../src/core/symbian/ui';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const name=RAM_BASE+128,out=name+512,stack=out+64;
async function setup(nowUs=()=>0){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x20000001,name:'test',vendor:'vendor',version:'1',warnings:[],files:[]});
  const fs=new FileServer(cpu,des,drives);
  let heap=RAM_BASE+4096;
  const allocate=(n:number)=>{const addr=heap;heap+=(n+3)&~3;return addr;};
  const released:number[]=[],pushed:number[]=[];
  const free=(addr:number)=>{released.push(addr);};
  const ui=new AppUi(cpu,des,allocate,()=>TRAP_BASE,fs,undefined,free,undefined,undefined,allocate,nowUs);
  const icons=new AknIcons(cpu,des,fs,ui,allocate,free,ptr=>pushed.push(ptr),err=>{throw Error('Leave '+err);});
  const bytes=mbmFile({width:2,height:1,mode:7,stride:4},new Uint8Array([0,248,224,7]))!.encode();
  const save=(path:string)=>{
    des.initBuf16(name,240);des.write16(name,path);
    drives.write(drives.privatePath+path,bytes);
  };
  const call=(n:number,a=0,b=0,c=0,d=0,e=0)=>{
    [a,b,c,d].forEach((v,i)=>cpu.reg(i,v));cpu.reg(13,stack);cpu.u32(stack,e);
    return icons.call(n);
  };
  const resize=(ptr:number,w:number,h:number,mode:number)=>{
    cpu.u32(out,w);cpu.u32(out+4,h);
    return call(21,ptr,out,mode);
  };
  const source=(p:number)=>ui.bitmaps.bitmapSource(p)!;
  return {cpu,des,ui,save,call,resize,source,released,pushed,bytes};
}

test('AknIconUtils loads the alternate icon UID without relaxing ordinary MBM validation',async()=>{
  const {save,call,bytes,source}=await setup();
  bytes[0]=0x73;save('splash.ttb');
  assert.throws(()=>mbmRecord(bytes,0));
  const image=call(10,name,0)!;
  assert.equal(source(image).read(1,0)>>>0,0xff00ff00);
  bytes[4]=0;save('invalid.ttb');
  assert.throws(()=>call(10,name,0),/Leave -20/);
});

test('CreateIconLC cleans up failed loads and pushes both mask slots, including a null mask',async()=>{
  const {cpu,save,call,released,pushed}=await setup();
  save('plane.mbm');
  cpu.u32(out,42);
  assert.throws(()=>call(13,out,out+4,name,0,1),/Leave -6/);
  assert.equal(cpu.u32(out),42);
  assert.equal(released.length,2);
  assert.deepEqual(pushed,[]);
  assert.equal(call(13,out,out+4,name,0,-1),0);
  assert.deepEqual(pushed,[cpu.u32(out),0]);
  assert.equal(cpu.u32(out+4),0);
});

test('AknIconUtils resizes paired planes together and resamples the original when enlarged again',async()=>{
  const {cpu,save,call,resize,source}=await setup();
  save('pair.mbm');
  assert.equal(call(11,out,out+4,name,0,0),0);
  const image=cpu.u32(out),mask=cpu.u32(out+4);
  assert.equal(resize(image,4,4,0),0);
  for(const ptr of [image,mask]){
    assert.equal(source(ptr).read(2,0)>>>0,0xffffffff);
    assert.equal(source(ptr).read(2,1)>>>0,0xff00ff00);
  }
  assert.equal(resize(mask,1,1,2),0);
  assert.equal(resize(image,8,0x7fffffff,1),0);
  assert.equal(source(image).height,4);
  assert.equal(source(mask).read(7,2)>>>0,0xff00ff00);
  assert.equal(resize(image,2,2,3),0);
  assert.equal(source(image).read(0,0)>>>0,0xffff0000);
  assert.equal(source(image).read(1,0)>>>0,0xff00ff00);
  assert.equal(call(19,image,out),0);
  assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[2,1]);
  assert.equal(resize(image,10240,10240,2),-40);
  assert.equal(resize(image,12,-1,2),-6);
  assert.equal(source(image).width,2);
  assert.equal(source(mask).width,2);
});

test('Logical MIF IDs and the Avkon resource path do not imply runtime vector rasterization',async()=>{
  const {cpu,des,save,call}=await setup();
  assert.equal(des.read16(call(17)!),String.raw`Z:\Resource\Apps\avkon2.mbm`);
  save('mixed.MiF');
  assert.equal(call(22,name),1);
  cpu.u32(out,4);cpu.u32(out+4,5);
  assert.equal(call(20,name,out,out+4),0);
  assert.deepEqual([cpu.u32(out),cpu.u32(out+4)],[16388,16389]);
  assert.throws(()=>call(10,name,16388),/Leave -5/);
});

test('Avkon treats all applications as layout aware even after a legacy setter call',async()=>{
  const {ui}=await setup();
  const call=(ordinal:number,value=0)=>ui.call({library:'avkon.dll',identity:'avkon.dll',ordinal},name,value);
  assert.equal(call(2999),undefined);
  assert.equal(call(218),name);
  for(const value of [0,1]){
    assert.equal(call(210,value),0);
    assert.equal(call(2999),1);
  }
});

test('Avkon updates the task list flag of its own window group without taking away focus',async()=>{
  const {ui}=await setup();
  const call=(library:string,ordinal:number,ptr:number,value=0)=>ui.call({library,identity:library,ordinal},ptr,value);
  ui.applicationUid=0x20000121;
  call('avkon.dll',218,name);
  const session=call('cone.dll',182,0)!+44;
  const previous=ui.foreground;
  for(const hidden of [1,0]){
    assert.equal(call('avkon.dll',2933,name,hidden),0);
    const info=ui.groupName(session,1,ui.applicationUid)!;
    assert.equal(call('apgrfx.dll',64,info),hidden);
    assert.equal(call('apgrfx.dll',197,info),ui.applicationUid);
    assert.equal(ui.foreground,previous);
  }
});

test('CAknAppUiBase and CAknSgcClient share the window fade state',async()=>{
  const {ui}=await setup();
  const app=(ordinal:number,ptr=name,value=0)=>ui.call({library:'avkon.dll',identity:'avkon.dll',ordinal},ptr,value);
  app(218);
  assert.equal(app(216,name,1),0);
  assert.equal(app(329),1);
  assert.equal(app(3001),1);
  const group=ui.call({library:'cone.dll',identity:'cone.dll',ordinal:182},0,0)!+56;
  const ws=(ordinal:number,value=0)=>ui.call({library:'ws32.dll',identity:'ws32.dll',ordinal},group,value);
  assert.equal(ws(106),1);
  assert.equal(ws(206,1),0);
  assert.equal(ws(106),0);
  assert.equal(app(330,0),0);
  assert.equal(app(3001),0);
});

test('CONE observer and control context bases leave the derived vtable in guest hands',async()=>{
  const {cpu,ui}=await setup();
  cpu.u32(out,42);
  assert.equal(ui.call({library:'eikcore.dll',identity:'eikcore.dll',ordinal:541},out,0),out);
  for(const ordinal of [640,643,644,645,648,649,652,657]){
    assert.equal(ui.call({library:'cone.dll',identity:'cone.dll',ordinal},out,0),out);
    assert.equal(cpu.u32(out),42);
  }
});

test('CONE control contexts are borrowed per control and copied by address',async()=>{
  const {cpu,ui}=await setup();
  const call=(ordinal:number,a:number,b=0)=>ui.call({library:'cone.dll',identity:'cone.dll',ordinal},a,b);
  const child=name+128;
  call(64,name);call(64,child);
  assert.equal(call(34,name,out),0);
  assert.equal(call(49,child,name),0);
  assert.equal(cpu.u32(child+16),out);
  assert.equal(call(34,name,0),0);
  assert.equal(call(261,child),out);
  assert.equal(call(261,name),0);
});

test('RWindowGroup accepts a live RWsSession copied by value and rejects stale handles',async()=>{
  const {cpu,ui}=await setup();
  const ws=(ordinal:number,a:number,b=0)=>ui.call({library:'ws32.dll',identity:'ws32.dll',ordinal},a,b);
  const copy=name+24,group=copy+24,sprite=group+16;
  ws(76,name);ws(70,name);
  cpu.write(copy,cpu.read(name,12));
  ws(158,group,copy);
  assert.equal(ws(156,group,4),0);
  assert.ok(ws(389,group));
  ws(371,sprite);
  assert.equal(ws(165,sprite),0);
  ws(370,sprite,copy);
  assert.equal(cpu.u32(sprite),name);
  assert.equal(cpu.u32(sprite+4),0);
  ws(224,group);ws(68,name);
  ws(158,group,copy);
  assert.equal(ws(156,group,4),-8);
});

test('TRgb static constructors return opaque grayscale, indexed and true-colour samples',async()=>{
  const {ui}=await setup();
  const rgb=(ordinal:number,v:number)=>ui.call({library:'gdi.dll',identity:'gdi.dll',ordinal},v,0);
  for(const [n,input,output] of [[121,2,0xffffffff],[122,2,0xffaaaaaa],[123,7,0xff777777],
    [125,5,0xffff0000],[126,0xfa2,0xffffaa22],[127,0x17f,0xff7f7f7f],
    [129,0x123456,0xff123456],[130,255,0xffffffff],[133,0x99f0af0f,0xfff0af0f]]){
    assert.equal(rgb(n,input),output);
  }
});

async function sprite(){
  let time=0;
  const {cpu,ui}=await setup(()=>time);
  const session=ui.call({library:'cone.dll',identity:'cone.dll',ordinal:182},0,0)!+44;
  const group=session+12,image=name+32,mask=image+32,member=mask+32;
  const ws=(ordinal:number,b=0,c=0,d=0)=>{
    cpu.reg(2,c);cpu.reg(3,d);
    return ui.call({library:'ws32.dll',identity:'ws32.dll',ordinal},name,b);
  };
  const fbs=(ptr:number,n:number)=>{cpu.reg(0,ptr);return ui.bitmaps.call('fbscli.dll',n);};
  fbs(image,31);fbs(mask,31);
  const bitmap=ui.bitmaps.createSurface(image,2,1,7),alpha=ui.bitmaps.createSurface(mask,2,1,4);
  if(typeof bitmap==='number'||typeof alpha==='number')assert.fail();
  bitmap.write(0,0,0xffff0000);bitmap.write(1,0,0xff00ff00);
  alpha.write(0,0,0xffffffff);alpha.write(1,0,0xff000000);
  cpu.u32(out,5);cpu.u32(out+4,2);
  [image,mask,0,32,1,1,10000].forEach((v,i)=>cpu.u32(member+4*i,v));
  ws(370,session);
  assert.equal(ws(369,group,out),0);
  assert.equal(ws(166),-6);
  assert.equal(ws(162,member),0);
  const sample=(x:number,y:number)=>{
    const frame=ui.snapshot(1,{notice:false});
    if(!frame)return;
    const p=(y*frame.width+x)*4;
    return frame.rgba[p]*65536+frame.rgba[p+1]*256+frame.rgba[p+2];
  };
  return {ws,fbs,cpu,image,mask,member,sample,bitmap,setTime:(v:number)=>{time=v;}};
}

test('Floating sprite keeps its FBS handles, moves without trails and clears on Close',async()=>{
  const {cpu,ws,fbs,image,mask,member,sample,bitmap}=await sprite();
  assert.equal(ws(166),0);
  assert.equal(sample(6,3),0xff0000);
  assert.equal(sample(6,3),undefined);
  assert.equal(ws(163,0),0);
  assert.equal(sample(7,3),0xffffff);
  assert.equal(ws(164,1,member),-6);
  cpu.u32(member+4,0);
  assert.equal(ws(164,0,member),0);
  assert.equal(sample(7,3),0x00ff00);
  fbs(image,34);fbs(mask,34);
  bitmap.write(0,0,0xff0000ff);
  ws(163,0);
  assert.equal(sample(6,3),0x0000ff);
  cpu.u32(out,2);
  assert.equal(ws(368,out),0);
  assert.equal(sample(6,3),0xffffff);
  ws(163,0);
  assert.equal(sample(3,3),0x0000ff);
  assert.equal(ws(165),0);
  assert.equal(sample(3,3),0xffffff);
  assert.equal(sample(3,3),undefined);
});

test('Window sprite advances through an invisible member on the virtual clock',async()=>{
  const {cpu,ws,member,sample,setTime}=await sprite();
  cpu.u32(member,0);
  assert.equal(ws(162,member),0);
  assert.equal(ws(166),0);
  assert.equal(sample(6,3),0xff0000);
  setTime(9999);
  assert.equal(sample(6,3),undefined);
  setTime(10000);
  assert.equal(sample(6,3),0xffffff);
  setTime(20000);
  assert.equal(sample(6,3),0xff0000);
});
