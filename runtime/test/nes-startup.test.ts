import test, {type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {NesCore, type NesMessage} from '../src/platform/nes.js';
import {NesAudio} from '../src/platform/nes-audio.js';
import type {NesDisplay} from '../src/platform/nes-renderer.js';

const key = 'b:' + '0'.repeat(64);
const atlas = {source: {width:16,height:16} as ImageBitmap, keys:[key], factor:2};
function setup(t: TestContext) {
  t.mock.timers.enable({apis:['setTimeout']});
  const messages:{type:string; keys?:string[]}[] = [];
  const events:string[] = [];
  const output:number[][] = [];
  const workers:FakeWorker[] = [];
  class FakeWorker {
    onmessage = (_event:{data:NesMessage})=>{};
    constructor(){workers.push(this);}
    postMessage(data:{type:string; keys?:string[]}) {
      messages.push(structuredClone(data));
      if(data.type==='load') {
        this.onmessage({data:{type:'ready'}});
        // Boot frames can be blank and carry no tile map.
        this.onmessage({data:{type:'frame',rgba:new Uint8ClampedArray(256*240*4),samples:new Float32Array(2)}});
      }
    }
    terminate() {}
  }
  const context = {
    drawImage(){},
    getImageData:()=>({data:new Uint8ClampedArray(16*16*4)}),
    createImageData:(width:number,height:number)=>({width,height,data:new Uint8ClampedArray(width*height*4)}),
    putImageData:({width,height}:ImageData)=>output.push([width,height]),
  };
  const canvas = {getContext:()=>context} as unknown as HTMLCanvasElement;
  const original = {Worker:globalThis.Worker,document:globalThis.document};
  Object.assign(globalThis,{Worker:FakeWorker,document:{createElement:()=>canvas}});
  t.after(()=>Object.assign(globalThis,original));
  const audio = new NesAudio(()=>{});
  const push = t.mock.method(audio,'push',()=>{});
  const core = new NesCore(data=>events.push(data.type),audio);
  t.after(()=>core.dispose());
  const dispose = t.mock.fn();
  const load = (nesAtlases:NonNullable<NesDisplay['imagePack']>['nesAtlases'],imageMode:NesDisplay['imageMode']='hd') =>
    core.load(new Uint8Array(),{width:256,height:240,display:{canvas,imageMode,imagePack:{nesAtlases,dispose}}});
  return {core,workers,load,events,messages,output,push,dispose};
}

test('NES waits for HD before starting the Worker, its timeout, video and audio',async t=>{
  const {load,workers,events,messages,output,push} = setup(t);
  const pack = Promise.withResolvers<typeof atlas[]>();
  const start = load(()=>pack.promise);
  t.mock.timers.tick(16000);
  assert.equal(workers.length,0);
  assert.deepEqual(events,[]);
  assert.equal(push.mock.callCount(),0);
  pack.resolve([atlas]);
  await start;
  assert.deepEqual(messages.map(m=>m.type),['load']);
  assert.deepEqual(messages[0].keys,[key]);
  assert.deepEqual(events,['ready','frame']);
  assert.deepEqual(output,[[512,480]]);
  assert.equal(push.mock.callCount(),1);
});

test('NES late atlas completion cannot start or change a replacement session',async t=>{
  const {load,workers,messages,output,dispose} = setup(t);
  const pack = Promise.withResolvers<typeof atlas[]>();
  const old = load(()=>pack.promise);
  await load(async()=>[],'original');
  assert.equal(dispose.mock.callCount(),1);
  pack.resolve([atlas]);
  await old;
  assert.equal(workers.length,1);
  assert.equal(messages.length,1);
  assert.equal(messages[0].keys,undefined);
  assert.deepEqual(output,[[256,240]]);
});

test('NES starts in native resolution on missing or undecodable artwork',async t=>{
  const {load,messages,output} = setup(t);
  await load(async()=>[]);
  await load(async()=>{throw Error('invalid bitmap');});
  assert.deepEqual(messages.map(m=>m.keys),[undefined,undefined]);
  assert.deepEqual(output,[[256,240],[256,240]]);
});

test('NES original mode skips artwork and a live switch reuses the running Worker',async t=>{
  const {load,core,workers,messages} = setup(t);
  const read = t.mock.fn(async()=>[atlas]);
  await load(read,'original');
  assert.equal(read.mock.callCount(),0);
  core.setImageMode('hd');
  await Promise.resolve();
  core.setImageMode('original');
  core.setImageMode('hd');
  assert.equal(workers.length,1);
  assert.equal(read.mock.callCount(),1);
  assert.deepEqual(messages.map(m=>m.type),['load','tiles','tiles','tiles']);
  assert.deepEqual(messages.map(m=>m.keys),[undefined,[key],[],[key]]);
});

