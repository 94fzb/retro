import test from 'node:test';
import assert from 'node:assert/strict';
import {createToneOutput} from '../src/platform/handset/audio';
import {createRuntimeSettings} from '../src/platform/handset/settings';

function audioGraph(){
  class Node {
    target?:Node;
    connect(target:Node){this.target=target;}
    disconnect(){this.target=undefined;}
  }
  class Voice extends Node {
    frequency={value:0};
    startAt?:number;
    stopAt?:number;
    start(at=0){this.startAt=at;}
    stop(at=0){this.stopAt=at;}
  }
  class Gain extends Node {
    gain={value:1,setValueAtTime(value:number){this.value=value;}};
  }
  const gains:Gain[]=[],tones:Voice[]=[],recordings:Voice[]=[];
  const destination=new Node();
  const context={
    destination,currentTime:1,state:'suspended',
    createGain(){const gain=new Gain();gains.push(gain);return gain;},
    createOscillator(){const voice=new Voice();tones.push(voice);return voice;},
    createBufferSource(){const source=new Voice();recordings.push(source);return source;},
    async decodeAudioData(){return {};},
    async resume(){this.state='running';},
    async close(){this.state='closed';},
  };
  return {context:context as unknown as AudioContext,destination,gains,tones,recordings};
}

test('firmware tones and decoded clips follow the same live gain without changing guest timing',async()=>{
  const {context,destination,gains,tones,recordings}=audioGraph();
  const settings=createRuntimeSettings();
  const audio=createToneOutput(context,undefined,settings);
  settings.update('audio',{volume:35,muted:true});
  await audio.unlock();
  audio.tone([440,660],100);
  const master=gains.find(gain=>gain.target===destination)!;
  assert.equal(master.gain.value,0);
  assert.equal(tones[0].target?.target,master);
  assert.equal(tones[1].target?.target,master);
  const decoding=audio.playEncoded(Uint8Array.of(1));
  settings.update('audio',{muted:false});
  await decoding;
  assert.equal(recordings[0].target,master);
  assert.equal(master.gain.value,.35);
  audio.tone([220],350);
  assert.equal(tones[0].stopAt,1.25);
  assert.equal(tones[2].startAt,1.25);
  settings.update('audio',{muted:true,volume:90});
  assert.equal(master.gain.value,0);
  assert.equal(tones[2].stopAt,undefined);
  assert.equal(recordings[0].stopAt,undefined);
  settings.update('audio',{muted:false});
  assert.equal(master.gain.value,.9);
  const late=audio.playEncoded(Uint8Array.of(2));
  audio.close();
  audio.close();
  await late;
  settings.update('audio',{volume:0});
  assert.equal(master.gain.value,.9);
  assert.equal(context.state,'closed');
  assert.equal(recordings.length,1);
  assert([...gains,...tones,...recordings].every(node=>!node.target));
});

test('legacy firmware callers keep their original audio levels without a settings store',async()=>{
  const {context,destination,gains,recordings}=audioGraph();
  const audio=createToneOutput(context);
  await audio.unlock();
  await audio.playEncoded(Uint8Array.of(3));
  audio.tone([400],0);
  assert.equal(gains.length,1);
  assert.equal(gains[0].gain.value,.12);
  assert.equal(gains[0].target,destination);
  assert.equal(recordings[0].target,destination);
  audio.close();
});
