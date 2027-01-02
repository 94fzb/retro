import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import test,{type TestContext} from 'node:test';
import {inspectSymbian,runSymbian,runSymbianOnCanvas,testSymbian} from '../src/symbian';
import {createSessionMetrics} from '../src/platform/player/session-metrics';
import {AudioEngine} from '../src/platform/audio';

const file=new File([],'sample.sisx'),exe='sample.exe',network={httpBridge:'/api/http'};
const frame={width:1,height:1,rgba:new Uint8ClampedArray(4)};

function setup(t:TestContext){
  let now=0,terminated=0,serial=0;
  const paints=new Map<number,FrameRequestCallback>();
  t.mock.timers.enable({apis:['setTimeout']});
  t.mock.method(performance,'now',()=>now);
  const controller=new AbortController(),{signal}=controller;
  const page=new EventTarget(),location=new URL('https://example.org/');
  const doc=Object.assign(new EventTarget(),{hidden:false,baseURI:location.href});
  const posts:unknown[]=[];
  let worker:FakeWorker;
  class FakeWorker {
    constructor(){worker=this;}
    onmessage=(_event:{data:unknown})=>{};
    postMessage(message:unknown){posts.push(message);}
    terminate(){terminated++;}
  }
  const original={Worker:globalThis.Worker,document:globalThis.document,window:globalThis.window,
    location:globalThis.location,requestAnimationFrame:globalThis.requestAnimationFrame,
    cancelAnimationFrame:globalThis.cancelAnimationFrame};
  Object.assign(globalThis,{Worker:FakeWorker,document:doc,window:page,location,
    requestAnimationFrame(fn:FrameRequestCallback){paints.set(++serial,fn);return serial;},
    cancelAnimationFrame(id:number){paints.delete(id);}});
  t.after(()=>Object.assign(globalThis,original));
  const send=(data:unknown)=>worker.onmessage({data});
  const tick=(ms:number)=>{now+=ms;t.mock.timers.tick(ms);};
  async function active(ms:number){
    tick(ms);
    await Promise.resolve();
    assert.equal(terminated,0,'Worker stopped early at '+now+' ms');
  }
  function clean(){
    assert.equal(terminated,1);
    assert.equal(paints.size,0);
    assert.equal(getEventListeners(signal,'abort').length,0);
    assert.equal(getEventListeners(doc,'visibilitychange').length,0);
    for(const name of ['pagehide','pageshow'])assert.equal(getEventListeners(page,name).length,0);
  }
  async function timeout(done:Promise<unknown>,remaining:number){
    await active(remaining-1);
    tick(1);
    await assert.rejects(done,/超时/);
    clean();
  }
  const visible=(value:boolean)=>{doc.hidden=!value;doc.dispatchEvent(new Event('visibilitychange'));};
  const render=()=>{
    assert.ok(paints.size);
    for(const [id,fn] of [...paints])if(paints.delete(id))fn(now);
  };
  return {signal,controller,send,active,timeout,clean,visible,page,render,posts};
}

test('S60 disabled browser audio ignores guest sound and user unlock after unmuting',async t=>{
  const {signal,controller,send,clean}=setup(t);
  const unlock=t.mock.method(AudioEngine.prototype,'unlock',async()=>{});
  const handle=t.mock.method(AudioEngine.prototype,'handle',()=>{});
  const mute=t.mock.method(AudioEngine.prototype,'setMuted');
  const metrics=createSessionMetrics(signal);
  const session=runSymbian(file,exe,signal,()=>{},undefined,undefined,undefined,{browserAudio:false,metrics});
  session.setMuted(false);
  session.unlockAudio();
  send({audio:{action:'start'}});
  assert.equal(unlock.mock.callCount(),0);
  assert.equal(handle.mock.callCount(),0);
  assert.equal(mute.mock.calls.at(-1)!.arguments[0],true);
  send({tick:true,frame});
  assert.equal(metrics.getSnapshot().audioOutput,'unavailable');
  assert.equal(metrics.getSnapshot().cardAccess,'private');
  controller.abort();
  await assert.rejects(session.done,{name:'AbortError'});
  clean();
});

test('S60 inspection keeps only its remaining timeout after a hidden tab resumes',async t=>{
  const {signal,active,visible,send,timeout}=setup(t);
  visible(false);
  const done=inspectSymbian(file,signal);
  await active(60000);
  visible(true);
  await active(17000);
  visible(false);
  await active(180000);
  visible(true);
  send({startupInstructions:500000}); // Package inspection never executes guest code.
  await timeout(done,3000);
});

test('S60 online probe renews 40 seconds only for increasing instruction counts',async t=>{
  const {signal,send,active,timeout}=setup(t);
  const done=testSymbian(file,exe,signal,undefined,network);
  for(const startupInstructions of [1_000_000,2_000_000]){
    await active(30000);
    send({startupInstructions});
  }
  await active(39000);
  for(const startupInstructions of [2_000_000,1_000_000,0,NaN,Infinity,2_000_000.5,'3000000'])send({startupInstructions});
  send({network:{status:200,bytes:1}});
  await timeout(done,1000);
});

test('S60 startup image extends the offline deadline once',async t=>{
  const {signal,send,active,timeout}=setup(t);
  const onStartupFrame=t.mock.fn();
  const {done}=runSymbian(file,exe,signal,()=>{},undefined,undefined,undefined,{onStartupFrame});
  await active(15000);
  send({startupFrame:frame});
  await active(15000);
  send({startupFrame:frame});
  assert.equal(onStartupFrame.mock.callCount(),1);
  await timeout(done,5000);
});

test('S60 startup progress cannot exceed two foreground minutes across page suspension',async t=>{
  const {signal,active,send,page,visible,timeout}=setup(t);
  const {done}=runSymbian(file,exe,signal,()=>{});
  for(let i=1;i<=7;i++){
    await active(15000);
    send({startupInstructions:i*1_000_000});
    if(i===3){
      page.dispatchEvent(new Event('pagehide'));
      visible(false);
      visible(true); // The document event can precede pageshow on restore.
      await active(90000);
      visible(false);
      page.dispatchEvent(new Event('pageshow'));
      await active(90000);
      visible(true);
    }
  }
  await timeout(done,15000);
});

for(const online of [false,true]){
  test('S60 waits for paint without a timer and ignores startup progress after tick, online='+online,async t=>{
    const {signal,active,send,posts,render,visible,timeout}=setup(t);
    const progress:number[]=[];
    const {done}=runSymbian(file,exe,signal,()=>{},undefined,undefined,online?network:undefined,
      {onStartupProgress:n=>progress.push(n)});
    for(const startupInstructions of [0,500000,500000,250000,1000000])send({startupInstructions});
    send({tick:true,frame});
    visible(false);
    visible(true);
    await active(180000);
    render();
    assert.equal(posts.length,2);
    await active(online?39000:19000);
    send({startupInstructions:3_000_000});
    send({startupFrame:frame});
    assert.deepEqual(progress,[500000,1000000]);
    await timeout(done,1000);
  });
}

test('S60 cancellation discards the pending animation and detaches the Worker',async t=>{
  const {signal,controller,send,clean,posts}=setup(t);
  const metrics=createSessionMetrics(signal);
  const {done}=runSymbian(file,exe,signal,()=>assert.fail('paint after abort'),undefined,undefined,undefined,{metrics});
  send({tick:true,frame});
  controller.abort();
  await assert.rejects(done,{name:'AbortError'});
  assert.equal(posts.length,1);
  assert.equal(metrics.getSnapshot().outcome,'cancelled');
  assert.equal(metrics.getSnapshot().firstFrameMs,undefined);
  clean();
});

test('S60 editor may wait indefinitely before returning to a successful run',async t=>{
  const {signal,active,send,render,clean}=setup(t);
  let submit:((accepted:boolean,value:string)=>void)|undefined;
  const {done}=runSymbian(file,exe,signal,()=>{},undefined,(_,reply)=>{submit=reply;});
  send({tick:true,editor:{id:1}});
  render();
  await active(180000);
  assert.ok(submit);
  submit(false,'');
  await active(19000);
  send({result:{exitCode:0}});
  assert.equal((await done).exitCode,0);
  clean();
});

test('S60 Canvas separates splash, scheduler readiness and the first interactive frame',async t=>{
  const {signal,controller,send,render,active,clean,posts}=setup(t);
  t.after(()=>controller.abort());
  const original=Object.getOwnPropertyDescriptor(globalThis,'ImageData');
  Object.defineProperty(globalThis,'ImageData',{configurable:true,value:class {}});
  t.after(()=>original?Object.defineProperty(globalThis,'ImageData',original):Reflect.deleteProperty(globalThis,'ImageData'));
  const metrics=createSessionMetrics(signal),stages:string[]=[];
  const paint=t.mock.fn();
  const canvas={getContext:()=>({putImageData:paint})} as unknown as HTMLCanvasElement;
  const done=runSymbianOnCanvas(file,exe,signal,canvas,{metrics,onStage:stage=>stages.push(stage)});
  assert.equal((posts[0] as {monitorMemory:boolean}).monitorMemory,true);
  await active(10);
  send({startupInstructions:500000});
  send({startupFrame:frame});
  assert.equal(metrics.getSnapshot().instructions,500000);
  assert.equal(metrics.getSnapshot().firstFrameMs,10);
  assert.equal(metrics.getSnapshot().readyMs,undefined);
  await active(5);
  const ram={used:32,peak:48,capacity:64};
  send({memory:{ram}});
  send({tick:true,frame:{...frame,rgba:new Uint8ClampedArray(4).fill(255)}});
  render();
  send({tick:true});
  render();
  assert.equal(metrics.getSnapshot().ram?.peak,48);
  assert.equal(metrics.getSnapshot().readyMs,15);
  assert.equal(metrics.getSnapshot().interactiveMs,undefined);
  assert.deepEqual(stages,['startup']);
  await active(6);
  send({tick:true,frame});
  render();
  assert.equal(metrics.getSnapshot().interactiveMs,21);
  assert.deepEqual(stages,['startup','running']);
  render();
  send({result:{exitCode:0,instructions:900000}});
  await done;
  assert.equal(paint.mock.callCount(),2);
  assert.equal(metrics.getSnapshot().frames,2);
  assert.equal(metrics.getSnapshot().instructions,900000);
  assert.equal(metrics.getSnapshot().outcome,'exited');
  clean();
});

test('S60 editor wait, manual pause and page visibility suspend one shared clock',async t=>{
  const {signal,controller,send,render,active,clean,visible}=setup(t);
  t.after(()=>controller.abort());
  const metrics=createSessionMetrics(signal);
  let submit:((accepted:boolean,value:string)=>void)|undefined;
  const session=runSymbian(file,exe,signal,()=>{},undefined,(_,reply)=>{submit=reply;},undefined,{metrics});
  await active(10);
  send({tick:true,frame});
  render();
  send({tick:true,editor:{id:1}});
  render();
  assert.equal(metrics.getSnapshot().waiting,true);
  await active(100);
  session.pause();
  visible(false);
  await active(200);
  submit!(false,'');
  visible(true);
  assert.equal(metrics.getSnapshot().paused,true);
  assert.equal(metrics.getSnapshot().waiting,false);
  await active(100);
  session.resume();
  controller.abort();
  await assert.rejects(session.done,{name:'AbortError'});
  const snapshot=metrics.getSnapshot();
  assert.equal(snapshot.inactiveMs,400);
  assert.equal(snapshot.activeMs,10);
  assert.equal(snapshot.outcome,'stopped');
  clean();
});

test('S60 early guest failure never reports an interactive session',async t=>{
  const {signal,controller,send,clean}=setup(t);
  t.after(()=>controller.abort());
  const metrics=createSessionMetrics(signal);
  const session=runSymbian(file,exe,signal,()=>{},undefined,undefined,undefined,{metrics});
  send({result:{reason:'unsupported service',instructions:125}});
  await session.done;
  const snapshot=metrics.getSnapshot();
  assert.equal(snapshot.outcome,'failed');
  assert.equal(snapshot.instructions,125);
  assert.equal(snapshot.firstFrameMs,undefined);
  assert.equal(snapshot.interactiveMs,undefined);
  clean();
});

test('S60 reports a failed display binding even when its private worker lifetime is aborted',async t=>{
  const {signal,controller,clean}=setup(t);
  t.after(()=>controller.abort());
  const metrics=createSessionMetrics(signal),detach=t.mock.fn();
  const canvas={getContext:()=>({})} as unknown as HTMLCanvasElement;
  await assert.rejects(runSymbianOnCanvas(file,exe,signal,canvas,{metrics,binding:{
    display:()=>({}),onEditor(){},attach(){throw Error('display unavailable');},detach,
  }}),/display unavailable/);
  assert.equal(signal.aborted,false);
  assert.equal(metrics.getSnapshot().outcome,'failed');
  assert.equal(detach.mock.callCount(),1);
  clean();
});
