import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {openSoftware,type SoftwareHost} from '../src/platform/software-session';
import {createRuntimeSettings} from '../src/platform/handset/settings';
import {AudioEngine} from '../src/platform/audio';
import {sha256Hex} from '../src/core/sha256';
import {app} from './mrp-fixture';
import {createSessionMetrics} from '../src/platform/player/session-metrics';
import {createSoftwareController,softwareDebugFields} from '../src/platform/player/software-controller';
import {playerDebugReport} from '../src/platform/player/diagnostics';
import {NES_ENGINE} from '../src/core/nes/rom';
import {NesAudio} from '../src/platform/nes-audio';
import {RemoteHdImagePack} from '../src/platform/remote-hd-image-pack';

function setup(t:TestContext){
  const controller=new AbortController();
  t.after(()=>controller.abort());
  const settings=createRuntimeSettings(),subscriptions=new Set<()=>void>();
  settings.subscribe=fn=>{subscriptions.add(fn);return ()=>subscriptions.delete(fn);};
  const canvas={getBoundingClientRect:()=>({width:0}),getContext:()=>({})} as unknown as HTMLCanvasElement;
  const host:SoftwareHost={
    canvas,settings,signal:controller.signal,resize(){},screenPainted(){},artStatus(){},
    ready(){},note(){},end(){},editor(){},screen(){},commands(){},
  };
  return {host,controller,subscriptions};
}

function audioSupport(t:TestContext){
  const previous=Object.getOwnPropertyDescriptor(globalThis,'AudioContext');
  Object.defineProperty(globalThis,'AudioContext',{configurable:true,value:class {}});
  t.after(()=>previous?Object.defineProperty(globalThis,'AudioContext',previous):Reflect.deleteProperty(globalThis,'AudioContext'));
}

test('host package checks run after audio unlock and before drawing, with cleanup on failure',async t=>{
  audioSupport(t);
  const {host,subscriptions}=setup(t);
  const unlock=t.mock.method(AudioEngine.prototype,'unlock',async()=>{});
  const dispose=t.mock.method(AudioEngine.prototype,'dispose');
  const bytes=app();
  const expected=await sha256Hex(bytes);
  await assert.rejects(openSoftware('mrp',{
    name:'demo',
    async bytes(){assert.equal(unlock.mock.callCount(),1);return bytes.buffer;},
    async verify(hash){assert.equal(hash,expected);throw Error('wrong package');},
  },host),/wrong package/);
  assert.equal(host.canvas.width,undefined);
  assert.equal(dispose.mock.callCount(),1);
  assert.equal(subscriptions.size,0);
});

test('an aborted host never starts or resumes a pending package loader',async t=>{
  const {host,controller,subscriptions}=setup(t);
  const verify=t.mock.fn();
  let signal:AbortSignal|undefined;
  const start=openSoftware('java',{name:'demo',async bytes(token){signal=token;return app();},verify},host);
  controller.abort();
  assert.equal(signal?.aborted,true);
  await assert.rejects(start,{name:'AbortError'});
  assert.equal(verify.mock.callCount(),0);
  assert.equal(subscriptions.size,0);
  const bytes=t.mock.fn(async()=>app());
  await assert.rejects(openSoftware('java',{name:'demo',bytes},host),{name:'AbortError'});
  assert.equal(bytes.mock.callCount(),0);
});

// Keep the real session, audio, renderers and platform adapters. Replace only
// the DOM, worker and database boundary for a host with no React components.
function browser(t:TestContext,autoReady=true){
  const records=new Map<string,unknown>();
  const db={
    onclose(){},
    transaction(){
      const tx={oncomplete(){},objectStore:()=>({
        get(key:string){return {result:records.get(key)};},
        put(value:unknown,key:string){records.set(key,value);return {};},
      })};
      queueMicrotask(()=>tx.oncomplete());
      return tx;
    },
  };
  class Worker {
    sent:Record<string,unknown>[]=[];
    closed=false;
    constructor(){workers.push(this);}
    onmessage(_event:{data:unknown}){}
    postMessage(message:Record<string,unknown>){
      this.sent.push(message);
      if(autoReady&&message.type==='load')queueMicrotask(()=>this.onmessage({data:{type:'ready'}}));
    }
    terminate(){this.closed=true;}
  }
  const workers:Worker[]=[];
  const globals={
    indexedDB:{open(){const req={result:db,onsuccess(){}};queueMicrotask(()=>req.onsuccess());return req;}},
    Worker,ResizeObserver:class {observe(){} disconnect(){}},window:new EventTarget(),
    location:{origin:'https://play.example'},
    document:Object.assign(new EventTarget(),{baseURI:'https://play.example/',documentElement:{lang:'zh'},createElement:()=>({})}),
  };
  for(const [key,value] of Object.entries(globals)){
    const previous=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>previous?Object.defineProperty(globalThis,key,previous):Reflect.deleteProperty(globalThis,key));
  }
  t.after(()=>db.onclose());
  return {workers,records};
}

test('openSoftware waits for a real ready message and cancels an unacknowledged Java launch',async t=>{
  const {workers}=browser(t,false);
  const bytes=new Uint8Array(22);bytes.set([80,75,5,6]);
  for(const platform of ['java','nes','mrp'] as const){
    const {host,controller}=setup(t);
    host.metrics=createSessionMetrics(host.signal);
    const index=workers.length;
    let resolved=false;
    const waiting=openSoftware(platform,{name:'test',bytes:platform==='mrp'?app():bytes},host)
      .then(player=>{resolved=true;return player;});
    while(!workers[index])await new Promise(resolve=>setImmediate(resolve));
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(resolved,false);
    assert.equal(host.metrics.getSnapshot().readyMs,undefined);
    workers[index].onmessage({data:{type:'ready'}});
    const player=await waiting;
    const snapshot=host.metrics.getSnapshot();
    assert.ok(snapshot.interactiveMs!>=snapshot.readyMs!&&snapshot.readyMs!>=snapshot.loadedMs!);
    assert.equal(snapshot.firstFrameMs,undefined);
    player.pause();assert.equal(host.metrics.getSnapshot().paused,true);
    player.resume();assert.equal(host.metrics.getSnapshot().paused,false);
    controller.abort();
    assert.equal(host.metrics.getSnapshot().outcome,'stopped');
  }
  const {host,controller}=setup(t);
  host.metrics=createSessionMetrics(host.signal);
  const waiting=openSoftware('java',{name:'test',bytes},host);
  while(workers.length<4)await new Promise(resolve=>setImmediate(resolve));
  controller.abort();
  await assert.rejects(waiting,{name:'AbortError'});
  assert.equal(host.metrics.getSnapshot().outcome,'cancelled');
  assert.ok(workers.every(worker=>worker.closed));
});

test('the shared HTTP switch gates Java and MRP workers at launch and never provides a missing bridge',async t=>{
  const {workers}=browser(t);
  const {host,controller}=setup(t);
  const jar=new Uint8Array(22);
  jar.set([0x50,0x4b,0x05,0x06]);
  for(const enabled of [false,true]){
    host.settings.update('network',{http:enabled});
    for(const platform of ['java','mrp'] as const){
      await openSoftware(platform,{name:'app',bytes:platform==='java'?jar:app()},
        {...host,httpBridge:'./api/http',onlineByDefault:!enabled});
      assert.equal(workers.at(-1)!.sent[0].httpBridge,enabled?'https://play.example/api/http':null);
    }
  }
  await openSoftware('mrp',{name:'app',bytes:app()},host);
  assert.equal(workers.at(-1)!.sent[0].httpBridge,null);
  await assert.rejects(openSoftware('mrp',{name:'app',bytes:app()},{...host,httpBridge:'https://elsewhere.test/'}),/同源/);
  assert.equal(workers.length,5);
  controller.abort();
  assert.ok(workers.every(worker=>worker.closed));
});

test('MRP snapshots motor access before loading and rejects late or disabled worker requests',async t=>{
  const {workers}=browser(t);
  const vibrate=t.mock.fn(()=>true);
  const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:{vibrate}});
  t.after(()=>original?Object.defineProperty(globalThis,'navigator',original):Reflect.deleteProperty(globalThis,'navigator'));
  for(const [hostEnabled,preference] of [[true,false],[false,true],[true,true]]){
    const {host,controller}=setup(t);
    host.settings.update('device',{vibration:preference});
    await openSoftware('mrp',{name:'game',async bytes(){
      host.settings.update('device',{vibration:!preference});
      return app();
    }},{...host,appVibration:hostEnabled});
    const worker=workers.at(-1)!;
    const allowed=hostEnabled&&preference;
    assert.equal(worker.sent[0].vibration,allowed);
    const request=()=>worker.onmessage({data:{type:'vibrate',requestId:1,ms:1000,expires:Date.now()+1000}});
    request();
    assert.equal(worker.sent.at(-1)!.accepted,allowed);
    controller.abort();
    request();
  }
  assert.deepEqual(vibrate.mock.calls.map(call=>call.arguments),[[1000],[0]]);
});

test('MRP editor replies, exit cleanup and a queued save survive closing and reopening',async t=>{
  const {workers,records}=browser(t);
  const {host,subscriptions}=setup(t);
  const bytes=app(176,208);
  const id='mrp:'+await sha256Hex(bytes);
  const editor=host.editor=t.mock.fn(),end=host.end=t.mock.fn();
  const player=await openSoftware('mrp',new File([bytes],'test.mrp'),host);
  const [worker]=workers;
  assert.deepEqual([host.canvas.width,host.canvas.height],[176,208]);
  assert.equal(worker.sent[0].httpBridge,null);
  worker.onmessage({data:{type:'editor',editor:{id:48}}});
  assert.equal(editor.mock.callCount(),1);
  player.edit!(true,'文字',48);
  assert.deepEqual(worker.sent.at(-1),{type:'editResult',result:{id:48,accepted:true,value:'文字'}});
  const save={version:1,files:{level:[4]},directories:[]};
  worker.onmessage({data:{type:'store',requestId:1,stores:save}});
  worker.onmessage({data:{type:'exited'}});
  worker.onmessage({data:{type:'editor',editor:{id:49}}});
  assert.equal(editor.mock.callCount(),1);
  assert.equal(end.mock.callCount(),1);
  assert.equal(worker.closed,true);
  assert.equal(subscriptions.size,0);
  const second=setup(t);
  await openSoftware('mrp',{name:'renamed',bytes},second.host);
  assert.deepEqual(structuredClone(records.get(id)),save);
  assert.deepEqual(structuredClone(workers[1].sent[0].stores),save);
  second.controller.abort();
  assert.equal(workers[1].closed,true);
  assert.equal(second.subscriptions.size,0);
});

test('Java LCDUI and NES input use the same headless session boundary',async t=>{
  const {workers}=browser(t);
  const java=setup(t),nes=setup(t);
  const screen=java.host.screen=t.mock.fn(),commands=java.host.commands=t.mock.fn();
  const jar=new Uint8Array(22);
  jar.set([0x50,0x4b,0x05,0x06]); // Empty ZIP directory for the screen probe.
  const player=await openSoftware('java',{name:'java',bytes:jar},java.host);
  const [worker]=workers;
  assert.equal(worker.sent[0].sharedCardId,await sha256Hex(jar));
  worker.onmessage({data:{type:'ui',ui:{id:7}}});
  worker.onmessage({data:{type:'commands',commands:[{label:'OK'}]}});
  assert.equal(screen.mock.callCount(),1);
  assert.equal(commands.mock.callCount(),1);
  player.command!(0);
  assert.deepEqual(worker.sent.at(-1),{type:'command',index:0});
  java.controller.abort();
  worker.onmessage({data:{type:'ui'}});
  assert.equal(screen.mock.callCount(),1);
  const game=await openSoftware('nes',{name:'rom',bytes:new Uint8Array()},nes.host);
  game.input(0,true);
  assert.deepEqual(workers[1].sent.at(-1),{type:'input',key:0,pressed:true});
  assert.deepEqual([nes.host.canvas.width,nes.host.canvas.height],[256,240]);
  nes.controller.abort();
  assert.ok(workers.every(w=>w.closed));
  assert.equal(java.subscriptions.size+nes.subscriptions.size,0);
});

test('Java receives device changes only for the opted-in session, never via NES battery RAM or MRP',async t=>{
  const {workers}=browser(t);
  const cell=Object.assign(new EventTarget(),{level:.38,charging:false});
  const method=t.mock.fn(async()=>cell);
  const original=Object.getOwnPropertyDescriptor(globalThis,'navigator');
  const device={getBattery:method as ()=>Promise<typeof cell>};
  Object.defineProperty(globalThis,'navigator',{configurable:true,value:device});
  t.after(()=>original?Object.defineProperty(globalThis,'navigator',original):Reflect.deleteProperty(globalThis,'navigator'));
  const jar=new Uint8Array(22);jar.set([80,75,5,6]);
  for(const platform of ['mrp','nes','java'] as const){
    const {host,controller}=setup(t);
    await openSoftware(platform,{name:'test',bytes:platform==='mrp'?app():jar},{...host,browserBattery:platform!=='java'});
    controller.abort();
  }
  assert.equal(method.mock.callCount(),0);
  async function launch(){
    const {host,controller}=setup(t);
    const metrics=createSessionMetrics(host.signal);
    const player=await openSoftware('java',{name:'sample',bytes:jar},{...host,browserBattery:true,metrics});
    return {messages:workers.at(-1)!.sent,controller,metrics,player};
  }
  const {messages,controller,metrics,player}=await launch();
  assert.equal(metrics.getSnapshot().batterySource,'browser');
  assert.deepEqual(messages[0].battery,{source:'browser',level:.38,charging:false});
  player.pause();
  cell.charging=true;cell.dispatchEvent(new Event('chargingchange'));
  cell.level=.39;cell.dispatchEvent(new Event('levelchange'));
  cell.dispatchEvent(new Event('levelchange'));
  assert.equal(messages.filter(x=>x.type==='battery').length,2);
  assert.deepEqual(messages.at(-1)!.battery,{source:'browser',level:.39,charging:true});
  controller.abort();
  let finish!:(value:typeof cell)=>void;
  device.getBattery=()=>new Promise(resolve=>{finish=resolve;});
  const second=await launch();
  assert.equal(second.metrics.getSnapshot().batterySource,'simulated');
  second.controller.abort();
  finish(cell);await Promise.resolve();
  cell.level=0;cell.dispatchEvent(new Event('levelchange'));
  assert.equal(second.messages.length,1);
  assert.equal(messages.filter(x=>x.type==='battery').length,2);
  device.getBattery=async()=>{throw Error('denied');};
  const third=await launch();
  assert.deepEqual(third.messages[0].battery,{source:'simulated',level:1,charging:false});
  third.controller.abort();
});

test('software controls own NES pause, fast-forward, busy locks, restart and disposal without React',async t=>{
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers}=browser(t);
  const {host,subscriptions}=setup(t);
  const reset=t.mock.fn(),changed=t.mock.fn();
  const unsubscribe=run.subscribe(changed);
  const source={name:'cart',bytes:t.mock.fn(async()=>new Uint8Array())};
  await run.start('nes',source,{...host,reset});
  const first=workers[0],previous=run.getSnapshot();
  const control=run.player;
  assert.equal(previous.active,true);
  assert.deepEqual(previous.size,[256,240]);
  assert.ok(control.current);
  run.setPaused(true);run.setPaused(true);
  assert.equal(previous.metrics!.getSnapshot().paused,true);
  run.setPaused(false);
  run.setFastForward(true);run.setFastForward(true);
  assert.deepEqual(first.sent.slice(1).map(x=>x.type),['pause','resume','fastForward']);
  const fields=Object.fromEntries(softwareDebugFields('nes',run.getSnapshot(),{
    preferences:host.settings.getSnapshot(),image:'original',
  }));
  assert.equal(fields['声音'],'静音');
  assert.equal(fields['运行速度'],'2×');
  await run.slots.select(2);
  const save=run.slots.save();
  assert.equal(run.getSnapshot().busy,true);
  await run.restart();
  run.setPaused(true);run.setFastForward(false);
  assert.equal(workers.length,1);
  assert.equal(run.getSnapshot().fast,true);
  assert.equal(run.getSnapshot().paused,false);
  first.onmessage({data:{type:'requestError',requestId:first.sent.at(-1)!.requestId,message:'not saved'}});
  await save;
  assert.equal(run.getSnapshot().busy,false);
  assert.equal(run.slots.getSnapshot().error,'not saved');
  await run.restart();
  assert.equal(source.bytes.mock.callCount(),2);
  assert.equal(first.closed,true);
  assert.equal(previous.metrics!.getSnapshot().outcome,'stopped');
  assert.equal(run.getSnapshot().fast,false);
  assert.equal(run.slots.getSnapshot().slot,1);
  assert.equal(run.slots.getSnapshot().error,'');
  assert.equal(reset.mock.callCount(),1);
  const latest=run.getSnapshot();
  first.onmessage({data:{type:'error',message:'late'}});
  assert.equal(run.getSnapshot(),latest);
  unsubscribe();
  const count=changed.mock.callCount();
  run.stop();
  assert.equal(control.current,null);
  assert.equal(changed.mock.callCount(),count);
  assert.equal(subscriptions.size,0);
  assert.equal(workers[1].closed,true);
  assert.equal(reset.mock.callCount(),2);
});

test('cancelled software loader cannot overwrite a subsequent session or its terminal report',async t=>{
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers}=browser(t);
  const {host}=setup(t);
  const loader=Promise.withResolvers<Uint8Array>();
  const pending=run.start('java',{name:'old',bytes:()=>loader.promise},host);
  const first=run.getSnapshot();
  assert.equal(first.loading,true);
  run.stop('已取消');
  assert.equal(first.metrics!.getSnapshot().outcome,'cancelled');
  await run.start('mrp',{name:'current',bytes:app()},host);
  const current=run.getSnapshot();
  loader.reject(Error('stale'));
  await pending;
  assert.equal(run.getSnapshot(),current);
  assert.equal(current.title,'current');
  run.setFastForward(true);
  assert.equal(run.getSnapshot().fast,false);
  workers[0].onmessage({data:{type:'exited',message:'normal exit'}});
  assert.equal(run.getSnapshot().active,false);
  assert.equal(run.getSnapshot().status,'normal exit');
  assert.equal(current.metrics!.getSnapshot().outcome,'exited');
  await run.start('java',{name:'bad file',bytes:async()=>{throw Error('invalid package');}},host);
  assert.equal(run.getSnapshot().status,'invalid package');
  assert.match(run.getSnapshot().errorStack!,/invalid package/);
  assert.equal(run.getSnapshot().metrics!.getSnapshot().outcome,'failed');
  assert.equal(run.getSnapshot().softwareId,undefined);
  assert.equal(run.getSnapshot().diagnostics,undefined);
});

test('guest stack survives failure and clears on the next launch',async t=>{
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers}=browser(t);
  const {host}=setup(t);
  const source={name:'probe',bytes:app()};
  await run.start('mrp',source,host);
  workers[0].onmessage({data:{type:'error',message:'fault',stack:'at main'}});
  assert.equal(run.getSnapshot().errorStack,'at main');
  await run.start('mrp',source,host);
  assert.equal(run.getSnapshot().errorStack,undefined);
});

test('Java bytecode and MRP ARM samples keep allocation charges separate from live heap usage',async t=>{
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers}=browser(t);
  const {host}=setup(t);
  const jar=new Uint8Array(22);jar.set([80,75,5,6]);
  for(const platform of ['java','mrp'] as const){
    await run.start(platform,{name:'demo',bytes:platform==='java'?jar:app()},host);
    const worker=workers.at(-1)!;
    assert.equal(worker.sent[0].reportProgress,true);
    const progress=platform==='java'?{instructions:31,allocatedBytes:524288}
      :{instructions:42,appHeap:{capacity:8388608,used:1048576,peak:2097152}};
    worker.onmessage({data:{type:'progress',progress}});
    run.setPaused(true);
    const state=run.getSnapshot();
    const fields=softwareDebugFields(platform,state,{preferences:host.settings.getSnapshot(),image:'original'});
    const session=state.metrics!.getSnapshot();
    assert.equal(session.instructions,progress.instructions);
    const report=playerDebugReport({platform,status:state.status,title:'demo',source:'local',fields,session});
    assert.doesNotMatch(report.text,/模拟 RAM|主线程堆/);
    if(platform==='java'){
      assert.match(report.text,/累计分配　0.50 MiB/);
      assert.doesNotMatch(report.text,/应用堆/);
    }else{
      assert.match(report.text,/应用堆　1.00 MiB · 峰值 2.00 MiB/);
      assert.doesNotMatch(report.text,/累计分配/);
    }
  }
});

test('NES playback exports the live state, validates legacy imports and leaves numbered slots untouched',async t=>{
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers,records}=browser(t);
  const {host}=setup(t);
  const bytes=new Uint8Array([1,2,3]);
  await run.start('nes',{name:'cart',bytes},host);
  const [worker]=workers;
  const {slots}=run;
  await slots.select(2);
  let backup:Blob|undefined;
  const pending=slots.exportSave(blob=>{backup=blob;});
  const snapshot={engine:NES_ENGINE,state:{value:51}};
  const request=worker.sent.at(-1)!;
  assert.equal(request.type,'snapshot');
  assert.equal(run.getSnapshot().busy,true);
  worker.onmessage({data:{type:'result',requestId:request.requestId,snapshot}});
  await pending;
  const parsed=JSON.parse(await backup!.text());
  assert.deepEqual(parsed,{format:'retro-nes-state',version:1,sha256:await sha256Hex(bytes),name:'cart',snapshot});
  const wrongRom=new File([JSON.stringify({...parsed,sha256:'f'.repeat(64)})],'wrong.json');
  await slots.importSave(wrongRom);
  assert.match(slots.getSnapshot().error,/不属于当前软件版本/);
  assert.equal(worker.sent.at(-1),request);
  const oversized={size:16*1024*1024+1} as File;
  await slots.importSave(oversized);
  assert.match(slots.getSnapshot().error,/16 MB/);
  const restoring=slots.importSave(new File([backup!],'old.json'));
  await new Promise(resolve=>setImmediate(resolve));
  const restore=worker.sent.at(-1)!;
  assert.equal(restore.type,'restore');
  assert.deepEqual(restore.snapshot,snapshot);
  worker.onmessage({data:{type:'result',requestId:restore.requestId}});
  await restoring;
  assert.equal(slots.getSnapshot().slot,2);
  assert.equal(slots.getSnapshot().canLoad,false);
  assert.equal(slots.getSnapshot().error,'');
  assert.equal(records.size,0);
  assert.equal(run.getSnapshot().busy,false);
});

test('host pack preparation uses the verified cartridge hash, cancels with the session and unlocks audio on demand',async t=>{
  audioSupport(t);
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers}=browser(t);
  const {host}=setup(t);
  const unlock=t.mock.method(NesAudio.prototype,'unlock',async()=>{});
  const source={name:'cart',bytes:new Uint8Array([1,2,3])};
  const hash=await sha256Hex(source.bytes);
  const prepare=Promise.withResolvers<boolean>();
  const pack=new RemoteHdImagePack(hash,new URL('https://play.example/'));
  const dispose=t.mock.method(pack,'dispose');
  let loading:AbortSignal|undefined;
  const starting=run.start('nes',source,{...host,
    createImagePack(id,signal,report){
      assert.equal(id,hash);
      loading=signal;
      report('preparing');
      return {imagePack:pack,prepare:()=>prepare.promise};
    },
  });
  while(!loading&&run.getSnapshot().loading)await new Promise(resolve=>setImmediate(resolve));
  assert.equal(run.getSnapshot().artStatus,'preparing');
  run.stop();
  assert.equal(loading!.aborted,true);
  assert.equal(dispose.mock.callCount(),1);
  prepare.resolve(true);
  await starting;
  assert.equal(workers.length,0);
  const screenPainted=t.mock.fn();
  const putImageData=t.mock.fn();
  host.canvas.getContext=(()=>({createImageData:(width:number,height:number)=>({
    width,height,data:new Uint8ClampedArray(width*height*4),
  }),putImageData})) as unknown as typeof host.canvas.getContext;
  await run.start('nes',source,{...host,screenPainted});
  const player=run.player.current!;
  await player.unlockAudio!();
  assert.equal(unlock.mock.callCount(),3);
  assert.equal(screenPainted.mock.callCount(),0);
  workers[0].onmessage({data:{type:'frame',rgba:new Uint8ClampedArray(256*240*4)}});
  assert.equal(putImageData.mock.callCount(),1);
  assert.equal(screenPainted.mock.callCount(),1);
  run.stop();
  await player.unlockAudio!();
  assert.equal(unlock.mock.callCount(),3);
});

test('disabled speaker survives unmute, new gestures and fast-forward without opening Web Audio',async t=>{
  audioSupport(t);
  browser(t);
  const unlock=t.mock.method(AudioEngine.prototype,'unlock',async()=>{});
  const nes=t.mock.method(NesAudio.prototype,'unlock',async()=>{});
  for(const platform of ['java','mrp','nes'] as const){
    const {host,controller,subscriptions}=setup(t);
    const jar=new Uint8Array(22);jar.set([80,75,5,6]);
    const player=await openSoftware(platform,{name:'test',bytes:platform==='mrp'?app():jar},{...host,browserAudio:false});
    host.settings.update('audio',{muted:false,volume:100});
    for(const listener of subscriptions)listener();
    player.setFastForward?.(true);
    player.setFastForward?.(false);
    await player.unlockAudio!();
    controller.abort();
    assert.equal(subscriptions.size,0);
  }
  assert.equal(unlock.mock.callCount()+nes.mock.callCount(),0);
});

test('Java preserves private phone files across exits without ever mounting the shared FAT volume',async t=>{
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers,records}=browser(t);
  const {host}=setup(t);
  const bytes=new Uint8Array(22);bytes.set([80,75,5,6]);
  const source={name:'example.jar',bytes},hash=await sha256Hex(bytes);
  const descriptor=t.mock.fn((_hash:string)=>'MIDlet-Screen-Size: 176x208');
  const onViewport=t.mock.fn(),onFiles=t.mock.fn(),onExit=t.mock.fn();
  const java={descriptor,onViewport,onFiles,midlet:'example.Main',privateFiles:true};
  await run.start('java',source,{...host,java,onExit});
  const worker=workers[0],load=worker.sent[0];
  assert.deepEqual([load.width,load.height,load.midlet,load.jad],[176,208,java.midlet,'MIDlet-Screen-Size: 176x208']);
  assert.equal(descriptor.mock.calls[0].arguments[0],hash);
  assert.equal(load.sharedCardId,undefined);
  assert.equal(run.getSnapshot().metrics!.getSnapshot().cardAccess,'private');
  const viewport={height:186,title:'Menu'};
  worker.onmessage({data:{type:'viewport',viewport}});
  assert.deepEqual(onViewport.mock.calls[0].arguments,[viewport]);
  const path='/MemoryCard/save.bin';
  const file={directory:false,hidden:false,readable:true,writable:true,modified:10,data:Uint8Array.of(9)};
  worker.onmessage({data:{type:'files',requestId:3,files:{[path]:file}}});
  worker.onmessage({data:{type:'exited'}});
  await run.flushSaves();
  assert.equal(onExit.mock.callCount(),1);
  assert.equal(onFiles.mock.callCount(),1,'no callbacks from a closed session');
  assert.deepEqual([...records.keys()],['files:'+hash]);
  await run.start('java',source,{...host,sharedCard:false});
  const next=workers[1].sent[0];
  assert.equal(next.sharedCardId,undefined);
  assert.deepEqual((next.files as Record<string,unknown>)[path],file);
  await run.start('java',source,host);
  assert.equal(workers[2].sent[0].sharedCardId,hash);
  assert.equal(workers[2].sent[0].files,undefined);
  assert.equal(run.getSnapshot().metrics!.getSnapshot().cardAccess,'on-demand');
});

test('MRP honors host launch options, validates writes and flushes queued private files on guest exit',async t=>{
  const run=createSoftwareController();
  t.after(()=>run.stop());
  const {workers,records}=browser(t);
  const {host}=setup(t);
  const bytes=app(),hash=await sha256Hex(bytes);
  const id='mrp:'+hash;
  const log=t.mock.fn(),onExit=t.mock.fn(),onScreenResolved=t.mock.fn();
  const renderScale=t.mock.fn(()=>2);
  await run.start('mrp',{name:'probe',bytes},{...host,
    language:'zh-CN',mrpEntry:'app.ext',fallbackResolution:'176x208',
    renderScale,log,onExit,onScreenResolved,
  });
  const [worker]=workers;
  const launch=worker.sent[0];
  assert.equal(launch.entry,'app.ext');
  assert.equal(launch.language,'zh-CN');
  assert.deepEqual([launch.width,launch.height],[176,208]);
  assert.equal(onScreenResolved.mock.calls[0].arguments[0],hash);
  assert.ok(renderScale.mock.callCount()>0);
  worker.onmessage({data:{type:'log',message:'MRP sample'}});
  assert.equal(log.mock.calls[0].arguments[0],'MRP sample');
  worker.onmessage({data:{type:'store',requestId:2,stores:{version:1,files:{bad:[300]},directories:[]}}});
  await run.flushSaves();
  assert.match(String(worker.sent.at(-1)!.error),/MRP 存档文件无效/);
  assert.equal(records.size,0);
  const stores={version:1,files:{score:[16,0,0,0]},directories:[]};
  worker.onmessage({data:{type:'store',requestId:3,stores}});
  worker.onmessage({data:{type:'exited'}});
  await run.flushSaves();
  assert.equal(onExit.mock.callCount(),1);
  assert.deepEqual(structuredClone(records.get(id)),stores);
  assert.equal(run.getSnapshot().metrics!.getSnapshot().outcome,'exited');
  records.set(id,{version:2});
  await run.start('mrp',{name:'probe',bytes},host);
  assert.equal(run.getSnapshot().metrics!.getSnapshot().outcome,'failed');
  assert.match(run.getSnapshot().status,/MRP 存档格式无效/);
  assert.equal(workers.length,1);
});
