import assert from 'node:assert/strict';
import test from 'node:test';
import {AudioEngine} from '../src/platform/audio';
import {NesAudio} from '../src/platform/nes-audio';

function graph(){
  class Node {
    target?:Node;
    connect(target:Node){this.target=target;}
    disconnect(){this.target=undefined;}
  }
  class Gain extends Node {
    gain={value:0,setValueAtTime(value:number){this.value=value;}};
  }
  class Source extends Node {
    buffer!:{channels:Float32Array[];rate:number;duration:number};
    onended:(()=>void)|null=null;
    when=-1;
    stopped=false;
    start(at:number){this.when=at;}
    stop(){this.stopped=true;}
  }
  const sources:Source[]=[],gains:Gain[]=[];
  const context={
    destination:new Node(),currentTime:1,state:'running',
    createGain(){const gain=new Gain();gains.push(gain);return gain;},
    createBuffer(count:number,frames:number,rate:number){
      const channels=Array.from({length:count},()=>new Float32Array(frames));
      return {channels,rate,duration:frames/rate,getChannelData:(i:number)=>channels[i]};
    },
    createBufferSource(){const source=new Source();sources.push(source);return source;},
    close(){this.state='closed';},
  };
  return {context,sources,gains};
}
const chunk={action:'pcm',id:1,serial:1,rate:8000,channels:1,level:50,samples:Float32Array.of(1,-1,.5,0)};
const stop={action:'pcm-stop',id:1,serial:1};

test('interleaved PCM uses the existing master and schedules consecutive buffers at their native rates',()=>{
  const {context,sources,gains}=graph();
  const audio=new AudioEngine({context:context as unknown as AudioContext,autoTimer:false});
  audio.handle(chunk);
  audio.handle({...chunk,channels:2,rate:48000,level:110,samples:Float32Array.of(-1,.5,.25,2,NaN,Infinity)});
  assert.equal(gains.length,1);
  assert.equal(gains[0].target,context.destination);
  assert(sources.every(s=>s.target===gains[0]));
  assert.deepEqual(sources[0].buffer.channels,[Float32Array.of(.5,-.5,.25,0)]);
  assert.deepEqual(sources[1].buffer.channels,[Float32Array.of(-1,.25,0),Float32Array.of(.5,1,0)]);
  assert.equal(sources[0].when,1.025);
  assert.equal(sources[1].when,1.025+4/8000);
  assert.equal(sources[1].buffer.duration,3/48000);
  audio.setMuted(true);audio.setVolume(35);
  assert.equal(gains[0].gain.value,0);
  audio.setMuted(false);assert.equal(gains[0].gain.value,.35);
  sources[0].onended!();
  assert.equal(sources[0].target,undefined);
  audio.handle(stop);
  assert(!sources[0].stopped);
  assert(sources[1].stopped&&!sources[1].target&&!sources[1].onended);
  audio.dispose();
  assert(!gains[0].target);
  assert.equal(context.state,'closed');
});

test('PCM drops locked, invalid and oversized buffers and releases streams on pause, switch, stop and disposal',()=>{
  const {context,sources}=graph();
  const audio=new AudioEngine({context:context as unknown as AudioContext,autoTimer:false});
  context.state='suspended';audio.handle(chunk);context.state='running';
  for(const invalid of [{rate:7999},{rate:48001},{channels:3},{level:NaN},{samples:new Float32Array(2001)},
    {channels:2,samples:new Float32Array(3)},{samples:[]},{samples:new Float32Array()}])audio.handle({...chunk,...invalid});
  assert.equal(sources.length,0);
  audio.handle({...chunk,samples:new Float32Array(2000)});
  assert.equal(sources[0].buffer.duration,.25);
  audio.handle({...chunk,serial:2});
  assert(sources[0].stopped);
  audio.handle(stop);audio.handle(chunk);
  assert.equal(sources.length,2);
  assert(!sources[1].stopped);
  audio.handle({...chunk,id:2});audio.handle({...stop,serial:2});
  assert(sources[1].stopped&&!sources[2].stopped);
  audio.pause();audio.handle(chunk);
  assert.equal(sources.length,3);
  assert(sources[2].stopped);
  context.currentTime=5;audio.resume();audio.handle(chunk);
  assert.equal(sources[3].when,5.025);
  audio.beginSession(()=>assert.fail('PCM must not report guest playback completion'));
  assert(sources[3].stopped);
  for(let id=1;id<=9;id++)audio.handle({...chunk,id});
  assert.equal(sources.length,12);
  sources[4].onended!();audio.handle({...chunk,id:9});
  assert.equal(sources.length,13);
  audio.dispose();audio.handle(chunk);
  assert.equal(sources.length,13);
  assert(sources.every(s=>!s.target&&!s.onended));
});

test('NES retains its 48 kHz stereo graph, 25 ms lead, 150 ms backlog reset and bounded source count',async t=>{
  const {context,sources,gains}=graph();
  const original=Object.getOwnPropertyDescriptor(globalThis,'AudioContext');
  Object.defineProperty(globalThis,'AudioContext',{configurable:true,value:class {constructor(){return context;}}});
  t.after(()=>{if(original)Object.defineProperty(globalThis,'AudioContext',original);else Reflect.deleteProperty(globalThis,'AudioContext');});
  const audio=new NesAudio(()=>{});
  const pcm=new Float32Array(4800*2);
  audio.push(pcm);assert.equal(sources.length,0);
  await audio.unlock();
  audio.push(pcm);audio.push(pcm);audio.push(pcm);
  assert.equal(gains.length,1);
  assert.equal(sources[0].buffer.channels.length,2);
  assert.equal(sources[0].buffer.rate,48000);
  assert.equal(sources[1].when,1.025+.1);
  assert(sources[0].stopped&&sources[1].stopped);
  assert.equal(sources[2].when,1.025);
  audio.clear();
  for(let i=0;i<33;i++)audio.push(Float32Array.of(0,0));
  assert.equal(sources.filter(s=>s.target).length,1);
  audio.dispose();audio.push(pcm);
  assert(sources.every(s=>!s.target&&!s.onended));
});
