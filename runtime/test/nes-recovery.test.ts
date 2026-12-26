import test from 'node:test';
import assert from 'node:assert/strict';
import {NesHardware} from '../src/core/nes/hardware.js';
import {NesMachine} from '../src/core/nes/machine.js';
import {NesCore, type NesMessage} from '../src/platform/nes.js';
import {NesAudio} from '../src/platform/nes-audio.js';
import {makeNesFixture} from './nes-fixture.js';

test('NES save errors reject one request without ending or resuming the game',async t=>{
  // Use the actual Worker message handler and ROM, with an in-process transport.
  t.mock.timers.enable({apis:['setTimeout']});
  let client:LocalWorker;
  const scope={
    onmessage:(_event:{data:unknown})=>{},
    postMessage(data:NesMessage){client.onmessage({data});},
  };
  class LocalWorker {
    onmessage=(_event:{data:NesMessage})=>{};
    constructor(){client=this;}
    postMessage(data:unknown){scope.onmessage({data:structuredClone(data)});}
    terminate(){scope.onmessage({data:{type:'pause'}});}
  }
  const original={Worker:globalThis.Worker,self:globalThis.self};
  Object.assign(globalThis,{Worker:LocalWorker,self:scope});
  t.after(()=>Object.assign(globalThis,original));
  await import('../src/core/nes/nes-worker.js');
  const events:string[]=[];
  const audio=new NesAudio(()=>{});
  const push=t.mock.method(audio,'push',()=>{});
  const core=new NesCore(data=>events.push(data.type),audio);
  t.after(()=>core.dispose());
  await core.load(makeNesFixture(),{width:256,height:240});

  const saved=await core.snapshot();
  const frameCount=()=>events.filter(type=>type==='frame').length;
  const before=frameCount();
  await assert.rejects(core.restore({...saved,state:{}}),/结构/);
  t.mock.timers.tick(50);
  assert.ok(frameCount()>before);

  core.pause();
  const paused=frameCount();
  const progress=await core.snapshot();
  await assert.rejects(core.restore({...saved,engine:'outdated'}),/版本/);
  t.mock.timers.tick(50);
  assert.equal(frameCount(),paused);
  assert.deepEqual(await core.snapshot(),progress);
  const fromJSON=NesHardware.prototype.fromJSON;
  t.mock.method(NesHardware.prototype,'fromJSON',function(this:NesHardware,state){
    fromJSON.call(this,state);
    throw Error('restore interrupted');
  },{times:1});
  await assert.rejects(core.restore(saved),/restore interrupted/);
  assert.deepEqual(await core.snapshot(),progress);

  const capture=t.mock.method(NesMachine.prototype,'snapshot',()=>{throw Error('capture failed');});
  await assert.rejects(core.snapshot(),/capture failed/);
  capture.mock.restore();
  await core.restore(saved);
  assert.ok(events.includes('restoredFrame'));
  assert.ok(!events.includes('error'));
  core.resume();
  assert.ok(frameCount()>paused);
  const step=t.mock.method(NesMachine.prototype,'step');
  const played=push.mock.callCount();
  core.pause();
  core.setFastForward(true);
  core.resume();
  assert.equal(step.mock.callCount(),2);
  assert.equal(push.mock.callCount(),played);
  core.pause();
  await core.restore(saved);
  core.setFastForward(false);
  core.resume();
  assert.equal(step.mock.callCount(),3);
  assert.equal(push.mock.callCount(),played+1);

  // A failed rollback leaves no trustworthy machine state and remains fatal.
  t.mock.method(NesHardware.prototype,'fromJSON',()=>{throw Error('rollback failed');});
  await assert.rejects(core.restore(saved),/无法恢复/);
  assert.equal(events.at(-1),'error');
  await assert.rejects(core.snapshot(),/尚未运行/);
});
