// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createRuntimeSettings,handsetAppAccess,createArtworkChoice,selectImageMode,setSharpDrawing,effectiveImageMode} from '../src/platform/handset/settings';
import {openHandsetDevices} from '../src/platform/handset/browser-devices';
import {NesAudio} from '../src/platform/nes-audio';

function replaceGlobal(t:TestContext,key:string,value:unknown){
  const original=Object.getOwnPropertyDescriptor(globalThis,key);
  Object.defineProperty(globalThis,key,{configurable:true,value});
  t.after(()=>original?Object.defineProperty(globalThis,key,original):Reflect.deleteProperty(globalThis,key));
}

const policy={httpBridge:'./api/http',appVibration:true};
test('HD needs a per-file choice for local MRP even when another player saved HD',()=>{
  const settings=createRuntimeSettings(),choice=createArtworkChoice();
  const file=new File(['a'],'game.mrp'),other=new File(['b'],'game.mrp');
  const mode=(source:File)=>effectiveImageMode('mrp',settings.getSnapshot().display,choice.allows(source));
  selectImageMode(settings,'hd','java');
  assert.equal(mode(file),'xbr');
  assert.equal(choice.forFile(file).enabled,false);
  choice.forFile(file).onChange(true);
  selectImageMode(settings,'hd','mrp');
  assert.equal(mode(file),'hd');
  assert.equal(mode(other),'xbr');
  choice.clear();
  assert.equal(mode(file),'xbr');
  setSharpDrawing(settings,false);
  assert.equal(mode(file),'original');
  selectImageMode(settings,'hd','nes');
  assert.equal(settings.getSnapshot().display.sharp,false);
  selectImageMode(settings,'hd','s60');
  assert.equal(settings.getSnapshot().display.sharp,true);
});

test('app vibration defaults off and persists independently of legacy, touch and HTTP choices',t=>{
  replaceGlobal(t,'navigator',{vibrate:()=>true});
  const key='retro-runtime:preferences:v1';
  const values=new Map<string,string>();
  replaceGlobal(t,'localStorage',{
    getItem:(id:string)=>values.get(id)??null,
    setItem:(id:string,json:string)=>values.set(id,json),
  });
  for(const vibration of [undefined,'true',1,null,{}]){
    values.set(key,JSON.stringify({mrp:{vibration:true},j2me:{gameKeyVibration:true},
      network:{http:false,httpBridge:'./bad'},device:{vibration,sharedCard:true},sharedCard:true}));
    const settings=createRuntimeSettings();
    assert.equal(settings.getSnapshot().device,undefined);
    assert.deepEqual(settings.getSnapshot().mrp,{vibration:true});
    assert.equal(handsetAppAccess('s60',settings.getSnapshot(),policy).vibration.enabled,false);
    assert.equal(handsetAppAccess('mrp',settings.getSnapshot(),policy).vibration.enabled,false);
    assert.equal(handsetAppAccess('java',settings.getSnapshot(),policy).vibration.enabled,false);
    settings.update('device',{vibration:true});
    settings.update('j2me',{gameKeyVibration:false});
    const saved=JSON.parse(values.get(key)!);
    assert.deepEqual(saved.device,{vibration:true});
    assert.deepEqual(saved.network,{http:false});
    assert.equal('sharedCard' in saved,false);
    const reopened=createRuntimeSettings();
    for(const platform of ['s60','mrp','java'] as const){
      const access=handsetAppAccess(platform,reopened.getSnapshot(),policy);
      assert.equal(access.vibration.enabled,true);
      assert.equal(access.httpBridge,null);
    }
    reopened.update('device',{vibration:false});
    reopened.update('network',{http:true});
    const access=handsetAppAccess('mrp',createRuntimeSettings().getSnapshot(),policy);
    assert.equal(access.httpBridge,policy.httpBridge);
    assert.equal(access.vibration.enabled,false);
  }
});

test('app access requires platform, host and browser support even with saved preferences',t=>{
  const device:{vibrate?:()=>boolean}={};
  replaceGlobal(t,'navigator',device);
  const preferences={device:{vibration:true},network:{http:true}};
  assert.deepEqual(handsetAppAccess('mrp',preferences,policy).vibration,
    {supported:true,available:false,allowed:true,enabled:false});
  device.vibrate=()=>true;
  for(const platform of ['s60','mrp','java'] as const){
    const unconfigured=handsetAppAccess(platform,preferences);
    assert.equal(unconfigured.httpBridge,null);
    assert.equal(unconfigured.vibration.available,false);
    assert.equal(handsetAppAccess(platform,preferences,{appVibration:false}).vibration.enabled,false);
    assert.equal(handsetAppAccess(platform,preferences,{appVibration:true}).vibration.enabled,true);
    assert.equal(handsetAppAccess(platform,{},policy).http.enabled,true);
  }
  for(const platform of ['nes','firmware'] as const){
    const access=handsetAppAccess(platform,preferences,policy);
    assert.equal(access.vibration.supported,false);
    assert.equal(access.vibration.enabled,false);
    assert.equal(access.http.enabled,false);
  }
});

test('audio distinguishes browser support, host availability and effective mute without opening a graph',t=>{
  let opens=0;
  class Context {constructor(){opens++;}}
  replaceGlobal(t,'AudioContext',Context);
  replaceGlobal(t,'webkitAudioContext',undefined);
  const preferences={audio:{volume:42,muted:false}};
  for(const platform of ['java','mrp','nes','s60','firmware'] as const){
    const audio=handsetAppAccess(platform,preferences).audio;
    assert.deepEqual(audio,{supported:true,available:true,allowed:true,enabled:true,volume:42,muted:false});
    for(const quiet of [{volume:42,muted:true},{volume:0,muted:false}]){
      assert.deepEqual(handsetAppAccess(platform,{audio:quiet}).audio,
        {...audio,allowed:false,enabled:false,volume:quiet.volume,muted:true});
    }
    assert.deepEqual(handsetAppAccess(platform,preferences,{browserAudio:false}).audio,
      {...audio,available:false,enabled:false,muted:true});
  }
  assert.equal(handsetAppAccess('nes',preferences,{}, {fastForward:true}).audio.muted,true);
  assert.equal(handsetAppAccess('nes',preferences).audio.enabled,true);
  assert.equal(opens,0);
  Object.defineProperty(globalThis,'AudioContext',{value:undefined});
  assert.deepEqual(handsetAppAccess('java',preferences,{browserAudio:true}).audio,
    {supported:true,available:false,allowed:true,enabled:false,volume:42,muted:true});
});

test('NES and the device probe agree on WebKit audio and dispose a single graph',async t=>{
  const resume=t.mock.fn(),close=t.mock.fn();
  const gain={gain:{value:0},connect(){}};
  replaceGlobal(t,'AudioContext',undefined);
  replaceGlobal(t,'webkitAudioContext',class {
    state='suspended';
    createGain(){return gain;}
    async resume(){resume();this.state='running';}
    close=close;
  });
  assert.equal(handsetAppAccess('nes',{}).audio.available,true);
  const output:string[]=[];
  const speaker=new NesAudio(value=>output.push(value));
  speaker.mute(true);
  await speaker.unlock();
  await speaker.unlock();
  assert.equal(output.at(-1),'已静音');
  assert.equal(gain.gain.value,0);
  speaker.mute(false);
  assert.equal(gain.gain.value,.7);
  assert.equal(output.at(-1),'声音已开启');
  speaker.dispose();
  speaker.dispose();
  assert.equal(resume.mock.callCount(),1);
  assert.equal(close.mock.callCount(),1);
});

test('S60 needs a per-run card choice, while regular Java and firmware preserve the shared default',t=>{
  const open=t.mock.fn();
  replaceGlobal(t,'indexedDB',{open});
  const mount={sharedCard:true};
  const ignored={device:{vibration:true,sharedCard:true},sharedCard:true};
  assert.deepEqual(handsetAppAccess('s60',ignored,mount).sharedCard,
    {supported:true,available:true,allowed:false,enabled:false});
  assert.equal(handsetAppAccess('s60',{},undefined,mount).sharedCard.enabled,true);
  assert.equal(handsetAppAccess('s60',{}).sharedCard.enabled,false);
  for(const platform of ['java','firmware'] as const){
    assert.equal(handsetAppAccess(platform,{}).sharedCard.enabled,true);
    assert.equal(handsetAppAccess(platform,{},mount,{privateFiles:true}).sharedCard.enabled,false);
  }
  for(const platform of ['java','s60','firmware'] as const){
    assert.equal(handsetAppAccess(platform,{},{sharedCard:false},mount).sharedCard.enabled,false);
  }
  for(const platform of ['nes','mrp'] as const){
    assert.equal(handsetAppAccess(platform,{},mount,mount).sharedCard.supported,false);
  }
  assert.equal(open.mock.callCount(),0);
  Object.defineProperty(globalThis,'indexedDB',{get(){throw new DOMException('denied','SecurityError');}});
  assert.equal(handsetAppAccess('s60',{},mount,mount).sharedCard.available,false);
});

test('battery probes respect host opt-in and supported guests without querying the battery',t=>{
  const getBattery=t.mock.fn();
  const browser={getBattery};
  replaceGlobal(t,'navigator',browser);
  assert.equal(handsetAppAccess('java',{}).battery.enabled,false);
  assert.equal(handsetAppAccess('java',{},{browserBattery:true}).battery.enabled,true);
  for(const platform of ['s60','firmware'] as const){
    assert.equal(handsetAppAccess(platform,{}).battery.enabled,true);
    assert.equal(handsetAppAccess(platform,{},{browserBattery:false}).battery.enabled,false);
  }
  for(const platform of ['nes','mrp'] as const){
    assert.equal(handsetAppAccess(platform,{},{browserBattery:true}).battery.supported,false);
  }
  Object.defineProperty(browser,'getBattery',{get(){throw new Error('blocked');}});
  assert.equal(handsetAppAccess('s60',{}).battery.available,false);
  assert.equal(getBattery.mock.callCount(),0);
});

test('firmware with host-disabled devices has a transient SD card and simulated battery only',async t=>{
  const open=t.mock.fn(),getBattery=t.mock.fn(),close=t.mock.fn();
  replaceGlobal(t,'indexedDB',{open});
  replaceGlobal(t,'navigator',{getBattery});
  const output={unlock:t.mock.fn(async()=>{}),playEncoded:t.mock.fn(async()=>{}),tone:t.mock.fn(),silence(){},close};
  const messages:string[]=[];
  const devices=await openHandsetDevices('RM-303',msg=>messages.push(msg),output,
    {sharedCard:false,browserAudio:false,browserBattery:false});
  assert.match(messages[0],/临时卡/);
  assert.equal(devices.battery.read().source,'simulated');
  assert.equal(devices.sd.command(7,1<<16)?.length,1);
  devices.sd.command(17,0);
  assert.equal(devices.sd.transfer(1),0xeb);
  await devices.audio.unlock();
  devices.audio.tone([100],0);
  await devices.audio.playEncoded(new Uint8Array());
  await devices.close();
  for(const action of [open,getBattery,output.tone,output.unlock,output.playEncoded])assert.equal(action.mock.callCount(),0);
  assert.equal(close.mock.callCount(),1);
});
