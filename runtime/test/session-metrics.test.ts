import assert from 'node:assert/strict';
import test from 'node:test';
import {createSessionMetrics,createSessionController} from '../src/platform/player/session-metrics';
import {playerDebugReport} from '../src/platform/player/diagnostics';

test('display updates coalesce within a refresh and suspended intervals never count twice',t=>{
  t.mock.timers.enable({apis:['setInterval']});
  const doc=Object.assign(new EventTarget(),{hidden:false}),win=new EventTarget();
  const pending=new Map<number,()=>void>();
  let next=0,now=0;
  const globals={
    document:doc,window:win,
    requestAnimationFrame(fn:()=>void){pending.set(++next,fn);return next;},
    cancelAnimationFrame(handle:number){pending.delete(handle);},
  };
  for(const [key,value] of Object.entries(globals)){
    const old=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{configurable:true,value});
    t.after(()=>old?Object.defineProperty(globalThis,key,old):Reflect.deleteProperty(globalThis,key));
  }
  const controller=new AbortController();
  const run=createSessionMetrics(controller.signal,{monotonicMs:()=>now,wallMs:()=>-1});
  t.after(()=>controller.abort());
  const count=t.mock.fn();
  run.subscribe(count);
  now=50;run.loaded();
  now=120;run.ready();
  now=150;run.interactive();
  now=160;run.paint();run.paint();
  assert.equal(pending.size,1);
  for(const fn of pending.values())fn();
  pending.clear();
  now=1000;t.mock.timers.tick(1000);
  const s=run.getSnapshot();
  assert.equal(s.loadedMs,50);
  assert.equal(s.readyMs,120);
  assert.equal(s.interactiveMs,150);
  assert.equal(s.firstFrameMs,160);
  assert.equal(s.frames,1);
  assert.equal(s.fps,1);
  run.paint();
  run.pause(true);
  assert.equal(pending.size,0);
  now=2000;win.dispatchEvent(new Event('pagehide'));
  now=3000;run.pause(false);run.paint();
  assert.equal(pending.size,0);
  assert.equal(run.getSnapshot().hidden,true);
  now=4000;win.dispatchEvent(new Event('pageshow'));
  now=5000;t.mock.timers.tick(1000);
  assert.equal(run.getSnapshot().fps,0);
  controller.abort();
  const final=run.getSnapshot();
  assert.equal(final.inactiveMs,3000);
  assert.equal(final.activeMs,2000);
  assert.equal(final.outcome,'stopped');
  const calls=count.mock.callCount();
  win.dispatchEvent(new Event('pagehide'));run.paint();run.finish('failed');run.waiting(true);
  now+=1000;t.mock.timers.tick(1000);
  assert.equal(count.mock.callCount(),calls);
  assert.equal(run.getSnapshot(),final);
  assert.equal(s.activeMs,1000);
});

test('restart cancels only the preceding launch and a late failure cannot overwrite the new report',()=>{
  const controller=createSessionController();
  const previous=controller.start();
  const current=controller.start();
  assert.equal(previous.signal.aborted,true);
  assert.equal(previous.metrics.getSnapshot().outcome,'cancelled');
  previous.metrics.progress({instructions:500});
  previous.metrics.ready();previous.metrics.finish('failed');
  assert.equal(previous.metrics.getSnapshot().outcome,'cancelled');
  assert.equal(current.metrics.getSnapshot().instructions,undefined);
  assert.equal(current.signal.aborted,false);
  current.metrics.loaded();
  current.metrics.finish('failed');
  controller.stop();controller.stop();
  assert.equal(controller.active,false);
  const session=current.metrics.getSnapshot();
  assert.equal(session.outcome,'failed');
  const {text}=playerDebugReport({platform:'S60',title:'test',source:'local',status:'error',session});
  assert.match(text,/文件就绪/);
  assert.match(text,/运行失败/);
  assert.doesNotMatch(text,/内核就绪|首帧|输入就绪|指令采样/);
});

test('already aborted signals leave no live observers',()=>{
  const run=createSessionMetrics(AbortSignal.abort());
  run.ready();run.paint();run.interactive();
  assert.equal(run.getSnapshot().outcome,'cancelled');
  assert.equal(run.getSnapshot().readyMs,undefined);
});
