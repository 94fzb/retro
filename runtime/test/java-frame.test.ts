// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JavaFrameProbe,type JavaDraw} from '../src/platform/handset/java-frame';
import {resolveHandsetScreen} from '../src/platform/handset/resolution';
import {createRuntimeSettings} from '../src/platform/handset/settings';
import {archive} from './fixtures/jar';

const draw=(op:string,args:any[],clip=[0,0,240,320]):JavaDraw=>({op,args,clip,tx:0,ty:0});
const buffer=draw('drawImage',[7,176,220,0,0,20]);
const mutable=new Set([7]);
const clear=draw('fillRect',[0,0,176,220]);
const text=draw('drawString',['menu',22,70,20]);
const size={width:176,height:220};

test('automatic probe only when no manual or declared screen exists',async()=>{
  const jar=archive([['META-INF/MANIFEST.MF','MIDlet-1: Test,,Main']]);
  const store=createRuntimeSettings();
  const resolve=(jad='')=>resolveHandsetScreen('j2me',jar,store.getSnapshot(),{jad});
  assert.equal((await resolve()).allowResize,true);
  assert.equal((await resolve('MIDlet-Screen-Size: 128x160')).allowResize,false);
  store.update('screen',{resolution:'240x320'});
  assert.equal((await resolve()).allowResize,false);
});
test('first frame can present a written backbuffer with an explicit matching clip',()=>{
  const p=new JavaFrameProbe(240,320);
  assert.deepEqual(p.frame([{...clear,target:7},{...buffer,clip:[0,0,176,220]}],mutable),size);
  assert.deepEqual(p.stop(),{width:240,height:320});
  assert.equal(p.stop(),undefined);
});
test('repeat whole frames, restore original on a larger clear, never oscillate',()=>{
  for(const commands of [[buffer],[clear,text],[draw('drawRGB',[null,0,0,176,220,1])]]){
    const p=new JavaFrameProbe(240,320);
    for(let i=0;i<2;i++)assert.equal(p.frame(commands,mutable),undefined);
    assert.deepEqual(p.frame(commands,mutable),size);
    assert.deepEqual(p.frame([draw('fillRect',[0,0,240,320])],mutable),{width:240,height:320});
    for(let i=0;i<4;i++)assert.equal(p.frame(commands,mutable),undefined);
  }
});
test('immutable images, offsets, partial clips, isolated fills and outside HUD do not resize',()=>{
  for(const commands of [[buffer],[{...buffer,tx:5}],[{...buffer,clip:[0,0,150,200]}],[clear],
    [clear,text,draw('drawString',['status',10,250,20])],[{...clear,target:7}]]){
    const p=new JavaFrameProbe(240,320);
    for(let i=0;i<4;i++)assert.equal(p.frame(commands,commands[0]===buffer?new Set():mutable),undefined);
  }
});
test('only an explicit landscape clip permits swapping axes, sampling is bounded',()=>{
  const p=new JavaFrameProbe(240,320);
  const commands=[draw('fillRect',[0,0,320,240],[0,0,320,240]),text];
  for(let i=0;i<2;i++)assert.equal(p.frame(commands,mutable),undefined);
  assert.deepEqual(p.frame(commands,mutable),{width:320,height:240});
  const q=new JavaFrameProbe(240,320);
  for(let i=0;i<30;i++)q.frame([text],mutable);
  for(let i=0;i<4;i++)assert.equal(q.frame([buffer],mutable),undefined);
});
test('a scroll surface and bottom bar restore the LCD even after a zero-height wrap blit',()=>{
  const p=new JavaFrameProbe(240,320);
  assert.deepEqual(p.frame([{...clear,target:7},{...buffer,clip:[0,0,176,220]}],mutable),size);
  const hidden=draw('drawImage',[7,240,270,0,295,20],[0,295,240,0]);
  const scroll=draw('drawImage',[7,240,270,0,25,20],[0,25,240,270]);
  const bar=draw('fillRect',[0,295,240,25]);
  assert.equal(p.frame([draw('fillRect',[0,0,240,25])],mutable),undefined);
  assert.equal(p.frame([hidden,bar],mutable),undefined);
  assert.equal(p.frame([hidden,scroll,{...bar,target:7}],mutable),undefined);
  assert.equal(p.frame([hidden,scroll,bar],new Set()),undefined);
  assert.deepEqual(p.frame([hidden,scroll,bar],mutable),{width:240,height:320});
});

test('compact game screens can follow a full-size animated launcher',()=>{
  const p=new JavaFrameProbe(240,320);
  for(let i=0;i<45;i++)assert.equal(p.frame([draw('fillRect',[0,0,240,320]),text],mutable),undefined);
  for(let i=0;i<2;i++)assert.equal(p.frame([draw('fillRect',[0,0,176,204]),text],mutable),undefined);
  assert.deepEqual(p.frame([draw('fillRect',[0,0,176,204]),text],mutable),{width:176,height:204});
});

test('only the default portrait clip can grow with independent landscape artwork',()=>{
  const p=new JavaFrameProbe(240,320);
  const rect=draw('fillRect',[0,0,320,240]);
  const centered=draw('drawImage',[8,100,80,160,120,3]);
  for(let i=0;i<4;i++)assert.equal(p.frame([rect,centered],mutable),undefined);
  assert.deepEqual(p.frame([{...rect,deviceClip:true},centered],mutable),{width:320,height:240});
});

test('an early static UI needs a matching clear and image without a separate outside HUD',()=>{
  const p=new JavaFrameProbe(240,320);
  const art=draw('drawImage',[9,128,128,2,2,20]);
  const square=draw('fillRect',[0,0,128,128]);
  assert.equal(p.frame([art],mutable),undefined);
  assert.equal(p.frame([square,art,draw('drawString',['back',3,300,20])],mutable),undefined);
  assert.deepEqual(p.frame([square,art],mutable),{width:128,height:128});
});

test('matching Nokia landscape layout evidence is weaker than a manual choice or JAD',async()=>{
  const png=Buffer.from('89504e470d0a1a0a0000000d4948445200000140000000f0','hex');
  const jar=archive([['META-INF/MANIFEST.MF','MIDlet-1: Test,,Main\r\nMIDlet-Description: Nokia E62\r\nNokia-MIDlet-Original-Display-Size: 240,320\r\nNokia-MIDlet-Target-Display-Size: 320,240'],['ig0004.z',png],['ig0005.z',png]]);
  const store=createRuntimeSettings();
  const resolve=(jad='')=>resolveHandsetScreen('j2me',jar,store.getSnapshot(),{jad});
  assert.equal((await resolve()).resolution,'320x240');
  assert.equal((await resolve('MIDlet-Screen-Size: 176x220')).resolution,'176x220');
  store.update('screen',{resolution:'240x320'});
  assert.equal((await resolve()).resolution,'240x320');
});

test('device clears behind a compact loading message and progress bar keep the chosen frame',()=>{
  const p=new JavaFrameProbe(240,320);
  const full=draw('fillRect',[0,0,240,320]);
  const message=draw('drawString',['加载中',65,120,0]);
  const bar=draw('fillRect',[44,192,89,9]);
  const line=draw('drawLine',[43,192,43,199]);
  assert.deepEqual(p.frame([{...clear,target:7},{...buffer,clip:[0,0,176,220]}],mutable),size);
  assert.equal(p.frame([full,full,message,full,message],mutable),undefined);
  assert.equal(p.frame([full,bar,line],mutable),undefined);
  assert.deepEqual(p.frame([full,bar,line,draw('drawString',['菜单',1,290,0])],mutable),{width:240,height:320});
});

test('short client areas need an exact clip and survive an initial form',()=>{
  for(const height of [116,148]){
    const probe=new JavaFrameProbe(240,320);
    const fill=draw('fillRect',[0,0,128,height]);
    const clip=[0,0,128,height];
    for(let i=0;i<4;i++)assert.equal(probe.frame([fill,text],mutable),undefined);
    assert.equal(probe.showForm(),undefined);
    const page=[{...fill,clip},{...text,clip}];
    for(let i=0;i<2;i++)assert.equal(probe.frame(page,mutable),undefined);
    assert.deepEqual(probe.frame(page,mutable),{width:128,height});
    assert.deepEqual(probe.showForm(),{width:240,height:320});
  }
});
test('active Canvas literal dimensions can size a single splash without trusting artwork',()=>{
  const probe=new JavaFrameProbe(240,320);
  const splash=draw('drawImage',[4,128,96,88,102,3]);
  assert.equal(probe.frame([splash],mutable),undefined);
  assert.equal(probe.frame([{...splash,fixedCanvas:{width:1,height:2}}],mutable),undefined);
  const fixedCanvas={width:176,height:205};
  assert.deepEqual(probe.frame([{...splash,fixedCanvas}],mutable),fixedCanvas);
});
test('standby sidebar moves all visible sprites and clips together, then restores the LCD',()=>{
  const probe=new JavaFrameProbe(240,320);
  const panel=draw('drawImage',[1,60,88,-30,124,0],[0,126,30,88]);
  const icon=draw('drawImage',[2,50,168,-25,70,0],[0,133,25,21]);
  const badge=draw('drawImage',[3,15,15,5,135,0]);
  assert.equal(probe.frame([panel,icon,badge],mutable),undefined);
  const group=[{...panel,homeWidget:true},icon,badge];
  assert.deepEqual(probe.frame(group,mutable),{width:30,height:88});
  assert.equal(probe.offsetY,126);
  assert.deepEqual(group[1].clip,[0,7,25,21]);
  assert.equal(group[1].ty,-126);
  assert.deepEqual(probe.frame([clear],mutable),{width:240,height:320});
  assert.equal(probe.offsetY,0);
});

test('square game surface keeps a softkey row only with all three matching panels',async()=>{
  const store=createRuntimeSettings();
  const panel=(w:number,h:number)=>{
    const data=Buffer.from('89504e470d0a1a0a0000000d494844520000000000000000','hex');
    data.writeUInt32BE(w,16);
    data.writeUInt32BE(h,20);
    return data;
  };
  const entries:[string,string|Buffer][]=[
    ['META-INF/MANIFEST.MF','MicroEdition-Profile: MIDP-1.0'],
    ['help1.png',panel(176,180)],['help2.png',panel(180,180)]
  ];
  const resolve=()=>resolveHandsetScreen('j2me',archive(entries),store.getSnapshot());
  assert.equal((await resolve()).resolution,'240x320');
  entries.push(['move',panel(176,208)]);
  assert.equal((await resolve()).resolution,'180x208');
  store.update('screen',{resolution:'240x320'});
  assert.equal((await resolve()).resolution,'240x320');
});

test('unlisted sizes use explicit Canvas bounds, repeated repaints or a complete buffer',()=>{
  for(const [width,height] of [[128,117],[176,196],[161,207],[240,263]]){
    const bounds=[0,0,width,height],size={width,height};
    for(const page of [[draw('fillRect',bounds,bounds),{...text,clip:bounds}],
        [draw('drawImage',[7,width,height,0,0,20])]]){
      const probe=new JavaFrameProbe(240,320);
      assert.equal(probe.frame(page,mutable),undefined);
      assert.equal(probe.frame(page,mutable),undefined);
      assert.deepEqual(probe.frame(page,mutable),size);
    }
    assert.deepEqual(new JavaFrameProbe(240,320).frame([{...text,fixedCanvas:size}],mutable),size);
  }
});
test('centered writable screens translate clips and touch origin without moving offscreen draws',()=>{
  for(const background of [[],[draw('fillRect',[0,0,240,320])]]){
    const p=new JavaFrameProbe(240,320);
    const offscreen={...text,target:7};
    const page=()=>[offscreen,...background,draw('drawImage',[7,176,196,120,160,3]),
      draw('drawString',['menu',40,70,20],[32,62,176,196])];
    for(let i=0;i<2;i++)assert.equal(p.frame(page(),mutable),undefined);
    const third=page();
    assert.deepEqual(p.frame(third,mutable),{width:176,height:196});
    assert.deepEqual([p.offsetX,p.offsetY],[32,62]);
    assert.equal(third[0],offscreen);
    assert.deepEqual(third.at(-1)?.clip,[0,0,176,196]);
    const fourth=page();
    assert.equal(p.frame(fourth,mutable),undefined);
    assert.equal(fourth.at(-1)?.tx,-32);
    assert.deepEqual(p.frame([...page(),text],mutable),{width:240,height:320});
    assert.deepEqual([p.offsetX,p.offsetY],[0,0]);
  }
});
test('centered art, partial clips, external softkeys and narrow strips never trigger a crop',()=>{
  const surface=draw('drawImage',[7,176,196,120,160,3]);
  for(const page of [[draw('drawImage',[8,176,196,120,160,3])],
    [{...surface,clip:[32,62,176,195]}],[surface,draw('drawString',['menu',32,259,20])],
    [draw('drawRGB',[null,0,0,240,100,1])]]){
    const p=new JavaFrameProbe(240,320);
    for(let i=0;i<5;i++)assert.equal(p.frame(page,mutable),undefined);
  }
});

test('a centered prompt can continue a small unbounded scene after the startup page',()=>{
  const p=new JavaFrameProbe(240,320);
  p.frame([draw('fillRect',[0,0,240,320])],mutable);
  const scene=draw('fillRect',[0,0,128,160]);
  const logo=draw('drawImage',[9,123,123,64,80,3]);
  for(let i=0;i<2;i++)assert.equal(p.frame([scene,logo],mutable),undefined);
  assert.deepEqual(p.frame([scene,draw('drawString',['声音',64,80,33]),
    draw('drawImage',[10,12,12,126,159,40])],mutable),{width:128,height:160});
});
