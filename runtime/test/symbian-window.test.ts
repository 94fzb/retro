import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import type {LibraryCall} from '../src/core/symbian/linker';
import {AppUi} from '../src/core/symbian/ui';
import {SystemPanel} from '../src/core/symbian/system-panel';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const owner=RAM_BASE+0x100,child=owner+128,table=child+128;
const out=table+256,stack=out+32,text=stack+32;

async function setup(resources?:Uint8Array){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x20000001,name:'test',vendor:'vendor',version:'1',warnings:[],files:[]});
  const traps:LibraryCall[]=[];
  let heap=RAM_BASE+0x10000;
  const allocate=(size:number)=>{const addr=heap;heap+=size;return addr;};
  const virtual=(library:string,ordinal:number)=>TRAP_BASE+4*(traps.push({library,identity:library,ordinal})-1);
  const freed:number[]=[];
  const ui=new AppUi(cpu,des,allocate,virtual,new FileServer(cpu,des,drives),resources,p=>freed.push(p));
  function call(library:string,ordinal:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return ui.call({library,identity:library,ordinal});
  }
  function put(address:number,...values:number[]){
    values.forEach((v,i)=>cpu.u32(address+4*i,v));
    return address;
  }
  const words=(address:number,n:number)=>Array.from({length:n},(_,i)=>cpu.u32(address+i*4)|0);
  const cone=(n:number,...args:number[])=>call('cone.dll',n,...args);
  cpu.reg(13,stack);
  cone(64,owner);cone(65,child);
  assert.equal(cone(25,owner),0);
  const gc=cone(287,owner)!;
  function draw(slot:number,...args:number[]){
    const trap=cpu.u32(cpu.u32(gc)+4*slot);
    const {library,ordinal}=traps[(trap-TRAP_BASE)/4];
    return call(library,ordinal,gc,...args);
  }
  function snapshot(){
    const {rgba,width}=ui.display.snapshot()!;
    const pixels=new DataView(rgba.buffer,rgba.byteOffset,rgba.byteLength);
    return (x:number,y:number)=>pixels.getUint32(4*(y*width+x))>>>8;
  }
  return {cpu,call,cone,ui,des,put,words,draw,snapshot,traps,freed,drives};
}

test('WSERV key clicks are scoped to groups and screen mode zero matches DisplayMode',async()=>{
  const {call,cone,cpu,put}=await setup();
  const env=cone(182)!,screen=cpu.u32(env+72);
  assert.equal(call('ws32.dll',140,env+56,1),0);
  assert.equal(call('ws32.dll',140,env+56,0),0);
  assert.equal(call('ws32.dll',140,screen,1),undefined);
  assert.equal(call('ws32.dll',503,screen,put(out,0)),call('ws32.dll',392,screen));
  assert.equal(call('ws32.dll',503,screen,put(out,1)),undefined);
});

test('active direct screen drawing survives both invalidation calls until cancelled',async()=>{
  const {cpu,call,put,snapshot}=await setup();
  const session=text+200,group=session+32,win=group+32,screen=win+32,observer=screen+32;
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  ws(76,session);ws(70,session);ws(158,group,session);ws(157,group,42,1);
  ws(278,win,session);ws(275,win,group,3);ws(269,win,0xffffffff);ws(107,win);ws(81,win,1);
  const dsa=ws(233,session,screen,win,observer)!;
  assert.equal(ws(234,dsa),0);
  const gc=cpu.u32(dsa+28);
  assert.equal(call('CFbsBitGc',18,gc,put(out,0xffff0000)),0);
  assert.equal(call('CFbsBitGc',54,gc),0);
  assert.equal(ws(263,win,put(out,0,0,4,4)),0);
  assert.equal(ws(264,win),0);
  assert.equal(snapshot()(0,0),0xff0000);
  assert.equal(ws(236,dsa+52),0);
  assert.equal(ws(263,win,out),0);
  assert.equal(snapshot()(0,0),0xffffff);
  assert.equal(snapshot()(5,5),0xff0000);
});

test('Avkon key sound sessions preserve independent context stacks and foreground locking',async()=>{
  const {call,freed}=await setup();
  const akn=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  const env=akn(3002)!,other=akn(1146)!;
  assert.equal(akn(3002),env);
  assert.notEqual(other,env);
  assert.equal(akn(1141,env,1),0);
  assert.equal(akn(1141,other,2),0);
  assert.equal(akn(1140,env),0);
  assert.equal(akn(1143,other),0);
  assert.equal(akn(4198,other),1);
  assert.equal(akn(1142,env),0);
  assert.equal(akn(1143,other),0);
  assert.equal(akn(4198,env),2);
  assert.equal(akn(1139,other),0);
  assert.equal(akn(4198,other),0);
  assert.equal(akn(1150,other),other);
  assert.equal(akn(1143,other),undefined);
  assert.deepEqual(freed,[other]);
  assert.equal(akn(1143,env),0);
  assert.equal(akn(4198,env),1);
});

test('synthetic keypad scans require a live copy of the foreground application WS session',async()=>{
  const {ui,call,cone,cpu}=await setup();
  const session=cone(182)!+44,copy=text+64,other=copy+32;
  assert.equal(ui.rawKeyReceiver(session),undefined);
  call('avkon.dll',218,owner);
  assert.equal(ui.rawKeyReceiver(copy),undefined);
  call('ws32.dll',76,other);call('ws32.dll',70,other);
  assert.equal(ui.rawKeyReceiver(other),undefined);
  cpu.write(copy,cpu.read(session,12));
  const allowed=ui.rawKeyReceiver(copy)!;
  cpu.fill(copy,0,12); // The caller has already unwound its stack.
  assert.equal(allowed(),true);
  ui.foreground=false;
  assert.equal(allowed(),false);
  ui.foreground=true;
  cpu.u32(session+8,0);
  assert.equal(allowed(),false);
  assert.equal(ui.rawKeyReceiver(session),undefined);
});

test('TApaTaskList exposes only the active guest and reflects the virtual focus group',async()=>{
  const {ui,call,cone,words}=await setup();
  const session=cone(182)!+44;
  ui.applicationUid=0xf1234567;
  for(const ctor of [17,18]){
    assert.equal(call('apgrfx.dll',ctor,text,session),text);
    assert.equal(call('apgrfx.dll',13,out,text,1),out);
    assert.deepEqual(words(out,2),[session,0]);
    assert.equal(call('apgrfx.dll',13,out,text,ui.applicationUid),out);
    assert.deepEqual(words(out,2),[session,1]);
  }
  for(const n of [115,117]){
    assert.equal(call('apgrfx.dll',n,out),0);
    assert.equal(call('ws32.dll',32,session),Number(n===117));
    assert.equal(call('ws32.dll',106,session+12),Number(n===115));
  }
  assert.equal(call('ws32.dll',32,0),undefined);
  const other=text+64;
  call('ws32.dll',76,other);
  assert.equal(call('ws32.dll',70,other),0);
  assert.equal(call('apgrfx.dll',17,text,other),text);
  assert.equal(call('apgrfx.dll',13,out,text,ui.applicationUid),out);
  assert.deepEqual(words(out,2),[other,1]);
  assert.equal(call('apgrfx.dll',115,out),0);
  assert.equal(ui.foreground,false);
  assert.equal(call('apgrfx.dll',121,out,2),0);
  assert.equal(ui.ownsTask(out),false);
  assert.equal(call('apgrfx.dll',117,out),undefined);
  assert.equal(ui.foreground,false);
  assert.equal(call('apgrfx.dll',121,out,1),0);
  assert.equal(ui.ownsTask(out),true);
  assert.equal(call('apgrfx.dll',112,out,1,text),-5);
  assert.equal(call('apgrfx.dll',117,out),0);
  assert.equal(call('ws32.dll',68,other),0);
  assert.equal(ui.ownsTask(out),false);
  assert.equal(call('apgrfx.dll',112,out,1,text),-1);
  assert.equal(call('apgrfx.dll',13,out,text,ui.applicationUid),undefined);
  assert.equal(call('apgrfx.dll',115,out),undefined);
  assert.equal(call('ws32.dll',32,session),1);
});

test('CCoeControl lazily creates one empty component array per owner and releases it on destruction',async()=>{
  const {cone,words,freed}=await setup();
  assert.equal(cone(715,child),0);
  assert.equal(cone(607,child),undefined);
  assert.equal(cone(616,child),undefined);
  assert.equal(cone(265,child,0),0);
  assert.equal(cone(592,child),0);
  const array=cone(607,child)!;
  assert.ok(array>0);
  assert.deepEqual(words(array,2),[0,child]);
  assert.equal(cone(592,child),0);
  assert.equal(cone(616,child),array);
  assert.equal(cone(715,child),1);
  assert.equal(cone(272,child),0);
  assert.equal(cone(265,child,0),undefined);
  assert.equal(cone(715,owner),0);
  assert.equal(cone(67,child),child);
  assert.equal(cone(607,child),undefined);
  assert.equal(freed.filter(p=>p===array).length,1);
});

test('Avkon filters simultaneous keypresses by default and allows chords at the request of the active UI',async()=>{
  const {ui,call}=await setup();
  const mode=(value:number,app=owner)=>call('avkon.dll',2927,app,value);
  const left={key:'ArrowLeft',down:true} as const,fire={key:'Enter',down:true} as const;
  const up={...left,down:false},release={...fire,down:false};
  assert.equal(mode(1),undefined);
  call('avkon.dll',218,owner);
  assert.equal(mode(1,child),undefined);
  assert.equal(mode(2),undefined);
  assert.deepEqual(ui.filterKeys([left,fire,release]),[left]);
  assert.deepEqual(ui.filterKeys([left,up,fire,release]),[left,up,fire,release]);
  assert.equal(mode(1),0); // ENoKeyBlock
  assert.deepEqual(ui.filterKeys([left,fire]),[left,fire]);
  assert.equal(mode(0),0); // Switching back must not lose a pending release.
  assert.deepEqual(ui.filterKeys([up,left,release]),[up,release]);
  assert.deepEqual(ui.filterKeys([left,up]),[left,up]);
});

test('CONE and Apparc observer base constructors leave the complete object to the guest',async()=>{
  const {call,put,words}=await setup();
  put(out,11,22,33);
  for(const n of [655,656,660,661,662,663,664])assert.equal(call('cone.dll',n,out),out);
  assert.equal(call('apparc.dll',300,out),out);
  assert.equal(call('apparc.dll',303,out+4),out+4);
  assert.deepEqual(words(out,3),[11,22,33]);
});

test('CDirectScreenBitmap presents word-aligned RGB565 guest buffers and clips incremental updates',async()=>{
  const {cpu,call,put,words,snapshot,traps,freed}=await setup();
  assert.equal(call('scdv.dll',43,1),undefined);
  const bitmap=call('scdv.dll',7)!;
  const virtual=(slot:number,...args:number[])=>{
    const trap=cpu.u32(cpu.u32(bitmap)+slot*4);
    const {library,ordinal}=traps[(trap-TRAP_BASE)/4];
    return call(library,ordinal,bitmap,...args);
  };
  assert.equal(virtual(3,put(text,1,0,5,3),2),-6);
  assert.equal(virtual(3,put(text,0,0,320,240),0),-6);
  assert.equal(virtual(3,put(text,2,5,6,8),2),0);
  assert.equal(virtual(3,text,2),-11);
  cpu.u32(out+28,123);
  assert.equal(virtual(4,out),0);
  const buffer=cpu.u32(out+4);
  assert.ok(buffer);
  assert.deepEqual(words(out,8),[7,buffer,4,3,8,4,0,123]);
  cpu.u16(buffer,0xf800);
  cpu.u16(buffer+10,0x07e0);
  put(stack,0x80000001,7);
  assert.equal(virtual(5,stack),0);
  assert.deepEqual(words(stack,2),[0,5]);
  assert.equal(snapshot()(2,5),0xff0000);
  assert.equal(snapshot()(3,6),0x00ff00);
  cpu.u16(buffer,0);cpu.u16(buffer+10,0x001f);
  assert.equal(virtual(6,put(text,3,6,4,7),stack),0);
  assert.equal(snapshot()(2,5),0xff0000);
  assert.equal(snapshot()(3,6),0x0000ff);
  assert.throws(()=>virtual(6,put(text,1,1,3,3),stack),/范围/);
  assert.equal(virtual(7),0);
  assert.equal(virtual(4,out),undefined);
  assert.equal(virtual(1),0);
  assert.deepEqual(freed.slice(-2),[buffer,bitmap]);
});

test('Eikon busy messages honor descriptor delays, cancellation and missing resources',async()=>{
  const {cpu,ui,des,cone}=await setup();
  const env=cone(182)!,panel=new SystemPanel();
  cpu.reg(0,env);cpu.reg(1,text);cpu.reg(2,123);
  des.initBuf16(text,32);des.write16(text,'读取中');
  assert.equal(ui.busyMessage(271,panel,10),0);
  assert.equal(panel.overlay(132),false);
  assert.equal(panel.overlay(133),'busy');
  assert.equal(ui.busyMessage(197,panel,135),0);
  assert.equal(panel.overlay(135),false);
  assert.equal(ui.busyMessage(272,panel,135),-1);
  assert.equal(ui.busyMessage(268,panel,150),0);
  assert.equal(panel.overlay(1000150),'busy');
  cpu.reg(0,0);
  assert.equal(ui.busyMessage(197,panel,1000150),undefined);
});

test('component visibility propagates only on transitions through the current virtual component list',async()=>{
  const {ui,cone,put}=await setup();
  put(owner,table);put(table+29*4,10,11);put(child,table);put(table+4*4,12);
  const calls:number[]=[];
  const invoke=async(fn:number,address:number,arg:number)=>{
    calls.push(fn);
    if(fn===10)return 1;
    if(fn===11){assert.equal(arg,0);return child;}
    assert.equal(fn,12);
    assert.equal(address,child);
    return cone(11,address,arg)!;
  };
  cone(54,owner,1);
  await ui.makeVisible(owner,false,invoke);
  assert.equal(cone(290,child),0);
  await ui.makeVisible(owner,false,invoke);
  cone(54,owner,0);
  await ui.makeVisible(owner,true,invoke);
  assert.equal(cone(290,owner),1);
  assert.equal(cone(290,child),0);
  assert.deepEqual(calls,[10,11,12]);
});

test('CCoeControl activates the standard GC on an owned or shared window',async()=>{
  const {cone,draw}=await setup();
  assert.equal(cone(252,child),undefined);
  assert.equal(cone(252,owner),0);
  assert.equal(draw(69),0);
  cone(39,child,owner);
  assert.equal(cone(252,child),0);
  assert.equal(cone(256,child),0);
});

test('an application receives its initial focus once, followed by ordered task transitions',async()=>{
  const {cpu,ui,call,put,cone}=await setup(),events:number[]=[];
  const invoke=async(fn:number,obj:number,value:number)=>{
    assert.equal(fn,81);assert.equal(obj,owner);events.push(value);
    return 0;
  };
  const scheduler=new ActiveScheduler(cpu,invoke);
  const notify=()=>ui.scheduleForeground(scheduler,invoke);
  notify(); // no AppUi yet
  call('avkon.dll',218,owner);
  put(owner,table);put(table+8*4,81);
  notify();notify();
  assert.deepEqual(events,[]);
  await scheduler.runSlice(8,0);
  assert.deepEqual(events,[1]);
  call('apgrfx.dll',123,text,cone(182)!+44);
  call('apgrfx.dll',121,text,1);
  for(const n of [117,115,115,117,117]){
    call('apgrfx.dll',n,text);notify();
  }
  await scheduler.runSlice(8,0);
  assert.deepEqual(events,[1,0,1]);
});

test('window compute mode freezes, lowers, or follows guest process priority on focus changes',async()=>{
  const {ui,cone,call}=await setup();
  const session=cone(182)!+44;
  const compute=(mode:number)=>call('ws32.dll',5,session,mode);
  const focus=(active:boolean)=>call('apgrfx.dll',active?117:115,text);
  assert.equal(call('apgrfx.dll',123,text,session),text);
  assert.equal(call('apgrfx.dll',121,text,1),0);
  assert.equal(ui.processPriority,350);
  assert.equal(compute(0),0);
  focus(false);
  assert.equal(ui.foreground,false);
  assert.equal(ui.processPriority,350);
  assert.equal(compute(2),0);
  assert.equal(ui.processPriority,250);
  focus(true);
  assert.equal(ui.processPriority,350);
  assert.equal(compute(1),0);
  assert.equal(ui.processPriority,250);
  focus(false);focus(true);
  assert.equal(ui.processPriority,250);
  assert.equal(compute(3),undefined);
  assert.equal(call('ws32.dll',5,text,2),undefined);
  assert.equal(ui.processPriority,250);
});

test('WSERV respects group and window handle types and returns the actual screen device',async()=>{
  const {cpu,call,cone,draw}=await setup();
  const env=cone(182)!,group=env+56,window=cone(279,owner)!;
  assert.equal(draw(3),cpu.u32(env+72));
  assert.equal(call('CGraphicsDevice',3,draw(3)!),7);
  for(const n of [151,153]){
    assert.equal(call('ws32.dll',n,group),0);
    assert.equal(call('ws32.dll',n,window),undefined);
  }
  for(const n of [216,217,218,219,220,221,222,223,485,486]){
    assert.equal(call('ws32.dll',n,group),0);
    assert.equal(call('ws32.dll',n,window),0);
    assert.equal(call('ws32.dll',n,text),undefined);
  }
  assert.equal(call('ws32.dll',221,group,0xffffffff,2),0);
  assert.equal(call('ws32.dll',221,group,0xffffffff,3),-6);
  for(const n of [91,92,96,99]){
    assert.equal(call('ws32.dll',n,window,1),n===99?7:0);
    assert.equal(call('ws32.dll',n,group,1),undefined);
  }
});

test('CONE EnableDragEvents clears only the shared window drag filter',async()=>{
  const {ui,cone,call}=await setup();
  assert.equal(cone(32,child),undefined);
  cone(39,child,owner);
  const window=cone(279,owner)!;
  assert.equal(ui.pointerFilter(window),6);
  assert.equal(cone(32,child),0);
  assert.equal(ui.pointerFilter(window),2);
  assert.equal(call('ws32.dll',88,window,5,5),0);
  assert.equal(ui.pointerFilter(window),7);
  assert.equal(cone(32,owner),0);
  assert.equal(ui.pointerFilter(window),3);
});

test('TResourceReader reads signed words and borrowed aligned LTEXT without crossing a record',async()=>{
  const {call,des,put,words}=await setup();
  const read=(n:number,...args:number[])=>call('bafl.dll',n,...args);
  // Little-endian -2, followed by one UTF-16 character with alignment byte.
  put(text,6,0xab01fffe,0x4e2d);
  assert.equal(read(168,out,text),0);
  assert.equal(read(165,out),-2);
  assert.equal(read(156,out+8,out),out+8);
  assert.equal(des.read16(out+8),'中');
  assert.equal(read(160,out),text+10);
  assert.throws(()=>read(165,out),/越界/);
  assert.throws(()=>read(162,out,7),/越界/);
  assert.equal(words(out+4,1)[0],text+10);
  read(162,out,6);
  assert.equal(read(152,out),65534);
  put(text+4,0x0001fffe);
  assert.throws(()=>read(156,out+8,out),/对齐/);
});

test('TResourceReader owns copies of 8 and 16 bit LTEXT, consuming only complete fields',async()=>{
  const {cpu,call,des}=await setup();
  const read=(n:number,...args:number[])=>call('bafl.dll',n,out,...args);
  cpu.u32(text,9);
  cpu.write(text+4,Uint8Array.of(1,0xab,0x2d,0x4e,2,65,66,0,0));
  assert.equal(read(168,text),0);
  const wide=read(157)!;
  assert.equal(read(160),text+8);
  const bytes=read(154)!;
  assert.equal(read(160),text+11);
  assert.equal(read(157),0);
  assert.equal(read(160),text+12);
  assert.equal(read(154),0);
  assert.equal(read(160),text+13);
  cpu.fill(text+4,0,9);
  assert.equal(des.read16(wide),'中');
  assert.equal(cpu.u32(bytes),2);
  assert.deepEqual([...cpu.read(bytes+4,2)],[65,66]);
  cpu.u32(text+4,9);
  read(168,text);
  assert.throws(()=>read(157),/对齐/);
  assert.equal(read(160),text+4);
  assert.throws(()=>read(154),/越界/);
  assert.equal(read(160),text+4);
});

test('CAknTitlePane copies resource text and only advances the reader after both bitmap IDs',async()=>{
  const {cpu,call,des,freed}=await setup();
  call('avkon.dll',218,owner);
  const pane=call('avkon.dll',2919,owner)!;
  const title=call('eikcoctl.dll',1376,pane,0x100059bc)!;
  const read=(...bytes:number[])=>{
    cpu.u32(text,bytes.length);
    cpu.write(text+4,Uint8Array.from(bytes));
    call('bafl.dll',168,out,text);
    return call('avkon.dll',351,title,out);
  };
  // One aligned character, an empty filename, -1/-1 and an unrelated byte.
  assert.equal(read(1,0xab,0x87,0x65,0,255,255,255,255,42),0);
  assert.equal(call('bafl.dll',167,out),42);
  const owned=cpu.u32(title+84);
  assert.throws(()=>read(1,0xab,65,0,0,255,255,255),/越界/);
  assert.equal(cpu.u32(out+4),text+4);
  assert.throws(()=>read(1,0,65,0,0,255,255,255,255),/对齐/);
  // A real bitmap requires a picture loader, not an empty title.
  assert.equal(read(0,1,65,0,0,0,255,255),undefined);
  assert.equal(cpu.u32(out+4),text+4);
  assert.equal(cpu.u32(title+84),owned);
  assert.equal(des.read16(owned),'文');
  assert.equal(read(0,0,255,255,255,255),0);
  assert.equal(des.read16(cpu.u32(title+84)),des.read16(cpu.u32(title+88)));
  assert.ok(freed.includes(owned));
});

test('CWsScreenDevice deleting destructor releases the owned screen but preserves the system display',async()=>{
  const {call,words,freed}=await setup();
  const env=call('cone.dll',182)!;
  assert.equal(call('ws32.dll',185,text,env+44),text);
  assert.equal(call('ws32.dll',184,text),0);
  assert.equal(call('CGraphicsDevice',1,text),0);
  assert.ok(freed.includes(text));
  assert.equal(call('CGraphicsDevice',1,text),undefined);
  const [system]=words(env+72,1);
  assert.equal(call('CGraphicsDevice',1,system),undefined);
  assert.equal(call('ws32.dll',392,system),7);
});

test('TRgb::Difference sums signed-channel distances independently of alpha',async()=>{
  const {call,put}=await setup();
  put(out,0xff0020ff,0x00ff1000);
  assert.equal(call('gdi.dll',211,out,out+4),526);
  assert.equal(call('gdi.dll',211,out+4,out),526);
  put(out,0xff123456,0x00123456);
  assert.equal(call('gdi.dll',211,out,out+4),0);
});

test('CFbsBitmap::Save caches edited pixels in the private volume and Load restores them after a restart',async()=>{
  const {call,des,put,words,drives}=await setup();
  const bitmap=text+528;
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,bitmap,...args);
  des.initBuf16(text,256);des.write16(text,'cache.mbm');
  assert.equal(fbs(31),bitmap);
  assert.equal(fbs(24,text),-8);
  assert.equal(fbs(26,put(out,1,1),7),0);
  const pixels=fbs(108)!;
  put(pixels,0x07e0);
  assert.equal(fbs(24,text),0);
  put(pixels,0xf800);
  assert.equal(fbs(24,text),0);
  put(pixels,0);
  assert.deepEqual(drives.list(drives.privatePath),['cache.mbm']);
  const restored=await setup();
  restored.drives.restore(drives.snapshot());
  restored.des.initBuf16(text,256);restored.des.write16(text,'CACHE.MBM');
  assert.equal(restored.call('fbscli.dll',31,bitmap),bitmap);
  assert.equal(restored.call('fbscli.dll',22,bitmap,text,0),0);
  assert.equal(restored.call('fbscli.dll',109,bitmap),7);
  assert.deepEqual(restored.words(restored.call('fbscli.dll',108,bitmap)!,1),[0xf800]);
  assert.deepEqual(words(pixels,1),[0]);
});

test('CreateIconL loads a packaged bitmap and optional mask, returning an owning CGulIcon',async()=>{
  const {call,cone,put,words,des,traps,freed}=await setup();
  const env=cone(182)!,source=text+528;
  const create=(id:number,maskId:number)=>call('eikcore.dll',190,env,text,id,maskId)!;
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,...args);
  const icon=(n:number,...args:number[])=>call('egul.dll',n,...args);
  des.initBuf16(text,256);des.write16(text,'icon.mbm');
  assert.equal(create(0,-1),-1);
  fbs(31,source);
  fbs(26,source,put(out,1,1),7);
  put(fbs(108,source)!,0x7e0);
  assert.equal(fbs(24,source,text),0);
  const item=create(0,0);
  assert.ok(item>0);
  const bitmap=icon(145,item)!,mask=icon(144,item)!;
  assert.notEqual(bitmap,mask);
  assert.equal(icon(143,item),0);
  for(const part of [bitmap,mask])assert.equal(words(fbs(108,part)!,1)[0],0x7e0);
  const table=words(item,1)[0];
  const deleting=traps[((words(table+4,1)[0]>>>0)-TRAP_BASE)/4];
  assert.equal(call(deleting.library,deleting.ordinal,item),0);
  for(const p of [bitmap,mask,item])assert.equal(freed.filter(q=>p===q).length,1);
  assert.equal(icon(145,item),undefined);
  const plain=create(0,-1);
  assert.equal(icon(144,plain),0);
  const external=icon(145,plain)!;
  assert.equal(icon(94,plain,1),0);
  assert.equal(icon(100,plain),0);
  assert.equal(fbs(109,external),7);
  const released=freed.length;
  assert.equal(create(0,1),-6);
  assert.equal(freed.length-released,2);
  const raw=call('eikcore.dll',198,env,text,0)!;
  assert.equal(fbs(109,raw),7);

  const image=source+64;
  const picture=(n:number,...args:number[])=>call('eikcoctl.dll',n,image,...args);
  assert.equal(picture(1110),image);
  assert.equal(picture(1105,text,0,0),0);
  const pair=[picture(1497)!,picture(1496)!];
  assert.notEqual(pair[0],pair[1]);
  for(const [id,maskId] of [[0,1],[1,-1]]){
    assert.equal(picture(1105,text,id,maskId),-6);
    assert.deepEqual([picture(1497),picture(1496)],pair);
    for(const part of pair){
      assert.equal(freed.includes(part),false);
      assert.equal(words(fbs(108,part)!,1)[0],0x7e0);
    }
  }
  assert.equal(picture(1105,text,0,-1),0);
  assert.equal(picture(1496),0);
  const replacement=picture(1497)!;
  assert.equal(fbs(109,replacement),7);
  picture(1112);
  for(const p of [...pair,replacement])assert.equal(freed.filter(q=>q===p).length,1);
});

test('CAknEnumeratedItemBase stores a signed integer and borrowed pointer in the guest object',async()=>{
  const {call,words,put,traps,freed}=await setup();
  const item=text+64,second=item+16;
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  put(item+12,1234);
  assert.equal(avkon(1805,item,-1,text),item);
  const [vt]=words(item,1);
  assert.ok(vt);
  assert.deepEqual(words(item+4,3),[-1,text,1234]);
  assert.equal(avkon(3200,item)!|0,-1);
  assert.equal(avkon(3201,item),text);
  assert.equal(avkon(1803,item,71),0);
  assert.equal(avkon(1804,item,0),0);
  assert.deepEqual([avkon(3200,item),avkon(3201,item)],[71,0]);
  assert.equal(avkon(1806,second,1,text),second);
  assert.equal(avkon(1809,second),second);
  const destructors=words(vt,2).map(p=>traps[((p>>>0)-TRAP_BASE)/4]);
  assert.deepEqual(destructors.map(t=>t.ordinal),[1808,1807]);
  assert.equal(call(destructors[0].library,destructors[0].ordinal,item),item);
  assert.deepEqual(freed,[]);
  avkon(1805,item,1,text);
  call(destructors[1].library,destructors[1].ordinal,item);
  assert.deepEqual(freed,[item]);
});

test('CAknAppUi owns an empty, stable full-screen indicator container',async()=>{
  const {call,cone}=await setup();
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  const app=text,uid=0x100059be;
  assert.equal(avkon(217,app),app);
  const pane=avkon(2919,app)!;
  assert.ok(pane);
  assert.equal(avkon(2919,child),undefined);
  assert.equal(call('eikcoctl.dll',1371,pane,uid),3);
  const indicators=call('eikcoctl.dll',1376,pane,uid)!;
  assert.ok(indicators>0);
  assert.equal(call('eikcoctl.dll',1376,pane,uid),indicators);
  assert.equal(cone(290,indicators),0);
  assert.equal(avkon(1810,indicators),0);
  assert.equal(avkon(1811,indicators),0);
  assert.equal(avkon(1812,indicators,1234),0);
  assert.equal(avkon(1812,pane,1234),undefined);
});

test('Avkon list queries borrow a stable list box and only commit confirmed selections',async()=>{
  const {call,put,words,freed}=await setup();
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  put(out,8);
  assert.equal(avkon(1366,child,out),child);
  const list=avkon(3135,child)!;
  assert.ok(list&&list!==child);
  assert.equal(avkon(3135,child),list);
  assert.equal(call('eikcoctl.dll',1154,list),-1);
  assert.equal(call('eikcoctl.dll',1171,list,2),0);
  assert.equal(call('eikcoctl.dll',1154,list),2);
  assert.equal(call('eikcoctl.dll',1162,list,0),0);
  assert.equal(call('eikcoctl.dll',1154,list),0);
  assert.equal(avkon(1364,child,42),0);
  assert.equal(avkon(1364,child,-1),1);
  assert.deepEqual(words(out,1),[8]);
  assert.equal(avkon(1364,child,-2),1);
  assert.deepEqual(words(out,1),[0]);
  assert.equal(avkon(1370,child),child);
  assert.ok(freed.includes(list));
  assert.equal(call('eikcoctl.dll',1154,list),undefined);
});

test('Avkon modal list copies borrowed rows, repaints on selection and commits only on approval',async()=>{
  const {ui,call,put,words,des,freed}=await setup();
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  const items=put(table+64,table),labels=['Internet','离线','其他'];
  put(table+8,21,22);
  avkon(1366,child,put(out,42));
  avkon(1350,child,items);
  const list=avkon(3135,child)!;
  call('eikcoctl.dll',1162,list,1);
  des.initBuf16(text,32);
  const invoke=async(fn:number,a:number,b:number,c:number)=>{
    if(fn===21){assert.equal(a,items);return labels.length;}
    assert.deepEqual([fn,b],[22,items]);
    des.write16(text,labels[c]);
    return put(a,0x10000000|labels[c].length,text+8);
  };
  const keys=['ArrowDown','ArrowDown','ArrowUp','Enter'] as const;
  let step=0;
  const accepted=await ui.chooseListQuery(child,invoke,()=>assert.fail('multiple choices'),async()=>{
    assert.equal(call('eikcoctl.dll',1154,list),[1,2,0,2][step]);
    assert.deepEqual(words(out,1),[42]);
    assert.equal(ui.snapshot(2,{notice:false})?.height,640);
    assert.equal(ui.snapshot(2,{notice:false}),undefined);
    return keys[step++];
  });
  assert.equal(accepted,true);
  assert.equal(freed.length,1);
  assert.deepEqual(words(out,1),[42]);
  assert.equal(avkon(1364,child,-2),1);
  assert.deepEqual(words(out,1),[2]);
  labels.length=1;
  const auto=await ui.chooseListQuery(child,invoke,label=>label==='Internet',async()=>assert.fail('default'));
  assert.equal(auto,true);
  assert.equal(call('eikcoctl.dll',1154,list),0);
  labels[0]='Internet (No Signal)';
  const cancel=await ui.chooseListQuery(child,invoke,label=>label==='Internet',async()=>'SoftRight');
  assert.equal(cancel,false);
  assert.equal(avkon(1364,child,-1),1);
  assert.deepEqual(words(out,1),[2]);
});

test('Avkon modal list rejects malformed rows and restores normal display after host interruption',async()=>{
  const {ui,call,put,words,freed}=await setup();
  call('avkon.dll',1366,child,put(out,7));
  call('avkon.dll',1350,child,put(table+64,table));
  put(table+8,21,22);
  const run=(count:number,header:number)=>ui.chooseListQuery(child,
    async(fn,a)=>fn===21?count:put(a,header,text),()=>false,async()=>{throw Error('interrupted');});
  assert.equal(await run(0,0),false);
  assert.equal(await run(257,0),undefined);
  assert.equal(await run(1,0x10001001),undefined);
  assert.equal(await run(1,0x30000001),undefined);
  assert.equal(freed.length,2);
  await assert.rejects(run(1,0x10000001),/interrupted/);
  assert.equal(await run(0,0),false);
  assert.deepEqual(words(out,1),[7]);
});

test('Native Avkon PrepareLC and RunLD share a list query, copied heading and borrowed rows',async()=>{
  const record=Buffer.alloc(44);
  record.writeUInt16LE(1,13);record.writeUInt16LE(0x1674,15);
  record[39]=2;record.write('选择',40,'utf16le');
  const file=Buffer.alloc(20+record.length+4);
  file.writeUInt32LE(0x101f4a6b,0);
  file.set(record,20);
  file.writeUInt16LE(20,file.length-4);file.writeUInt16LE(20+record.length,file.length-2);
  const {ui,call,put,words,traps,des,freed}=await setup(file);
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  assert.equal(ui.prepareListQuery(child,1),false);
  assert.equal(avkon(1366,child,put(out,7)),child);
  const [vptr]=words(child,1);
  const slots=[0,1,45,46,47,56,57,58].map(slot=>traps[((words(vptr+4*slot,1)[0]>>>0)-TRAP_BASE)/4]);
  assert.ok(slots.every(slot=>slot.library==='avkon.dll'));
  assert.deepEqual(slots.map(slot=>slot.ordinal),[1370,1369,811,35,809,1364,1352,1354]);
  file[20+39]=3; // Truncated heading must not create a half-prepared dialog.
  assert.equal(ui.prepareListQuery(child,1),false);
  assert.equal(avkon(3064,child),0);
  file[20+39]=2;
  assert.equal(ui.prepareListQuery(child,1),true);
  assert.equal(ui.prepareListQuery(child,1),false);
  const heading=avkon(3064,child)!;
  assert.ok(heading);
  assert.equal(avkon(3133,child),heading);
  assert.equal(avkon(3062,child),heading);
  const ptr=text+128;
  assert.equal(avkon(3159,ptr,heading),ptr);
  assert.equal(des.read16(ptr),'选择');
  const original=words(ptr+8,1)[0];
  des.initBuf16(text,32);des.write16(text,'选择连接');
  assert.equal(avkon(1592,heading,0x10000004,text+8),0);
  des.write16(text,'替换');
  assert.equal(avkon(3159,ptr,heading),ptr);
  assert.equal(des.read16(ptr),'选择连接');
  const prompt=words(ptr+8,1)[0];
  des.write16(ptr,'连接');
  assert.equal(des.read16(prompt),'连接');
  assert.equal(avkon(1350,child,table),0);
  assert.equal(avkon(1351,child,1),0);
  const list=avkon(3135,child)!;
  assert.equal(call('eikcoctl.dll',1154,list),-1);
  assert.deepEqual(words(out,1),[7]);
  assert.equal(avkon(1369,child),child);
  assert.deepEqual(freed,[original,list,heading,prompt,child]);
  assert.equal(avkon(3159,ptr,heading),undefined);
  assert.equal(avkon(1369,child),undefined);
});

test('SetContainerWindowL shares a window while Size, Position and Rect preserve child geometry',async()=>{
  const {call,cone,put,words,ui}=await setup();
  const window=cone(279,owner)!;
  assert.ok(window);
  assert.equal(cone(262,child),0);
  assert.equal(cone(262,owner),window);
  assert.equal(cone(39,child,owner),0);
  assert.equal(cone(262,child),window);
  assert.equal(cone(279,child),window);
  assert.equal(cone(287,child),cone(287,owner));
  assert.equal(words(child+40,1)[0],window);
  cone(57,owner,put(out,4,5,204,305));
  cone(57,child,put(out,-3,8,17,19));
  // All three value types are returned through the hidden r0 pointer.
  assert.deepEqual(words(cone(277,out,child)!,2),[20,11]);
  assert.deepEqual(words(cone(286,out,child)!,2),[-3,8]);
  assert.deepEqual(words(cone(276,out,owner)!,4),[0,0,200,300]);
  assert.deepEqual(words(cone(276,out,child)!,4),[-3,8,17,19]);
  assert.deepEqual(words(call('ws32.dll',387,out,window)!,2),[200,300]);
  assert.deepEqual(words(call('ws32.dll',388,out,window)!,2),[4,5]);
  put(child,table);
  put(table+41*4,0x1234);
  const paints:number[][]=[];
  const flush=()=>ui.drawPending(async (fn,address,rect)=>{
    paints.push([fn,address,...words(rect,4)]);
    return 0;
  });
  cone(61,child);
  cone(280,child);
  await flush();
  assert.deepEqual(paints,[[0x1234,child,-3,8,17,19]]);
  cone(11,child,0);
  cone(280,child);
  await flush();
  assert.equal(paints.length,1);
});

test('a sibling popup draws at its own origin and hiding it exposes only the covered part of an active window',async()=>{
  const {cone,put,ui,words,draw,snapshot}=await setup();
  cone(25,child);
  cone(57,owner,put(out,3,5,103,105));
  cone(57,child,put(out,91,7,111,17));
  for(const ptr of [owner,child]){put(ptr,table);cone(61,ptr);}
  const paints:number[][]=[];
  const flush=()=>ui.drawPending(async(_entry,p,area)=>{
    paints.push([p,...words(area,4)]);
    draw(18,put(out,p===child?0xff00ff00:0xff0000ff));
    draw(54);
    return 0;
  });
  await flush();
  assert.equal(snapshot()(90,7),0x0000ff);
  assert.equal(snapshot()(91,7),0x00ff00);
  cone(11,child,0);await flush();
  cone(11,child,0);await flush();
  assert.deepEqual(paints,[[owner,0,0,100,100],[child,0,0,20,10],[owner,88,2,100,12]]);
  assert.equal(snapshot()(91,7),0x0000ff);
});

test('RWindow redraw clips BitBlt, GC Reset and Clear and consumes only the matching invalidation',async()=>{
  const {call,cone,put,draw,ui,snapshot}=await setup();
  const window=cone(262,owner)!,gc=cone(287,owner)!,bitmap=text+64;
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,bitmap,...args);
  cone(57,owner,put(out,10,20,14,23));cone(61,owner);
  put(owner,table);put(table+41*4,0x1234);
  await ui.drawPending(async()=>0);
  assert.equal(fbs(31),bitmap);
  assert.equal(fbs(26,put(out,2,1),7),0);
  put(fbs(108)!,0x001ff800);
  assert.equal(draw(68,child),undefined);
  assert.equal(draw(68,window),0);
  assert.equal(ws(263,window,put(out,1,0,2,1)),0);
  assert.equal(ws(265,window,out),0);
  assert.equal(ws(266,window),undefined);
  draw(8);
  draw(6,put(out,0,0,1,1));
  draw(7);
  assert.equal(draw(58,put(out,0,0),bitmap,put(text,0,0,2,1)),0);
  assert.equal(ws(276,window),0);
  assert.equal(draw(69),0);
  assert.equal(ws(276,window),undefined);
  const env=cone(182)!;
  assert.equal(cone(180,env,0),0);
  assert.equal(cone(180,child,0),undefined);
  await ui.drawPending(async()=>assert.fail('matching invalidation already consumed'));
  let pixel=snapshot();
  assert.equal(pixel(10,20),0xffffff);
  assert.equal(pixel(11,20),0x0000ff);
  assert.equal(pixel(1,0),0xffffff);
  assert.equal(ws(264,window),0);
  assert.equal(ws(266,window),0);
  assert.equal(ws(341,gc,window),0);
  draw(18,put(out,0xff00ff00));draw(54);
  assert.equal(ws(276,window),0);
  assert.equal(ws(292,gc),0);
  pixel=snapshot();
  assert.equal(pixel(10,20),0x00ff00);
  assert.equal(pixel(13,22),0x00ff00);
  assert.equal(pixel(14,22),0xffffff);
  assert.equal(pixel(13,23),0xffffff);
});

test('RWindow coalesces deferred draws inside its bounds and drops invalidations after destruction',async()=>{
  const {call,cone,ui,words,put,draw,snapshot}=await setup();
  const window=cone(262,owner)!;
  const invalidate=(...coords:number[])=>call('ws32.dll',263,window,put(out,...coords));
  const regions:number[][]=[];
  put(owner,table);put(table+41*4,0x1234);
  cone(57,owner,put(out,5,10,15,25));cone(61,owner);
  await ui.drawPending(async()=>0);
  const flush=()=>ui.drawPending(async(fn,address,rect)=>{
    assert.equal(address,owner);assert.equal(fn,0x1234);
    regions.push(words(rect,4));
    draw(18,put(out,0xffff0000));draw(54);
    return 0;
  });
  assert.equal(invalidate(-5,2,4,4),0);
  assert.equal(invalidate(1,3,8,5),0);
  await flush();
  assert.deepEqual(regions,[[0,2,8,5]]);
  const pixel=snapshot();
  assert.equal(pixel(5,12),0xff0000);
  assert.equal(pixel(4,12),0xffffff);
  assert.equal(pixel(12,14),0xff0000);
  assert.equal(pixel(12,15),0xffffff);
  assert.equal(invalidate(10,11,15,16),0);
  await flush();
  assert.equal(invalidate(1,1,2,3),0);
  assert.equal(cone(67,owner),owner);
  assert.equal(invalidate(1,1,2,3),undefined);
  await flush();
  assert.equal(regions.length,1);
});

test('CCoeAppUi distinguishes visible dialogs, menus and the CBA by view and control priority',async()=>{
  const {cone,ui}=await setup();
  const app=text;
  ui.appUi=app;
  const visible=()=>[cone(356,app),cone(357,app)];
  assert.deepEqual(visible(),[0,0]);
  assert.equal(cone(356,child),undefined);
  cone(202,app,child,10,0);
  assert.deepEqual(visible(),[0,1]);
  cone(202,app,child,60,0);
  assert.deepEqual(visible(),[0,0]);
  assert.equal(cone(358,app,60,80),0);
  assert.equal(cone(358,app,59,61),1);
  cone(202,app,child,50,1);
  cone(62,child,1);
  assert.deepEqual(visible(),[1,1]);
  cone(11,child,0);
  assert.deepEqual(visible(),[0,0]);
  cone(11,child,1);
  assert.equal(cone(672,table),table);
  assert.equal(cone(203,app,table,child,200),0);
  assert.deepEqual(visible(),[0,0]);
  ui.activeView=table;
  assert.deepEqual(visible(),[1,1]);
  cone(211,app,child);
  assert.deepEqual(visible(),[0,0]);
});

test('CWindowGc DrawRect blends the brush under a clipped border and Reset restores defaults',async()=>{
  const {draw,put,snapshot}=await setup();
  assert.equal(draw(15,put(out,0xffff0000)),0);
  assert.equal(draw(18,put(out,0x800000ff)),0);
  assert.equal(draw(19,1),0);
  assert.equal(draw(6,put(out,2,2,7,7)),0);
  assert.equal(draw(34,put(out,-1,-1,6,6)),0);
  let pixel=snapshot();
  assert.equal(pixel(1,2),0xffffff);
  assert.equal(pixel(2,2),0x7f7fff);
  assert.equal(pixel(5,2),0xff0000);
  draw(16,0);
  draw(34,put(out,2,2,6,6));
  assert.equal(snapshot()(5,2),0x7f0080);
  draw(19,0);
  draw(34,put(out,2,2,6,6));
  assert.equal(snapshot()(5,2),0x7f0080);
  draw(8);
  draw(34,put(out,0,0,4,4));
  pixel=snapshot();
  assert.equal(pixel(0,0),0);
  assert.equal(pixel(2,2),0x3f3fff);
});

test('Akns basic contexts retain layout and expose the MAknsControlContext subobject through MOP',async()=>{
  const {cpu,call,ui,put,words,cone,traps,freed}=await setup();
  const skin=(n:number,...args:number[])=>call('aknskins.dll',n,...args);
  const context=skin(65,put(text,17,42),put(out,1,2,30,40),1)!,mixin=context+4;
  const dispatch=(ptr:number,n:number,arg=0)=>{
    const index=(cpu.u32(cpu.u32(ptr)+n*4)-TRAP_BASE)/4;
    return call(traps[index].library,traps[index].ordinal,ptr,arg);
  };
  const layout=dispatch(mixin,3,0)!;
  assert.equal(dispatch(context,4,0),layout);
  assert.deepEqual(words(layout,6),[1,2,30,40,17,42]);
  assert.equal(dispatch(mixin,4,1),1);
  assert.equal(dispatch(mixin,4,2),0);
  assert.equal(skin(66,context,put(out,4,5,10,15)),0);
  assert.equal(skin(63,context,put(text,20,21)),0);
  assert.equal(skin(67,context,put(text,99,98)),0);
  assert.deepEqual(words(layout,6),[4,5,10,15,99,98]);
  assert.deepEqual(words(layout+48,4),[1,20,21,0]);
  const other=skin(65,text,out,0)!;
  assert.equal(skin(63,other,text),0);
  assert.deepEqual(words(cpu.u32(other+8)+52,2),[0,0]);
  assert.equal(skin(64,context,other+4),0);
  assert.equal(dispatch(mixin,3,1),other+4);
  assert.equal(skin(35,0x10005a29,mixin),mixin);
  assert.equal(skin(35,0x12345,mixin),0);
  assert.equal(cone(39,child,owner),0);
  assert.equal(cone(56,child),owner+4);
  assert.equal(cone(21,owner,child+4),0);
  assert.equal(cone(397,owner+4),0);
  put(child+4,table);put(table,396,397);
  put(owner+4,table+8);put(table+8,1000,397);
  const invoke=async (slot:number,self:number,id:number)=>
    slot===1000?skin(35,id,mixin)!:cone(slot,self,id)!;
  assert.equal(await ui.skins.controlContext(child+4,invoke),mixin);
  assert.equal(cone(21,child,0),0);
  assert.equal(await ui.skins.controlContext(child+4,invoke),0);
  assert.equal(await ui.skins.controlContext(0,invoke),0);
  await assert.rejects(ui.skins.controlContext(child+4,async(slot,self)=>slot===397?self:0),/提供链/);
  dispatch(context,1);dispatch(other+4,1);
  assert.deepEqual(freed,[context,other]);
  assert.equal(skin(66,context,out),undefined);
});

test('Akns with no skin preserves fallback colors and clears only the requested window rectangle',async()=>{
  const {cpu,call,draw,cone,put,snapshot}=await setup();
  const gc=cone(287,owner)!;
  assert.equal(call('aknskins.dll',87),0);
  assert.equal(call('aknskins.dll',91,0,put(text,0xff123456),out,2),-5);
  assert.equal(call('aknskins.dll',99),0);
  const instance=call('aknskins.dll',87)!;
  assert.ok(instance>0);
  assert.equal(call('aknskins.dll',99),0);
  assert.equal(call('aknskins.dll',87),instance);
  assert.equal(call('aknskins.dll',91,instance,text,out,2),-5);
  assert.equal(call('aknskins.dll',91,owner,text,out,2),undefined);
  for(const n of [1,2])assert.equal(call('aknswallpaperutils.dll',n,text,owner),-5);
  for(const n of [6,7,8,15,16,17]){
    assert.equal(call('aknskins.dll',n,instance,gc),0);
    assert.equal(call('aknskins.dll',n,owner,gc),undefined);
  }
  assert.equal(cpu.u32(text),0xff123456);
  draw(18,text);
  put(stack,put(out,3,4,6,7),0);
  assert.equal(call('aknskins.dll',1,instance,0,owner,gc),0);
  assert.equal(snapshot()(3,4),0x123456);
  assert.equal(snapshot()(2,4),0xffffff);
  draw(18,put(text,0xff778899));
  for(const flags of [2,4,0x80]){
    put(stack,out,flags);
    assert.equal(call('aknskins.dll',2,0,0,owner,gc),0);
    assert.equal(snapshot()(3,4),0x123456);
  }
  assert.equal(call('aknskins.dll',3,0,0,gc,out),0);
  assert.equal(snapshot()(3,4),0x778899);
});

test('Avkon FontFromId shares Eikon system faces and borrows custom fonts only for EFontCustom',async()=>{
  const {cpu,call,cone}=await setup();
  const env=cone(182)!,normal=cpu.u32(env+68);
  const layout=(id:number,custom=0)=>call('avkon.dll',379,id,custom)!;
  const eikon=(n:number)=>call('eikcore.dll',n,env)!;
  assert.equal(layout(0x100),normal);
  assert.equal(layout(0x101,normal),eikon(352));
  assert.equal(layout(0x102),eikon(354));
  for(const ordinal of [322,323,333])assert.equal(layout(0x103),eikon(ordinal));
  assert.equal(layout(9,normal),normal);
  assert.equal(layout(9,0),eikon(352));
  for(const [id,height] of [[0x100,16],[0x101,14],[0x102,20],[0x103,12],[0x104,16],[3,13],[7,30],[0xffff,12]])
    assert.equal(call('gdi.dll',311,layout(id)),height);
});

test('CWindowGc writes a system font mask at its baseline and clips a right-aligned text box',async t=>{
  const {draw,call,cone,des,put,snapshot}=await setup();
  const previous=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  class Canvas {
    canvas=this;
    constructor(readonly width:number,readonly height:number){}
    getContext(){return this;}
    measureText(){return {width:2,actualBoundingBoxAscent:1,actualBoundingBoxDescent:0};}
    fillText(value:string,x:number,y:number){assert.deepEqual([value,x,y],['字',0,1]);}
    clearRect(){}
    getImageData(_x:number,_y:number,w:number){
      return {data:Uint8ClampedArray.of(0,0,0,255,0,0,0,128).slice(0,w*4)};
    }
  }
  Object.defineProperty(globalThis,'OffscreenCanvas',{configurable:true,value:Canvas});
  t.after(()=>{
    if(previous)Object.defineProperty(globalThis,'OffscreenCanvas',previous);
    else Reflect.deleteProperty(globalThis,'OffscreenCanvas');
  });
  const env=cone(182)!;
  const font=call('eikcore.dll',352,env)!;
  assert.ok(font);
  assert.equal(call('eikcore.dll',352,env),font);
  assert.equal(call('gdi.dll',311,font),14);
  des.initBuf16(text,8);des.write16(text,'字');
  assert.equal(draw(9,font),0);
  draw(15,put(out,0xff00ff00));
  assert.equal(draw(43,text,put(out,7,8)),0);
  let pixel=snapshot();
  assert.equal(pixel(7,7),0x00ff00);
  assert.equal(pixel(8,7),0x7fff7f);
  assert.equal(pixel(7,8),0xffffff);
  draw(6,put(out,0,0,18,30));
  draw(18,put(out,0xff0000ff));
  draw(19,1);
  put(stack,2,1);
  assert.equal(draw(44,text,put(out,10,10,20,18),4),0);
  pixel=snapshot();
  assert.equal(pixel(16,13),0x0000ff);
  assert.equal(pixel(17,13),0x00ff00);
  assert.equal(pixel(18,13),0xffffff);
  draw(10);
  assert.equal(draw(43,text,out),undefined);
});

test('implicit foreground focus follows the eligible key stack unless SetFocus overrides it',async()=>{
  const {ui,cone}=await setup();
  ui.appUi=owner+1024;
  cone(202,ui.appUi,owner,0,0);
  assert.equal(cone(289,owner),0);
  cone(61,owner);
  assert.equal(cone(289,owner),1);
  ui.foreground=false;
  assert.equal(cone(289,owner),0);
  ui.foreground=true;
  cone(61,child);cone(202,ui.appUi,child,4,0);
  assert.equal(cone(289,owner),0);
  assert.equal(cone(289,child),1);
  cone(11,child,0);
  assert.equal(cone(289,owner),1);
  cone(60,owner,1,0);cone(11,child,1);
  assert.equal(cone(289,child),0);
  cone(60,owner,0,0);
  assert.equal(cone(289,child),1);
  cone(60,child,0,0);
  assert.equal(cone(289,child),0);
  cone(211,ui.appUi,child);
  assert.equal(cone(289,owner),0);
});

test('focused shared-window child repaints above the owner and is removed from the key stack when hidden',async()=>{
  const {ui,cone,put}=await setup();
  ui.appUi=owner+1024;
  put(owner,table);put(child,table);
  put(table+41*4,0x1234);
  cone(39,child,owner);
  for(const p of [child,owner]){
    cone(61,p);
    cone(202,ui.appUi,p,p===child?4:0,0);
  }
  cone(60,child,1,0);
  const draws:number[]=[];
  const flush=()=>ui.drawPending(async(_entry,p)=>{draws.push(p);return 0;});
  await flush();
  assert.deepEqual(ui.keyTargets(),[child,owner]);
  cone(257,owner);
  await flush();
  assert.deepEqual(draws,[owner,child,owner,child]);
  cone(11,child,0);
  cone(257,owner);
  await flush();
  assert.deepEqual(ui.keyTargets(),[owner]);
  assert.equal(draws.length,5);
  assert.equal(draws.at(-1),owner);
});

test('CEikEdwin reports one update for a changed host edit and exposes empty guest FEP capabilities',async()=>{
  const {ui,cone,call,put,cpu}=await setup();
  const field=owner+1024,observer=field+512,caps=observer+32;
  call('eikcoctl.dll',1090,field);
  call('eikcoctl.dll',1035,field,owner);
  cone(57,owner,put(out,0,0,240,320));cone(57,field,put(out,8,4,80,28));
  cone(61,owner);cone(11,field,1);cone(60,field,1,0);
  call('eikcoctl.dll',995,field,put(observer,put(observer+4,1234)));
  const events:number[][]=[];
  const invoke=async(...args:number[])=>{events.push(args);return 0;};
  const editor=ui.editorAt({x:10,y:10})!;
  await ui.commitEditor(editor,'word',invoke);
  await ui.commitEditor(editor,'word',invoke);
  await ui.commitEditor(editor,'invalid\n',invoke);
  assert.deepEqual(events,[[1234,observer,field,2]]);
  assert.equal(editor.text,'word');
  for(const [library,n] of [['CEikEdwin',18],['eikcoctl.dll',1476]] as const){
    cpu.fill(caps,255,48);
    assert.equal(call(library,n,caps,field),caps);
    assert.equal(cone(314,caps),0);
    assert.equal(cpu.u32(caps+44),0xffffffff);
  }
});

test('Eikon editor composes into a frame copy and respects focus, position, visibility and document length',async()=>{
  const {ui,cone,call,draw,put,des,snapshot}=await setup();
  const field=owner+1024;
  assert.equal(call('eikcoctl.dll',1090,field),field);
  assert.equal(call('eikcoctl.dll',1035,field,owner),0);
  cone(57,owner,put(out,10,20,210,300));
  cone(57,field,put(out,4,5,35,20));
  cone(61,owner);cone(11,field,1);
  draw(54);
  call('eikcoctl.dll',1034,field,0xff01abce);
  const rgb=(x:number,y:number)=>{
    const {rgba,width}=ui.snapshot()!;
    return new DataView(rgba.buffer).getUint32(4*(y*width+x))>>>8;
  };
  assert.equal(rgb(14,25),0x01abce);
  assert.equal(rgb(13,25),0xffffff);
  assert.equal(rgb(16,28),0x01abce);
  cone(60,field,1,0);
  assert.equal(rgb(16,28),0);
  assert.equal(snapshot()(16,28),0xffffff);
  cone(11,field,0);
  assert.equal(rgb(16,28),0xffffff);
  des.initBuf16(text,8);des.write16(text,'本地测试');
  call('eikcoctl.dll',972,field,3);
  call('eikcoctl.dll',1082,field,text);
  const doc=call('eikcoctl.dll',1486,field)!;
  assert.equal(call('CGlobalText',19,doc),3);
  call('CGlobalText',13,doc,text,1);
  assert.equal(des.read16(text),'地测');
});

test('idle live ticks omit the LCD buffer but repaint changes to scale, editor, notice, panel and native window',async()=>{
  const {ui,cone,call,put,draw}=await setup();
  const current=(scale=1,notice=false)=>ui.snapshot(scale,{notice});
  draw(54);
  assert.ok(current());
  assert.equal(current(),undefined);
  assert.ok(current(2));
  assert.equal(current(2),undefined);
  assert.ok(current(2,true));
  assert.ok(current(2,false));
  ui.invalidateFrame();
  assert.ok(current(2));
  const field=owner+1024;
  call('eikcoctl.dll',1090,field);
  call('eikcoctl.dll',1035,field,owner);
  cone(57,field,put(out,0,0,32,18));
  cone(61,owner);cone(11,field,1);
  assert.ok(current(2));
  assert.equal(current(2),undefined);
  cone(60,field,1,0);
  assert.ok(current(2));
  cone(11,field,0);
  assert.ok(current(2));
  assert.equal(current(2),undefined);
  draw(54);
  assert.ok(current(2));
  assert.equal(current(2),undefined);
  assert.ok(ui.snapshot(),'reports include the original LCD even after an idle live tick');
});

test('a focused sibling covers only the editor pixels actually painted by its popup',async()=>{
  const {ui,cone,call,put,draw}=await setup();
  const field=owner+1024;
  put(owner,table);put(child,table);put(table+41*4,12);
  call('eikcoctl.dll',1090,field);
  call('eikcoctl.dll',1035,field,owner);
  call('eikcoctl.dll',1034,field,0xff120000);
  cone(57,field,put(out,0,0,32,18));
  cone(11,field,1);
  cone(39,child,owner);
  cone(57,child,put(out,0,0,1,1));
  cone(61,owner);cone(61,child);
  cone(60,child,1,0);
  const paint=()=>ui.drawPending(async(_fn,p)=>{
    if(p===owner)draw(54);
    else if(p===child){
      draw(18,put(out,0xffab0000));
      draw(55,put(out,3,0,10,15));
    }
    return 0;
  });
  await paint();
  const red=()=>[2,3,9,10].map(x=>ui.snapshot()!.rgba[4*x]);
  assert.deepEqual(red(),[0x12,0xab,0xab,0x12]);
  assert.equal(ui.editorAt({x:5,y:4}),undefined);
  assert.ok(ui.editorAt({x:2,y:4}));
  cone(11,child,0);cone(257,owner);
  await paint();
  assert.deepEqual(red(),[0x12,0x12,0x12,0x12]);
});

test('an editor removed from the active component list stops drawing even without MakeVisible(false)',async()=>{
  const {ui,cone,call,put,draw}=await setup();
  const field=owner+1024;
  put(owner,table);put(table+29*4,10,11);put(table+41*4,12);
  call('eikcoctl.dll',1090,field);
  call('eikcoctl.dll',1035,field,owner);
  call('eikcoctl.dll',1034,field,0xff120000);
  cone(57,field,put(out,0,0,32,18));
  cone(61,owner);cone(11,field,1);
  draw(54);
  let count=1;
  const flush=()=>ui.drawPending(async fn=>fn===10?count:fn===11?field:0);
  await flush();
  assert.equal(ui.snapshot()!.rgba[0],0x12);
  count=0;
  cone(257,owner);
  await flush();
  assert.equal(ui.snapshot()!.rgba[0],0xff);
  assert.equal(ui.editorAt({x:2,y:4}),undefined);
});

test('CONE delivers size and focus changes to the composite control after updating guest state',async()=>{
  const {ui,cone,put,words}=await setup();
  put(owner,table);put(table+26*4,110,111);
  const field=owner+1024;
  cone(64,field);
  const events:number[][]=[];
  const invoke=async(fn:number,address:number,...args:number[])=>{
    events.push([fn,address,...args]);
    if(fn===110)cone(60,field,cone(289,address)!,args[0]);
    if(fn===111)cone(58,field,address+28);
    return 0;
  };
  cone(57,owner,put(out,7,35,233,56));
  await ui.notifyControl(owner,57,0,invoke);
  assert.deepEqual(words(field+28,2),[226,21]);
  cone(60,owner,1,1);
  await ui.notifyControl(owner,60,1,invoke);
  assert.equal(cone(289,field),1);
  cone(61,owner);
  cone(60,owner,0,1);
  await ui.notifyControl(owner,60,1,invoke);
  assert.equal(cone(289,field),0);
  assert.deepEqual(events,[[111,owner],[110,owner,0],[110,owner,1]]);
});

for(const rich of [false,true])test((rich?'RTED':'EDWIN')+' reads the exact editor record and applies constraints to the input bridge',async()=>{
  const {cpu,ui,cone,call,put,words}=await setup();
  const field=owner+1024,record=text+4;
  const ed=(n:number,...args:number[])=>call('eikcoctl.dll',n,field,...args);
  const construct=()=>rich?call('eikctl.dll',264,field,out):ed(1058,out);
  const length=rich?38:32,limit=record+(rich?6:8),flags=rich?0x800:0x2000;
  if(rich)call('eikctl.dll',269,field);else ed(1090);
  cpu.fill(record,0,length);
  if(rich){cpu.u16(record,90);cpu.u16(record+2,22);}
  cpu.u32(record+(rich?8:0),flags);
  cpu.u16(limit,3);
  const options=record+(rich?16:10);
  for(const [i,value] of [-1,3,4,5].entries())cpu.u16(options+2*i,value);
  cpu.u16(record+(rich?24:18),2);
  cpu.u32(options+10,0x12345678);
  cpu.u16(record+length,0xabcd);
  cpu.u32(text,length-1);
  call('bafl.dll',168,out,text);
  assert.throws(construct,/越界/);
  assert.equal(cpu.u32(out+4),record);
  cpu.u32(text,length+2);
  cpu.u16(limit,0xffff);
  assert.equal(construct(),undefined);
  assert.equal(cpu.u32(out+4),record);
  assert.deepEqual(words(field+28,2),[0,0]);
  assert.equal(ed(1064),0);
  assert.equal(ed(1456),0);
  cpu.u16(limit,3);
  assert.equal(construct(),0);
  assert.equal(cpu.u32(out+4),record+length);
  assert.equal(call('bafl.dll',152,out),0xabcd);
  assert.deepEqual(words(field+28,2),rich?[90,22]:[0,0]);
  assert.equal(ed(1064),2);
  assert.equal(ed(1456),1);
  ed(1035,owner);
  cone(57,field,put(out,0,0,80,20));
  cone(61,owner);cone(11,field,1);cone(60,field,1,0);
  assert.equal(ui.editorAt(),undefined);
  ed(961,0);
  const editor=ui.editorAt()!;
  assert.equal(editor.flags,flags);
  assert.equal(editor.limit,3);
  assert.deepEqual([1062,1070,1066,1068,1074].map(key=>editor.options.get(key)),[-1,3,4,5,0x12345678]);
  assert.equal(editor.request(1).inputMode,'numeric');
  assert.equal(editor.commit('1234'),false);
  assert.equal(editor.commit('123'),true);
  if(rich)call('eikctl.dll',272,field);else ed(1093);
  assert.equal(ui.editorAt(),undefined);
});

test('an Edwin owns separate layout and view handles, with a cursor XOR colour scoped to its view',async()=>{
  const {ui,cone,call,put,draw,freed,words}=await setup();
  const field=owner+1024;
  const ed=(n:number,...args:number[])=>call('eikcoctl.dll',n,field,...args);
  ed(1090);ed(1035,owner);
  cone(57,field,put(out,0,0,40,18));
  cone(61,owner);cone(11,field,1);cone(60,field,1,0);
  const view=ed(1490)!,layout=ed(1457)!;
  const bars=ed(1051)!;
  assert.ok(bars>0);
  assert.equal(words(field+148,1)[0],bars);
  assert.deepEqual(words(bars,2),[0,0]);
  assert.equal(call('eikcoctl.dll',660,bars,1,2),0);
  assert.equal(ed(1050),bars);
  assert.equal(ed(1051),bars);
  assert.deepEqual(words(bars,2),[1,2]);
  assert.notEqual(view,layout);
  assert.equal(ed(1457),layout);
  assert.equal(ed(1490),view);
  assert.equal(call('form.dll',234,layout),1);
  assert.equal(call('form.dll',234,view),undefined);
  assert.equal(call('form.dll',159,view,2),0);
  assert.equal(call('form.dll',163,layout,0),undefined);
  assert.equal(call('form.dll',167,view,0xff123456),0);
  assert.equal(call('form.dll',163,view,0xff00ffff),0);
  draw(54);
  const x=4*(240*4+2);
  const pixels=ui.snapshot()!.rgba;
  assert.deepEqual([...pixels.subarray(x,x+3)],[0x12,0xcb,0xa9]);
  assert.deepEqual([...pixels.subarray(x+4,x+7)],[0x12,0xcb,0xa9]);
  assert.deepEqual([...pixels.subarray(x+8,x+11)],[0x12,0x34,0x56]);
  ed(1093);
  for(const ptr of [layout,view,bars,field])assert.equal(freed.filter(p=>p===ptr).length,1);
  assert.equal(call('eikcoctl.dll',660,bars,0,0),undefined);
  assert.equal(ed(1051),undefined);
  assert.equal(call('form.dll',163,view,0),undefined);
});

test('native digit, selection and IME edits share the same Eikon document and constraints',async()=>{
  const {ui,cone,call,put,des}=await setup();
  const field=owner+1024;
  const ed=(n:number,...args:number[])=>call('eikcoctl.dll',n,field,...args);
  const key=(code:number,type=1)=>ed(980,put(out,code,code,0,0),type);
  ed(1090);ed(1035,owner);
  cone(57,owner,put(out,10,20,210,300));cone(57,field,put(out,4,5,35,20));
  cone(61,owner);cone(11,field,1);cone(60,field,1,0);
  ed(972,3);ed(1067,2);
  const editor=ui.editorAt()!;
  assert.equal(ui.editorAt({x:14,y:25}),editor);
  assert.equal(ed(1470),0);
  assert.equal(ui.editorAt({x:13,y:25}),undefined);
  assert.equal(editor.request(5).inputMode,'numeric');
  assert.equal(editor.commit('1234'),false);
  assert.equal(editor.commit('1x'),false);
  assert.equal(editor.commit('12'),true);
  assert.equal(key(51,3),0);
  assert.equal(key(0xf807),1);
  assert.equal(key(51),1);
  assert.equal(key(52),0);
  assert.equal(editor.text,'132');
  assert.equal(key(8),1);
  assert.equal(editor.text,'12');
  ed(954);
  const copy=ed(1470)!;
  assert.equal(ed(1473),2);
  assert.equal(key(57),1);
  assert.equal(des.read16(copy),'12');
  assert.equal(ed(1473),0);
  assert.equal(editor.text,'9');
  ed(1067,1);
  assert.equal(editor.commit('中\n文'),false);
  assert.equal(editor.commit('中🌙'),true);
  assert.equal(key(8),1);
  des.initBuf16(text,8);ed(1488,text);
  assert.equal(des.read16(text),'中');
  ed(961,1);
  assert.equal(ui.editorAt(),undefined);
  assert.equal(editor.commit('1'),false);
  assert.equal(key(8),0);
  ed(961,0);cone(11,field,0);
  assert.equal(ui.editorAt(),undefined);
});

test('CAknNumericSecretEditor uses the shared hidden input bridge and the resource length',async()=>{
  const {ui,call,cone,put}=await setup();
  const field=owner+1024;
  assert.equal(call('avkon.dll',2107,field),field);
  put(text,2,3);
  call('bafl.dll',168,out,text);
  assert.equal(call('CEikEdwin',7,field,out),0);
  assert.equal(call('CEikEdwin',6,field,owner),0);
  assert.equal(call('eikctl.dll',142,field,0),0);
  cone(57,field,put(out,0,0,80,20));cone(61,owner);cone(11,field,1);cone(60,owner,1,0);
  const editor=ui.editorAt()!;
  assert.equal(editor.request(1).inputMode,'numeric');
  assert.equal(editor.request(1).maxLength,3);
  assert.equal(editor.commit('a12'),false);
  assert.equal(editor.commit('123'),true);
  assert.equal(editor.request(2).text,'');
  assert.equal(call('CEikEdwin',5,field,1),0);
  assert.equal(cone(284,field),1);
});

test('secret editor uses owner focus, accepts Clear, and never returns its contents to the host',async()=>{
  const {ui,call,cone,put,des}=await setup();
  const field=owner+1024;
  const ed=(n:number,...args:number[])=>call('eikctl.dll',n,field,...args);
  ed(152);ed(124,2);cone(39,field,owner);
  cone(57,field,put(out,0,0,80,20));cone(61,owner);cone(11,field,1);
  assert.equal(ui.editorAt(),undefined);
  cone(60,owner,1,0);
  assert.equal(ed(125,put(out,49,49),1),1);
  assert.equal(ed(125,put(out,35,0x7f),1),0);
  const editor=ui.editorAt()!;
  const request=editor.request(4);
  assert.equal(request.password,true);
  assert.equal(request.text,'');
  assert.equal(request.maxLength,2);
  assert.equal(ed(442),1);
  assert.ok(editor.commit('23'));
  assert.equal(ed(125,put(out,8,1),1),1);
  des.initBuf16(text,8);ed(449,text);
  assert.equal(des.read16(text),'2');
  assert.equal(editor.request(5).text,'');
});

test('Avkon orientation tracks the app preference while the LCD stays portrait',async()=>{
  const {call,words}=await setup();
  const app=owner+1024;
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  assert.equal(avkon(217,app),app);
  for(const [base,flags,expected] of [[2924,0,0],[367,0x10000,1],[2924,0x30000,2],
    [367,0x50000,0],[2924,0x70000,0],[367,0x20000,0]]){
    assert.equal(avkon(base,app,flags),0);
    assert.equal(avkon(2994,app),expected);
  }
  for(const preference of [2,2,3,1,0]){
    assert.equal(avkon(207,app,preference),0);
    assert.equal(avkon(2994,app),preference===3?0:preference);
    assert.equal(avkon(4381,app),0);
    assert.equal(avkon(2997,out,app),out);
    assert.deepEqual(words(out,4),[0,0,240,320]);
  }
  assert.equal(avkon(207,owner,2),undefined);
  assert.equal(avkon(207,app,4),undefined);
  assert.equal(avkon(2994,owner),undefined);
  assert.equal(avkon(2996,app),1);
  assert.equal(avkon(2996,owner),undefined);
  assert.equal(avkon(4381,0),undefined);
  assert.equal(avkon(2994,app),0);
});

for(const viewType of ['CAknView','MCoeView','none'])
test('a settings list owns one list box and forwards focus with view type '+viewType,async()=>{
  // One empty AVKON_SETTING_ITEM_LIST record.
  const bytes=Buffer.alloc(31);
  bytes.writeUInt32LE(0x101f4a6b,0);
  bytes.writeUInt16LE(20,27);bytes.writeUInt16LE(27,29);
  const {ui,call,cone,put,words,freed}=await setup(bytes);
  const view=owner+1024,list=view+256;
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  if(viewType==='CAknView')assert.equal(avkon(2914,view),view);
  if(viewType!=='none')ui.activeView=view+4;
  assert.equal(avkon(1422,list),list);
  assert.equal(avkon(1419,list),undefined);
  assert.equal(await ui.settings.construct(list,1,0,async()=>0),0);
  cone(57,list,put(out,4,10,234,300));
  const box=avkon(1419,list)!;
  assert.ok(box&&box!==list);
  assert.equal(avkon(1419,list),box);
  assert.deepEqual(words(box+28,2),[230,290]);
  cone(60,list,1,0);
  assert.equal(avkon(1405,list,1),0);
  assert.equal(cone(289,box),1);
  assert.equal(avkon(1424,list),list);
  assert.ok(freed.includes(box));
  assert.equal(cone(289,box),undefined);
});

test('ActivateLocalViewL passes the previous TVwsViewId and moves key routing between CAknViews',async()=>{
  const {ui,call,cone,put,words,des}=await setup();
  const app=owner+1024,first=app+256,second=first+128,uid=0x20000001;
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  assert.equal(avkon(217,app),app);
  assert.equal(cone(39,child,owner),0);
  put(stack,0); // AddToStackL flags (fifth argument).
  for(const [view,control,vt,fn] of [[first,owner,table,0x1100],[second,child,table+96,0x2200]]){
    assert.equal(avkon(2914,view),view);
    // CAknView::Id is in primary slot 3. MCoeView at +4 has its own
    // ViewId, ViewActivatedL and ViewDeactivated slots.
    put(view,vt,vt+64);
    put(vt+3*4,fn);
    put(vt+64,fn+4,fn+8,fn+12);
    assert.equal(avkon(2898,view,0),0);
    assert.equal(cone(61,control),0);
    assert.equal(cone(203,app,view+4,control,0),0);
  }
  const calls:number[][]=[];
  const pane=avkon(3418,first);
  assert.ok(pane);
  assert.equal(avkon(3418,second),pane);
  assert.equal(avkon(3418,child),undefined);
  assert.equal(call('eikcoctl.dll',1371,pane),0);
  async function invoke(fn:number,self:number,...args:number[]){
    if(fn===0x1108||fn===0x2208){
      const [previous,messageId,message]=args;
      assert.equal(messageId,0);
      assert.equal(des.read8(message),'');
      assert.equal(ui.activeView,self);
      assert.deepEqual(ui.keyTargets(),[self===first+4?owner:child]);
      calls.push([fn,self,...words(previous,2)]);
    }else{
      assert.equal(ui.activeView,first+4);
      assert.deepEqual(ui.keyTargets(),[owner]);
      calls.push([fn,self,...args]);
    }
    return fn===0x1100?42:0;
  }
  assert.equal(avkon(375,app,first),0);
  assert.deepEqual(ui.keyTargets(),[]);
  await ui.activateLocal(first,uid,invoke);
  assert.deepEqual(calls,[[0x1108,first+4,0,0]]);
  calls.length=0;
  await assert.rejects(ui.activateLocal(second,uid,invoke),/目标视图未注册/);
  assert.equal(ui.activeView,first+4);
  assert.deepEqual(ui.keyTargets(),[owner]);
  assert.deepEqual(calls,[]);
  assert.equal(avkon(375,app,second),0);
  await ui.activateLocal(second,uid,invoke);
  assert.deepEqual(calls,[[0x1100,first],[0x110c,first+4],[0x2208,second+4,uid,42]]);
  assert.equal(ui.activeView,second+4);
  assert.deepEqual(ui.keyTargets(),[child]);
});

test('EGUL ColumnText borrows UTF-16 columns, distinguishes empty fields and clears missing outputs',async()=>{
  const {call,des,words}=await setup();
  const column=(i:number,delimiter=9,src=text)=>call('egul.dll',117,out,i,src,delimiter);
  des.initBuf16(text,32);
  des.write16(text,'\t甲\t\t乙🚀\t');
  assert.equal(column(0),0);
  assert.equal(des.read16(out),'');
  assert.equal(column(2),0);
  assert.equal(des.read16(out),'');
  assert.equal(column(3),0);
  assert.equal(des.read16(out),'乙🚀');
  assert.deepEqual(words(out,2),[0x10000003,text+8+4*2]);
  for(const i of [4,-1,99]){
    assert.equal(column(i),-1);
    assert.deepEqual(words(out,2),[0x10000000,0]);
  }
  assert.equal(column(0,9,0),-1);
  des.write16(text,'A|B');
  assert.equal(column(1,124),0);
  des.write16(text,'X|Y');
  assert.equal(des.read16(out),'Y');
});

test('Avkon notes can be destroyed before ExecuteLD and free storage only through the deleting slot',async()=>{
  const {call,words,traps,freed}=await setup();
  for(const ordinal of [229,1341,1544]){
    const note=call('avkon.dll',ordinal,text,1)!;
    assert.equal(note,text);
    const slot=ordinal===1341?0:1;
    const ptr=words(words(note,1)[0]+slot*4,1)[0]>>>0;
    const method=traps[(ptr-TRAP_BASE)/4];
    assert.equal(call(method.library,method.ordinal,note),slot?0:text);
    assert.equal(call(method.library,method.ordinal,note),undefined);
    assert.equal(call('avkon.dll',1996,note,0),undefined);
  }
  assert.deepEqual(freed,[text,text]);
});

test('CONE activates registered views by full TVwsViewId and passes binary custom messages',async()=>{
  const {ui,cone,put,words,des,freed}=await setup();
  const app=0x20000001;
  put(table,11,12,13);
  for(const view of [owner,child]){
    put(view,table);
    cone(672,view);
    assert.equal(cone(206,stack,view),0);
  }
  const events:unknown[]=[];
  async function invoke(fn:number,...args:number[]){
    if(fn===11)put(args[0],app,args[1]===owner?1:2);
    else if(fn===12)events.push([args[0],...words(args[1],2),args[2],des.read8(args[3])]);
    else if(fn===13)events.push(['off',args[0]]);
    else assert.fail('unexpected virtual call');
    return 0;
  }
  assert.equal(await ui.findView(put(out,app+1,2),app,invoke),undefined);
  assert.equal(await ui.findView(put(out,app,2),app,invoke),child);
  await ui.activateView(owner,app,invoke);
  await ui.activateView(child,app,invoke,42,'\x00\xff');
  assert.deepEqual(events,[[owner,0,0,0,''],['off',owner],[child,app,1,42,'\x00\xff']]);
  assert.equal(ui.activeView,child);
  assert.equal(cone(207,stack,child),0);
  assert.equal(ui.activeView,0);
  assert.equal(await ui.findView(out,app,invoke),undefined);
  assert.equal(freed.length,4);
});

test('CEikonEnv exposes unskinned control and message colours for valid control objects',async()=>{
  const {call,cone}=await setup();
  const env=cone(182)!;
  const color=(id:number,ptr=owner)=>call('eikcore.dll',327,env,id,ptr);
  assert.equal(color(2),0xffffffff);
  assert.notEqual(color(6),color(7));
  assert.notEqual(color(36),color(37));
  assert.equal(color(59),undefined);
  assert.equal(color(0,0),undefined);
});

test('CEikonEnv reports an ordinary application launch without an embedded app server',async()=>{
  const {call,cone}=await setup(),env=cone(182)!;
  call('avkon.dll',218,owner);
  for(const n of [472,473]){
    assert.equal(call('eikcore.dll',n,env),0);
    assert.equal(call('eikcore.dll',n,owner),undefined);
    assert.equal(call('eikcore.dll',n,0),undefined);
  }
});

test('CEikAppUi borrows the original document and retains its guest data',async()=>{
  const {ui,call,put,words}=await setup();
  ui.application=table;
  ui.applicationDocument=put(child,0x112233,0x445566);
  call('avkon.dll',218,owner);
  assert.equal(call('eikcore.dll',316,owner),table);
  assert.equal(call('eikcore.dll',319,child),undefined);
  assert.equal(call('eikcore.dll',319,owner),child);
  assert.deepEqual(words(child,2),[0x112233,0x445566]);
});

test('MEikAppUiFactory slot 20 returns a stable status pane and an application-owned title control',async()=>{
  const {call,cone,words,traps,des,freed}=await setup();
  const env=cone(182)!;
  const factory=call('eikcore.dll',326,env)!;
  assert.ok(factory);
  assert.equal(call('eikcore.dll',326,env),factory);
  const [vt]=words(factory,1);
  const trap=words(vt+20*4,1)[0]>>>0;
  const {library,ordinal}=traps[(trap-TRAP_BASE)/4];
  assert.deepEqual([library,ordinal],['MEikAppUiFactory',20]);
  const pane=call(library,ordinal,factory)!;
  assert.ok(pane);
  assert.equal(call(library,ordinal,factory),pane);
  assert.equal(call('eikcoctl.dll',1371,pane,0x100059b5),0); // PaneCapabilities
  assert.equal(call('eikcoctl.dll',1371,factory,0x100059b5),undefined);
  assert.equal(call('eikcoctl.dll',699),pane);
  const [paneTable]=words(pane,1);
  for(const [slot,value,get] of [[3,0x08cc0035,1373],[4,0,1379],[5,1,1377],[6,1,1375]]){
    const ptr=words(paneTable+slot*4,1)[0]>>>0;
    const method=traps[(ptr-TRAP_BASE)/4];
    assert.equal(call(method.library,method.ordinal,pane,value),0);
    assert.equal(call('eikcoctl.dll',get,pane),value);
  }
  assert.equal(call('eikcoctl.dll',1376,pane,123),-1);
  assert.equal(call('eikcoctl.dll',1380,out,pane,123),-1);
  assert.equal(call('eikcoctl.dll',1380,out,pane,0x100059bd),out);
  assert.deepEqual(words(out,4),[0,0,0,0]); // Full-screen client, no navigation strip.
  const uid=0x100059bc;
  assert.equal(call('eikcoctl.dll',1371,pane,uid),3);
  const title=call('eikcoctl.dll',1376,pane,uid)!;
  assert.equal(des.read16(words(title+84,1)[0]),'');
  const initialTitle=words(title+88,1)[0];
  assert.equal(des.read16(initialTitle),'');
  assert.equal(call('eikcoctl.dll',1376,pane,uid),title);
  assert.equal(cone(290,title),0);
  des.initBuf16(text,16);
  des.write16(text,'第一屏');
  assert.equal(call('avkon.dll',360,title,text),0);
  const [owned]=words(title+84,1);
  des.write16(text,'第二屏');
  assert.equal(des.read16(owned),'第一屏');
  assert.equal(call('avkon.dll',4137,title,text,1),0);
  assert.equal(des.read16(words(title+84,1)[0]),'第二屏');
  assert.equal(words(title+88,1)[0],initialTitle);
  assert.equal(des.read16(initialTitle),'');
  assert.deepEqual(freed,[owned]);
});

function plainResources(records:number[][]){
  const index=20+records.flat().length,bytes=Buffer.alloc(index+2*(records.length+1));
  bytes.writeUInt32LE(0x101f4a6b,0);
  let at=20;
  for(const [i,record] of records.entries()){
    bytes.writeUInt16LE(at,index+2*i);
    bytes.set(record,at);at+=record.length;
  }
  bytes.writeUInt16LE(index,bytes.length-2);
  return bytes;
}

test('AVKON_VIEW owns its menu observer, CBA and command handler until a view change',async()=>{
  const bar=(id:number)=>[1,0,id,...Array(21).fill(0)];
  const pane=(id:number,label:number)=>[1,0,id,...Array(11).fill(0),1,0xab,label,0,...Array(14).fill(0)];
  const records=[
    [0,0,0,0,0,2,0,0,0,0x1a,0,0xcc,8,...Array(8).fill(0)], // view menu + Options/Exit
    bar(4),[0,0,0,0,5,...Array(11).fill(0),0x17,0,0xcc,8], // app menu + Options/Back
    pane(42,86),bar(6),pane(43,65),
  ];
  const {ui,call,put}=await setup(plainResources(records));
  const app=owner+1024,view=app+256,appTable=view+128,viewTable=appTable+128;
  const appObserver=viewTable+128,viewObserver=appObserver+64;
  const avkon=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  avkon(217,app);avkon(2914,view);
  const factory=call('eikcore.dll',326,call('cone.dll',182)!)!;
  const menu=call('MEikAppUiFactory',13,factory)!;
  assert.ok(menu);
  assert.equal(call('eikcoctl.dll',76,menu),0);
  put(app,appTable);put(appTable+24*4,10);put(app+24,appObserver);put(appObserver+7*4,11);
  put(view,viewTable);put(viewTable+7*4,20);put(view+12,viewObserver);put(viewObserver+7*4,21);
  assert.equal(avkon(2898,view,1),0);
  const viewGroup=avkon(3420,view)!;
  assert.ok(viewGroup);
  assert.equal(avkon(3420,app),undefined);
  assert.equal(call('CEikButtonGroupContainer',27,viewGroup),0);
  const commands:number[][]=[];
  const press=(key:'SoftLeft'|'Enter'|'SoftRight')=>ui.menuKey(key,ui.softkey(key),async(fn,self,id,pane)=>{
    if(fn===11||fn===21){
      assert.deepEqual([self,id],fn===11?[app+24,6]:[view+12,4]);
      assert.equal(call('eikcore.dll',75,fn===11?view+12:app+24,id,pane),undefined);
      assert.equal(call('eikcore.dll',75,self,id,pane),0);
    }else commands.push([fn,self,id]);
    return 0;
  });
  ui.activeView=view+4;
  await press('SoftLeft');
  assert.equal(ui.menu.frame?.rows[0].label,'V');
  assert.equal(call('eikcoctl.dll',76,menu),1);
  await press('Enter');
  await press('SoftRight');
  assert.deepEqual(commands,[[20,view,42],[20,view,3009]]);
  await press('SoftLeft');
  ui.activeView=0;
  assert.equal(Boolean(ui.menu.frame),false);
  await press('SoftLeft');
  assert.equal(ui.menu.frame?.rows[0].label,'A');
  await press('Enter');
  await press('SoftRight');
  assert.deepEqual(commands.slice(2),[[10,app,43],[10,app,3001]]);
  await press('SoftLeft');
  assert.equal(call('eikcoctl.dll',90,menu),0);
  assert.equal(call('eikcoctl.dll',76,menu),0);
  assert.equal(await ui.tryDisplayMenu(menu,async(fn,self,id)=>{
    assert.deepEqual([fn,self,id],[11,app+24,6]);return 0;
  }),1);
  assert.equal(await ui.tryDisplayMenu(menu,async()=>assert.fail('duplicate menu')),0);
  assert.equal(call('eikcoctl.dll',90,menu),0);
  assert.equal(ui.menu.frame,undefined);
  assert.equal(commands.length,4);
});

test('CBA commands follow the installed resource, replacement set, visibility and dimming',async()=>{
  const buttons=(left:number,right:number)=>[1,0,0,0,80,0,0,0,0,0,2,0,
    0,left&255,left>>8,0,0,255,255,255,255,
    0,right&255,right>>8,2,0xab,0xd4,0x8f,0xde,0x56,0,255,255,255,255]; // 返回
  const records=[[],[],[...Array(16).fill(0),4,0,0,0],buttons(-2,3001),buttons(88,99),[0x2d,0x4e],[0,255,0],
    Array(7).fill(0)]; // Empty setting list without view-specific button resources.
  const {ui,call,cone,des,words,traps,put}=await setup(plainResources(records));
  const env=cone(182)!;
  assert.equal(des.read16(cone(345,env,6)!),'中');
  assert.equal(des.read8(cone(344,env,7)!),'\0\xff\0');
  assert.throws(()=>cone(345,env,7),/偶数/);
  const app=call('avkon.dll',217,table)!;
  const cba=call('avkon.dll',2936,app)!;
  assert.ok(cba);
  const cmd=(n:number,...args:number[])=>call('eikcoctl.dll',n,cba,...args);
  assert.equal(cmd(897),cba);
  assert.equal(cmd(1431),2);
  assert.equal(cmd(1433,3001),2);
  assert.equal(ui.softkey('SoftLeft'),-2);
  assert.equal(ui.softkey('SoftRight'),3001);
  assert.equal(cmd(1432),3);
  des.initBuf16(text,12);des.write16(text,'确认');
  put(stack,0,0,2);
  assert.equal(cmd(875,0,501,text),0);
  assert.equal(ui.softkey('SoftLeft'),501);
  put(stack,0,0,0);
  assert.equal(cmd(875,0,502,0),0);
  assert.equal(ui.softkey('SoftLeft'),502);
  assert.equal(cmd(892,0,502),0);
  assert.equal(ui.softkey('SoftLeft'),-2);
  assert.equal(cmd(875,1,100,text),undefined);
  assert.equal(cmd(875,2,0,text),0);
  assert.equal(ui.softkey('SoftRight'),undefined);
  assert.equal(cmd(875,2,3001,text),0);
  assert.equal(cmd(869,-2,1),0);
  assert.equal(cmd(889,5),0);
  assert.equal(ui.softkey('SoftLeft'),88);
  assert.equal(cmd(1438,-2),0);
  assert.equal(cmd(889,0x08cc001a),0);
  assert.equal(ui.softkey('SoftLeft'),3000);
  assert.equal(ui.softkey('SoftRight'),3009);
  assert.equal(cmd(892,0,88),0); // remove a buried entry on one side
  assert.equal(cmd(892,0,3000),0);
  assert.equal(cmd(1436,-2),1);
  assert.equal(ui.softkey('SoftLeft'),undefined);
  assert.equal(ui.softkey('SoftRight'),3009);
  assert.equal(cmd(880,0x08cc0014),0); // replacing the top keeps earlier commands
  assert.equal(cmd(892,2,-1),0);
  assert.equal(ui.softkey('SoftRight'),99);
  assert.equal(cmd(892,2,99),0);
  assert.equal(ui.softkey('SoftRight'),3001);
  assert.equal(cmd(880,5),0);
  assert.equal(ui.softkey('SoftLeft'),88);
  assert.equal(cmd(886,88,0),0);
  assert.equal(ui.softkey('SoftLeft'),undefined);
  assert.equal(cmd(1926,0),0);
  assert.equal(cmd(1922,2,1),0);
  assert.equal(ui.softkey('SoftRight'),undefined);
  assert.equal(cmd(1436,99),1);
  assert.equal(cmd(869,99,0),0);
  assert.equal(ui.softkey('SoftRight'),99);
  const list=call('avkon.dll',1422,owner+1024)!;
  assert.equal(await ui.settings.construct(list,8,0,async()=>0),0);
  assert.equal(cone(61,list),0);
  assert.equal(cone(202,app,list),0);
  assert.ok(ui.snapshot(1,{notice:false}));
  assert.equal(ui.snapshot(1,{notice:false}),undefined);
  assert.equal(cmd(886,99,0),0);
  assert.ok(ui.snapshot(1,{notice:false}),'the visible resource label must disappear with its button');
  assert.equal(cmd(886,99,1),0);
  assert.ok(ui.snapshot(1,{notice:false}));
  const slot=words(words(cba,1)[0]+4*4,1)[0]>>>0;
  const {library,ordinal}=traps[(slot-TRAP_BASE)/4];
  assert.equal(call(library,ordinal,cba,0),0);
  assert.equal(ui.softkey('SoftRight'),undefined);
  assert.ok(ui.snapshot(1,{notice:false}),'hiding the CBA must remove its label from the setting list');
});

test('dimmed controls stop receiving input without being removed from the control stack',async()=>{
  const {ui,call,cone}=await setup();
  const app=call('avkon.dll',217,table)!;
  assert.equal(cone(202,app,owner,0,0),0);
  assert.equal(cone(61,owner),0);
  assert.deepEqual(ui.keyTargets(),[owner]);
  assert.equal(cone(62,owner,1),0);
  assert.equal(cone(284,owner),1);
  assert.deepEqual(ui.keyTargets(),[]);
  assert.equal(cone(62,owner,0),0);
  assert.deepEqual(ui.keyTargets(),[owner]);
});

test('CFbsScreenDevice contexts share LCD pixels but retain independent geometry, brush and lifetime',async()=>{
  const {call,put,words,draw,snapshot,traps,freed,des}=await setup();
  const bit=(n:number,...args:number[])=>call('bitgdi.dll',n,...args);
  function slot(obj:number,n:number,...args:number[]){
    const trap=words(words(obj,1)[0]+n*4,1)[0]>>>0;
    const {library,ordinal}=traps[(trap-TRAP_BASE)/4];
    return call(library,ordinal,...args);
  }
  des.initBuf16(text,16);
  assert.equal(bit(56,text,12),undefined);
  assert.equal(bit(247,1,7),undefined);
  const device=bit(56,text,7)!;
  assert.ok(device);
  assert.equal(bit(53,device),-1);
  assert.equal(slot(device,3,device),7);
  assert.equal(slot(device,4,out,device),out);
  assert.deepEqual(words(out,2),[240,320]);
  assert.equal(slot(device,5,out,device),out);
  assert.deepEqual(words(out,2),[1728,2304]);
  assert.equal(slot(device,6,device,out),0);
  const [first]=words(out,1);
  assert.equal(bit(14,device,out),0);
  const [second]=words(out,1);
  assert.notEqual(first,second);
  assert.equal(slot(first,3,first),device);
  assert.equal(bit(201,second),device);
  assert.equal(slot(first,4,first,put(out,20,30)),0);
  assert.equal(slot(first,18,first,put(out,0xff123456)),0);
  assert.equal(bit(99,second,put(out,0xffabcdef)),0);
  assert.equal(slot(first,55,first,put(out,0,0,5,5)),0);
  assert.equal(slot(second,55,second,put(out,0,0,5,5)),0);
  assert.equal(draw(55,put(out,0,0,1,1)),0);
  const pixel=snapshot();
  assert.equal(pixel(20,30),0x123456);
  assert.equal(pixel(4,4),0xabcdef);
  assert.equal(pixel(0,0),0xffffff);
  assert.equal(bit(59,device),0);
  assert.equal(slot(first,1,first),0);
  assert.equal(bit(201,first),undefined);
  assert.equal(bit(161,second),0);
  assert.equal(slot(device,1,device),0);
  assert.deepEqual(freed,[first,second,device]);
  assert.equal(bit(164,device),undefined);
});

test('only a live local RWsSession can restore the keypad display to no pointer cursor',async()=>{
  const {cpu,call}=await setup();
  const session=text+128,copy=text+160;
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  ws(76,session);
  assert.equal(ws(39,session,0),undefined);
  ws(70,session);
  cpu.write(copy,cpu.read(session,12));
  assert.equal(ws(39,session,0),0);
  assert.equal(ws(39,copy,0),0);
  assert.equal(ws(39,session,1),undefined);
  ws(68,session);
  assert.equal(ws(39,copy,0),undefined);
});

test('a secondary RWsSession gets focus-group changes and cancels pending events on close',async()=>{
  const {cpu,call,ui,cone}=await setup();
  const session=text+128,group=text+160,event=text+200;
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  ws(76,session);
  assert.equal(ws(70,session),0);
  ws(158,group,session);
  assert.equal(ws(157,group,42,1),0);
  assert.equal(ws(148,group,0),0);
  assert.equal(ws(216,group),0);
  assert.equal(ws(1,session,out),0);
  assert.equal(cpu.u32(out),0x80000001);
  const env=cone(182)!;
  assert.equal(call('eikcore.dll',264,env,1),0);
  assert.equal(call('eikcore.dll',348,env),1);
  ui.appUi=owner;
  const invoke=async()=>0;
  ui.scheduleForeground(new ActiveScheduler(cpu,invoke),invoke);
  assert.equal(cpu.u32(out),0);
  assert.equal(ws(72,session,event),0);
  assert.equal(cpu.u32(event),21);
  assert.equal(cpu.u32(event+4),42);
  ws(1,session,out);ws(23,session);
  assert.equal(cpu.u32(out)|0,-3);
  ws(1,session,out);ws(68,session);
  assert.equal(cpu.u32(out)|0,-3);
});

test('CGulIcon replaces a self-mask safely and leaves external bitmaps with their owner',async()=>{
  const {call,freed}=await setup();
  const a=text+64,b=text+256;
  for(const ptr of [a,b])assert.equal(call('fbscli.dll',31,ptr),ptr);
  const icon=call('egul.dll',95,a,a)!;
  const method=(n:number,x=0)=>call('egul.dll',n,icon,x);
  method(99,b);
  assert.equal(method(144),a);
  assert.equal(method(145),b);
  assert.deepEqual(freed,[]);
  method(98,b);
  assert.deepEqual(freed,[a]);
  method(94,1);method(100);
  assert.deepEqual(freed,[a,icon]);
  const empty=call('egul.dll',96)!;
  assert.equal(call('egul.dll',144,empty),0);
  call('egul.dll',99,empty,b);call('egul.dll',98,empty,b);
  call('egul.dll',100,empty);
  assert.deepEqual(freed,[a,icon,b,empty]);
});

test('CEikImage honours external ownership and frees a shared bitmap-mask pair only once',async()=>{
  const {call,words,put,freed}=await setup();
  const image=(n:number,...args:number[])=>call('eikcoctl.dll',n,table,...args);
  const bitmap=text+64;
  assert.equal(call('fbscli.dll',31,bitmap),bitmap);
  assert.equal(call('fbscli.dll',26,bitmap,put(out,8,12),7),0);
  assert.equal(image(1110),table);
  for(const n of [26,27,29])assert.equal(call('CEikImage',n,table),0);
  assert.equal(image(1107,1),0);
  assert.equal(image(1097,bitmap,bitmap),0);
  assert.equal(image(1496),bitmap);
  assert.equal(image(1497),bitmap);
  assert.equal(call('eikcoctl.dll',1098,out,table),out);
  assert.deepEqual(words(out,2),[8,12]);
  assert.equal(image(1097,bitmap,bitmap),0);
  assert.deepEqual(freed,[]);
  assert.equal(image(1107,0),0);
  assert.equal(image(1113),table);
  assert.equal(call('CEikImage',27,table),undefined);
  assert.deepEqual(freed,[bitmap]);
});

test('CWindowGc AlphaBlendBitmaps keeps a separate grayscale origin across clipping and both EABI overloads',async()=>{
  const {draw,put,call,cone,snapshot}=await setup();
  const src=text+64,mask=src+64,alphaPoint=mask+64,srcRect=alphaPoint+8;
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,...args);
  for(const [bitmap,mode] of [[src,7],[mask,4]]){
    fbs(31,bitmap);
    assert.equal(fbs(26,bitmap,put(out,3,2),mode),0);
  }
  put(fbs(108,src)!+8,0x07e0f800,0x001f); // RGB565, padded row 1.
  put(fbs(108,mask)!,0x0080ff); // Gray256, row 0.
  put(srcRect,1,1,3,2);
  put(stack,mask,put(alphaPoint,0,0));
  const gc=cone(287,owner)!;
  assert.equal(draw(4,put(out,4,2)),0);
  assert.equal(draw(6,put(out,1,0,3,4)),0);
  for(const [y,n] of [62,63,451,452].entries()){
    const args=[put(out,0,y),src,srcRect];
    assert.equal(n<100?draw(n,...args):call('ws32.dll',n,gc,...args),0);
    assert.equal(snapshot()(4,y+2),0xffffff);
    assert.equal(snapshot()(5,y+2),0x7f7fff);
  }
});

test('CWsBitmap uses the connected WS session and shares its FBS handle with window blits',async()=>{
  const {call,put,words,snapshot,cone,freed,draw}=await setup();
  const session=text+200,bitmap=session+24,other=bitmap+48;
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  const fbs=(n:number,...args:number[])=>call('fbscli.dll',n,...args);
  assert.equal(ws(361,bitmap,session),undefined);
  ws(76,session);assert.equal(ws(70,session),0);
  assert.equal(ws(361,bitmap,session),bitmap);
  assert.equal(ws(359,bitmap,put(out,2,1),7),0);
  const pixels=fbs(108,bitmap)!;
  put(pixels,0x001ff800);
  assert.equal(ws(362,other),other);
  assert.equal(ws(360,other,fbs(130,bitmap)!),0);
  ws(358,bitmap);
  assert.deepEqual(freed,[]);
  assert.equal(fbs(130,bitmap),0);
  assert.equal(ws(334,cone(287,owner)!,put(out,3,4),other),0);
  assert.equal(snapshot()(3,4),0xff0000);
  assert.equal(snapshot()(4,4),0x0000ff);
  assert.equal(draw(70,put(out,8,4),other),0);
  assert.equal(snapshot()(8,4),0xff0000);
  assert.equal(draw(71,put(out,8,6),other,put(text,1,0,2,1)),0);
  assert.equal(snapshot()(8,6),0x0000ff);
  assert.equal(snapshot()(9,6),0xffffff);
  assert.equal(ws(333,cone(287,owner)!,put(out,7,7),other,text),0);
  assert.equal(snapshot()(7,7),0x0000ff);
  assert.equal(ws(294,cone(287,owner)!,put(out,0,0,3,2),other,text),0);
  assert.equal(snapshot()(2,1),0x0000ff);
  assert.equal(ws(365,other),0);
  assert.equal(ws(366,bitmap),0);
  assert.deepEqual(words(other+16,2),[0,0]);
  assert.deepEqual(freed,[pixels,other]);
});

for(const flags of [1,0x2001])test('derived dialog uses the guest control and its own CBA with flags '+flags,async()=>{
  const record=Buffer.alloc(37);
  record.writeUInt32LE(flags,0);
  record.writeUInt32LE(0x08cc001c,9);
  record.writeUInt16LE(1,13);
  record.writeUInt16LE(0x3210,15);
  record.writeUInt16LE(77,18);
  record.writeUInt16LE(1234,24); // custom control payload
  record.writeUInt16LE(0xffff,28);
  const file=Buffer.alloc(20+record.length+4);
  file.writeUInt32LE(0x101f4a6b,0);
  file.set(record,20);
  file.writeUInt16LE(20,file.length-4);file.writeUInt16LE(20+record.length,file.length-2);
  const {ui,call,cone,put,cpu,freed,words}=await setup(file);
  const parent=text+512,control=parent+512,vt=control+512;
  const app=vt+512;
  assert.equal(call('avkon.dll',217,app),app);
  assert.equal(call('avkon.dll',2924,app,0),0);
  assert.equal(call('avkon.dll',37,parent),parent);
  assert.equal(cpu.u32(parent+12),cone(182));
  put(parent,vt);put(vt+4*51,510);
  const query=(ordinal:number,id=0)=>call('eikdlg.dll',ordinal,parent,id);
  let buttons=0;
  const callbacks:number[]=[];
  let accept=false;
  const invoke=async(method:number,a:number,b:number,c:number):Promise<number>=>{
    callbacks.push(method);
    if(method===140){assert.equal(b,control);return put(a,160,88);}
    if(method===270){
      assert.equal(a,control);
      assert.deepEqual(words(parent+20,4),[40,101,160,88]);
      assert.deepEqual(words(control+20,4),[0,0,160,88]);
      assert.equal(cone(273,out,control),out);
      assert.deepEqual(words(out,2),[40,101]);
      return 0;
    }
    if(method===570||method===580||method===480){assert.equal(a,parent);return 0;}
    if(method===560){assert.equal(b,-2);return Number(accept);}
    if(method===640)return query(20,b)!;
    if(method===11)return (await ui.dialogs.destroy(parent,invoke))!;
    if(method===510){
      assert.equal(b,parent);
      assert.equal(c,0x3210);
      buttons=query(217)!;
      assert.ok(buttons);
      assert.equal(cone(290,buttons),1);
      cone(65,control);put(control,table);put(table+4,10);put(table+28,70);
      put(a,control,0,0);
      return a;
    }
    assert.equal(a,control);
    if(method===10)return cone(66,a)!;
    assert.equal(method,70);
    assert.equal(cone(279,control),cone(279,parent));
    assert.equal(call('bafl.dll',152,b),1234);
    return 0;
  };
  file[20+13]=2; // unsupported multi-line dialog
  assert.equal(await ui.dialogs.prepare(parent,1,invoke),undefined);
  assert.deepEqual(callbacks,[]);
  file[20+13]=1;
  file.writeUInt32LE(0x2000,20);
  assert.equal(await ui.dialogs.prepare(parent,1,invoke),undefined);
  file.writeUInt32LE(flags,20);
  assert.equal(await ui.dialogs.prepare(parent,1,invoke),0);
  assert.equal(await ui.dialogs.prepare(parent,1,invoke),undefined);
  assert.equal(query(230,77),control);
  assert.equal(query(196,99),0);
  assert.equal(query(230,99),undefined);
  put(vt+4,11);put(vt+4*48,480);put(vt+4*56,560,570,580);put(vt+4*64,640);
  put(table+4*14,140);put(table+4*27,270);
  const scheduler=new ActiveScheduler(cpu,invoke);
  const result=await ui.dialogs.run(parent,invoke,scheduler,async address=>{
    assert.equal(address,control);
    assert.equal(ui.dialogCommand(parent,'SoftRight'),-1);
    assert.equal(ui.dialogCommand(parent,'Enter'),undefined);
    assert.equal(call('eikcoctl.dll',880,buttons,0x08cc0012),0);
    assert.equal(ui.dialogCommand(parent,'SoftRight'),undefined);
    assert.equal(ui.dialogCommand(parent,'Enter'),-2);
    assert.equal(ui.dialogCommand(parent,'SoftLeft'),-2);
    assert.equal(await ui.dialogs.tryExit(parent,-2,invoke,scheduler),0);
    assert.equal(scheduler.stopping,false); // OkToExitL vetoed
    accept=true;
    scheduler.schedule(100,async()=>{await ui.dialogs.tryExit(parent,-2,invoke,scheduler);});
    assert.equal((await scheduler.runSlice(2,100)).state,'stopped');
    return 0;
  });
  assert.equal(result,-2);
  assert.equal(scheduler.stopping,false);
  assert.deepEqual(callbacks,[510,70,570,140,270,580,480,560,480,560,640,11,10]);
  assert.equal(query(217),undefined);
  assert.equal(cone(290,parent),undefined);
  assert.ok(freed.includes(control)&&freed.includes(buttons)&&!freed.includes(parent));
});

test('modal window covers background updates and releases its pixels on close',async()=>{
  const {ui,cone,words,put,draw}=await setup();
  assert.equal(cone(273,out,child),undefined);
  cone(17,owner,put(out,9,13));cone(39,child,owner);cone(17,child,put(out,6,2));
  assert.equal(cone(273,out,owner),out);assert.deepEqual(words(out,2),[9,13]);
  assert.equal(cone(273,out,child),out);assert.deepEqual(words(out,2),[15,15]);
  put(child,table);put(table+41*4,41);
  cone(61,child);
  cone(58,owner,put(out,32,32));
  const pixel=(x:number)=>ui.snapshot(1,{notice:false})!.rgba[(13*240+x)*4];
  draw(18,put(out,0xff550000));draw(54);
  await ui.showDialog(child,async()=>{
    await ui.drawPending(async(method,address)=>{
      assert.equal(method,41);assert.equal(address,child);
      draw(18,put(out,0xffaa0000));
      return draw(55,put(out,0,0,8,8))!;
    });
    assert.equal(pixel(10),0xaa);
    assert.equal(ui.snapshot(1,{notice:false}),undefined);
    draw(18,put(out,0xff770000));draw(54);
    const {rgba}=ui.snapshot()!;
    assert.equal(rgba[(13*240+10)*4],0xaa);
    assert.equal(rgba[(13*240+18)*4],0x77);
    return 0;
  });
  assert.equal(pixel(10),0x77);
});

test('S60 application fullscreen flag, legacy fonts and per-window key captures',async()=>{
  const {call,cone,cpu}=await setup();
  const av=(n:number,...args:number[])=>call('avkon.dll',n,...args);
  const ws=(n:number,...args:number[])=>call('ws32.dll',n,...args);
  av(218,owner);
  assert.equal(av(2998,owner),0);
  assert.equal(av(208,owner,1),0);
  assert.equal(av(2998,owner),1);
  assert.equal(av(2998,child),undefined);
  assert.equal(av(10),av(379,0x103));
  assert.equal(cone(35,owner,1),0);
  const group=cone(182)!+56;
  assert.equal(ws(146,group,123,0,1),-6);
  const handle=ws(146,group,123,0,0)!;
  assert.ok(handle>0);
  assert.equal(ws(154,group,handle),0);
  assert.equal(ws(146,cpu.u32(owner+40),123,0,0),undefined);
});

test('StringLoader uses a single UTF-16 substitution without interpreting replacement text',async()=>{
  const record=(s:string)=>[...Buffer.from(s,'utf16le')];
  const {ui,des}=await setup(plainResources([[],[],Array(20).fill(0),record('%U 开球'),record('%U1')]));
  des.initBuf16(text,32);des.write16(text,'甲$&');
  assert.equal(des.read16(ui.loadStringResource(4,0,text)!), '甲$& 开球');
  assert.equal(ui.loadStringResource(5,0,text),undefined);
});

test('S60 rich editor applies masked colour and twip height at the insertion point, including vtable slot 45',async()=>{
  const {ui,call,cone,cpu,des,put}=await setup();
  const field=owner+1024,format=field+512,mask=format+112;
  assert.equal(call('eikctl.dll',269,field),field);
  call('eikcoctl.dll',1035,field,owner);
  cone(57,owner,put(out,0,0,240,320));
  cone(57,field,put(out,0,0,200,200));
  cone(61,owner);cone(11,field,1);cone(60,field,1,0);
  const editor=ui.editorAt()!;
  const doc=call('eikctl.dll',492,field)!;
  const slot=(n:number,...args:number[])=>call('CGlobalText',n,doc,...args);
  assert.equal(call('etext.dll',88,format),format);
  cpu.u32(format+4,0xffbbaacc);
  cpu.u32(format+96,144);
  cpu.u32(stack,0);
  assert.equal(slot(45,format,put(mask,0x12),1),undefined);
  assert.equal(slot(45,format,mask,0),0);
  cpu.u32(format+4,0xffff0000);
  cpu.u32(format+96,72);
  assert.equal(editor.fontHeight,14);
  des.initBuf16(text,8);des.write16(text,'词典');
  assert.equal(slot(9,0,text),0);
  assert.equal(editor.options.get(299),0xffbbaacc);
  assert.equal(editor.fontHeight,20);
  cpu.u32(stack,1);
  assert.equal(slot(45,format,mask,0),undefined); // mixed runs
  cpu.u32(stack,2);
  assert.equal(slot(45,format,put(mask,16),0),0);
  assert.equal(editor.fontHeight,10);
  assert.equal(editor.options.get(299),0xffbbaacc);
  assert.equal(slot(7),0);
  cpu.u32(stack,0);
  assert.equal(slot(45,format,put(mask,2),0),0);
  assert.equal(call('etext.dll',168,doc),0);
  assert.equal(slot(9,0,text),0);
  assert.equal(editor.options.get(299),0xffbbaacc);
  assert.equal(slot(7),0);
  assert.equal(call('etext.dll',112,mask),0); // TCharFormatMask::SetAll
  assert.equal(cpu.u32(mask),0xffffffff);
  cpu.u32(format+96,101);
  assert.equal(call('etext.dll',164,doc,format,mask,0),0);
  assert.equal(slot(9,0,text),0);
  assert.equal(editor.options.get(299),0xffff0000);
  assert.equal(editor.fontHeight,14);
});

test('S60 rich editor uses the owned editable document for insertions, paragraphs and extraction',async()=>{
  const {call,cone,des,ui,cpu,put}=await setup(plainResources([[],[],Array(20).fill(0),[0x2d,0x4e]]));
  const env=cone(182)!;
  const field=owner+1024,format=field+512,mask=format+112;
  const edit=(n:number,...args:number[])=>call('eikcoctl.dll',n,field,...args);
  assert.equal(des.read16(ui.loadStringResource(4,0)!), '中');
  assert.equal(ui.loadStringResource(4,env+1),undefined);
  assert.equal(call('eikctl.dll',271,field),field);
  edit(950,0,0,0);
  const bars=cpu.u32(field+148);
  assert.equal(call('eikcoctl.dll',1353,bars,1),0);
  const doc=call('eikctl.dll',492,field)!;
  assert.equal(doc,edit(1486));
  assert.equal(call('etext.dll',164,doc,put(format,0,0xffabcdef),put(mask,2),0),0);
  assert.equal(call('CGlobalText',9,doc,0,ui.loadStringResource(4,env)!),0);
  assert.equal(call('etext.dll',152,doc,2),0);
  assert.equal(call('CGlobalText',19,doc),3);
  assert.equal(call('CGlobalText',10,doc,2,1),0);
  assert.equal(call('CGlobalText',10,doc,2,1),undefined);
  assert.equal(call('etext.dll',168,doc),0);
  des.initBuf16(text,32);
  assert.equal(call('CGlobalText',13,doc,text,0),0);
  assert.equal(des.read16(text),'中\u2029');
  const group=call('eikcoctl.dll',897)!;
  assert.ok(group);
  assert.equal(call('eikcoctl.dll',880,group,0x08cc001b),0);
  assert.equal(ui.softkey('SoftLeft'),-2);
});

test('rich OfferKeyEventL updates the editor-owned document and its borrowed Read views',async()=>{
  const {call,cone,put,cpu,des,freed,ui}=await setup();
  const field=owner+1024;
  const key=(code:number,type=1)=>call('eikctl.dll',249,field,put(text,code,code,0,0),type);
  assert.equal(call('eikctl.dll',269,field),field);
  call('eikcoctl.dll',1035,field,owner);
  cone(57,field,put(out,0,0,88,22));
  cone(61,owner);cone(11,field,1);
  const doc=call('eikctl.dll',492,field)!;
  const read=(position:number,length?:number)=>length===undefined?
    call('CGlobalText',11,out,doc,position):call('CGlobalText',12,out,doc,position,length);
  assert.equal(key(65),0);
  cone(60,field,1,0);
  assert.equal(key(65,3),0);
  assert.equal(key(65),1);
  assert.equal(key(66),1);
  assert.equal(ui.editorAt()!.text,'AB');
  assert.equal(read(0),out);
  assert.equal(des.read16(out),'AB\u2029');
  const first=cpu.u32(out+4)-8;
  assert.equal(read(1,1),out);
  assert.equal(cpu.u32(out+4),first+10);
  assert.equal(des.read16(out),'B');
  assert.equal(read(2,20),out);
  assert.equal(des.read16(out),'\u2029');
  assert.throws(()=>read(3),/范围/);
  assert.throws(()=>read(0,-1),/范围/);
  assert.equal(freed.includes(first),false);
  assert.equal(key(8),1);
  assert.equal(read(0,10),out);
  assert.equal(des.read16(out),'A\u2029');
  const second=cpu.u32(out+4)-8;
  assert.notEqual(first,second);
  assert.equal(freed.filter(p=>p===first).length,1);
  assert.equal(freed.includes(second),false);
  assert.equal(call('eikctl.dll',272,field),field);
  for(const address of [field,doc,first,second])assert.equal(freed.filter(p=>p===address).length,1);
  assert.equal(read(0),undefined);
  assert.equal(read(0,1),undefined);
  assert.equal(key(67),undefined);
});

test('CCoeControl DrawNow(TRect) clips a full clear to the requested window-local rectangle',async()=>{
  const {cone,ui,put,words,draw,snapshot}=await setup();
  put(owner,table);put(table+41*4,0x1234);
  cone(57,owner,put(out,10,20,30,40));
  cone(61,owner);
  await ui.drawPending(async()=>0);
  assert.equal(cone(620,owner,put(out,2,3,7,9)),0);
  put(out,0,0,20,20);
  const regions:number[][]=[];
  await ui.drawPending(async(fn,address,rect)=>{
    assert.equal(fn,0x1234);
    assert.equal(address,owner);
    regions.push(words(rect,4));
    draw(18,put(out,0xff123456));draw(54);
    return 0;
  });
  assert.deepEqual(regions,[[2,3,7,9]]);
  const pixel=snapshot();
  assert.equal(pixel(12,23),0x123456);
  assert.equal(pixel(16,28),0x123456);
  for(const [x,y] of [[11,23],[12,22],[17,28],[16,29]])assert.equal(pixel(x,y),0xffffff);
  await ui.drawPending(async()=>assert.fail('DrawNow must not queue a second full redraw'));
});

test('a parent repaint draws visible shared-window labels in ComponentControl order before individual activation',async()=>{
  const {call,cone,put,ui,traps,draw,snapshot,des}=await setup();
  const first=owner+1024,second=first+160;
  put(owner,table);put(table+29*4,10,11);put(table+41*4,12);
  cone(57,owner,put(out,7,8,107,108));
  des.initBuf16(text,8);
  // Opaque overlapping backgrounds make the paint order independent of host fonts.
  for(const [label,x,colour] of [[first,4,0xff112233],[second,14,0xff445566]]){
    assert.equal(call('eikcoctl.dll',1135,label),label);
    assert.equal(cone(39,label,owner),0);
    cone(57,label,put(out,x,4,x+20,24));
    des.write16(text,label===first?'甲':'乙');
    assert.equal(call('eikcoctl.dll',1134,label,text),0);
    call('eikcoctl.dll',1118,label,1);
    cone(27,label,2,colour);
    cone(11,label,1);
    assert.equal(cone(262,label),cone(262,owner));
  }
  const components=[second,first];
  const paint=()=>ui.drawPending(async(fn,address,arg)=>{
    if(fn===10)return components.length;
    if(fn===11)return components[arg];
    if(fn===12){
      assert.equal(address,owner);
      draw(18,put(out,0xffffffff));draw(54);
      return 0;
    }
    const {library,ordinal}=traps[(fn-TRAP_BASE)/4];
    return call(library,ordinal,address,arg)!;
  });
  const colours=()=>{
    const pixel=snapshot();
    return [15,25,35].map(x=>pixel(x,15));
  };
  cone(61,owner);
  await paint();
  assert.deepEqual(colours(),[0x112233,0x112233,0x445566]);
  components.reverse();
  cone(257,owner);
  await paint();
  assert.deepEqual(colours(),[0x112233,0x445566,0x445566]);
  cone(11,second,0);cone(257,owner);
  await paint();
  assert.deepEqual(colours(),[0x112233,0x112233,0xffffff]);
  assert.equal(call('CEikLabel',3,first,put(out,65,65,0,0),1),0);
});

test('CONE coalesces input capability changes, observes focus loss and keeps FEP loading separate',async()=>{
  const {ui,cpu,cone,put}=await setup(),env=cone(182)!;
  const calls:number[]=[];
  const invoke=async(fn:number)=>{
    calls.push(fn);
    if(fn===12)cone(163,env,out);
    return 0;
  };
  const scheduler=new ActiveScheduler(cpu,invoke);
  put(out,table);put(table,10,11);
  put(text,table+8);put(table+8,12,13);
  assert.equal(cone(167,env,out),0);
  assert.equal(cone(349,env),0);
  assert.equal(cone(350,env),0);
  assert.equal(cone(150,env,out),0);
  assert.throws(()=>cone(150,env,out),/重复注册/);
  assert.equal(cone(150,env,text),0);
  for(let i=0;i<2;i++){
    assert.equal(cone(169,env),0);
    ui.queueFocus(scheduler,invoke);
  }
  assert.deepEqual(calls,[]);
  await scheduler.runSlice(8,0);
  assert.deepEqual(calls,[12]);
  cone(60,owner,1);cone(60,owner,0);
  ui.queueFocus(scheduler,invoke);
  await ui.destroyingControl(owner,invoke);
  assert.deepEqual(calls,[12,13]);
  cone(163,env,text);
  await scheduler.runSlice(8,0);
  assert.deepEqual(calls,[12,13]);
  assert.equal(cone(174,env,out),0);
});
