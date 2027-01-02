// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createVibrationBridge} from '../src/core/handset/vibration';
import {VM} from '../src/core/j2me/vm';
import {installLibrary} from '../src/core/j2me/library';
import {installMIDP} from '../src/core/j2me/midp';
import {J2meCore} from '../src/platform/j2me';
import {AudioEngine} from '../src/platform/audio';

function runtime(vibrate?:(ms:number)=>boolean|Promise<boolean>){
  const vm=new VM({properties:{},files:new Map(),midlets:[]},{vibrate});
  installLibrary(vm);
  installMIDP(vm);
  const method=(signature:string)=>vm.natives.get(signature)!.fn;
  const nokia='com/nokia/mid/ui/DeviceControl.';
  return {vm,pulse:method('javax/microedition/lcdui/Display.vibrate(I)Z'),
    light:method('javax/microedition/lcdui/Display.flashBacklight(I)Z'),
    start:method(nokia+'startVibra(IJ)V'),stop:method(nokia+'stopVibra()V')};
}

test('Display and Nokia respect absent motors, validation, cancellation and actual host responses',async()=>{
  const off=runtime();
  assert.equal(off.pulse(null,[100]),0);
  assert.equal(off.start(null,[50,100n]),undefined);
  assert.equal(off.stop(null,[]),undefined);
  const pulses:number[]=[];
  const {vm,pulse,light,start,stop}=runtime(async ms=>{
    pulses.push(ms);
    if(ms===11)throw Error('Unavailable');
    return ms!==13;
  });
  assert.throws(()=>pulse(null,[-1]));
  assert.throws(()=>light(null,[-1]));
  for(const args of [[-1,10n],[101,10n],[100,-1n]])assert.throws(()=>start(null,args));
  assert.equal(light(null,[100]),0);
  assert.equal(await pulse(null,[2001]),0);
  await start(null,[100,2n**60n]);
  assert.deepEqual(pulses,[]);
  for(const [ms,response] of [[11,0],[13,0],[2000,1],[0,1]])assert.equal(await pulse(null,[ms]),response);
  await start(null,[100,30n]);
  await stop(null,[]);
  await start(null,[0,50n]);
  vm.natives.get('javax/microedition/midlet/MIDlet.notifyPaused()V')!.fn(null,[]);
  assert.equal(await pulse(null,[10]),0);
  assert.deepEqual(pulses,[11,13,2000,0,30,0,0,0]);
});

test('Java native thread waits for the matching motor acknowledgement and resumes on failure',async t=>{
  t.mock.timers.enable({apis:['setTimeout']});
  const requests:{requestId:number;ms:number;expires:number}[]=[];
  const bridge=createVibrationBridge((type,payload)=>{
    assert.equal(type,'vibrate');
    requests.push(payload);
  });
  const {vm}=runtime(bridge.vibrate);
  const display='javax/microedition/lcdui/Display';
  const thread=vm.spawn(display,'vibrate','(I)Z',vm.object(display),[123]);
  vm.tick(1);
  assert.equal(thread.nativeWait,true);
  assert.equal(requests[0].ms,123);
  assert.ok(requests[0].expires>Date.now());
  const a=bridge.vibrate(45),b=bridge.vibrate(67);
  bridge.acknowledge({requestId:requests[2].requestId,accepted:false});
  assert.equal(await b,false);
  assert.equal(thread.nativeWait,true);
  bridge.acknowledge({requestId:requests[0].requestId,accepted:true});
  await thread.nativePromise;
  assert.equal(thread.nativeWait,false);
  assert.equal(thread.result,1);
  t.mock.timers.tick(1000);
  assert.equal(await a,false);
  const pending=bridge.vibrate(89);
  bridge.cancel();
  bridge.acknowledge({requestId:requests[3].requestId,accepted:true});
  assert.equal(await pending,false);
  const failed=createVibrationBridge(()=>{throw Error('Disconnected');});
  assert.equal(await failed.vibrate(90),false);
});

test('Java adapter cancels on pause, background, failure or shutdown and drops old worker requests',async t=>{
  const workers:FakeWorker[]=[],pulses:number[]=[];
  class FakeWorker {
    sent:Record<string,unknown>[]=[];
    constructor(){workers.push(this);}
    postMessage(message:Record<string,unknown>){this.sent.push(message);}
    onmessage(_event:{data:unknown}){}
    terminate(){}
    request(expires=Date.now()+1000){
      this.onmessage({data:{type:'vibrate',ms:1000,requestId:1,expires}});
      return this.sent.at(-1)?.accepted;
    }
  }
  const document=Object.assign(new EventTarget(),{hidden:false});
  for(const [key,value] of Object.entries({Worker:FakeWorker,document,
      navigator:{vibrate:(ms:number)=>{pulses.push(ms);return true;}}})){
    const original=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value,configurable:true});
    t.after(()=>original?Object.defineProperty(globalThis,key,original):Reflect.deleteProperty(globalThis,key));
  }
  const core=new J2meCore(()=>{},new AudioEngine(()=>{}));
  const load=async(vibration?:boolean)=>{
    await core.load(new Uint8Array(),{width:240,height:320,language:'zh',vibration});
    return workers.at(-1)!;
  };
  const disabled=await load();
  assert.equal(disabled.sent[0].vibration,false);
  assert.equal(disabled.request(),false);
  const first=await load(true);
  assert.equal(first.sent[0].vibration,true);
  assert.equal(first.request(0),false);
  assert.equal(first.request(),true);
  core.pause();
  assert.equal(first.request(),false);
  core.resume();
  const next=await load(true);
  assert.equal(next.request(),true);
  document.hidden=true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(next.request(),false);
  document.hidden=false;
  const failed=await load(true);
  assert.equal(failed.request(),true);
  failed.onmessage({data:{type:'error'}});
  assert.equal(failed.request(),false);
  const last=await load(true);
  assert.equal(last.request(),true);
  core.stop();
  const count=last.sent.length;
  last.request();
  assert.equal(last.sent.length,count);
  assert.deepEqual(pulses,[1000,0,1000,0,1000,0,1000,0]);
});
