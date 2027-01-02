import assert from 'node:assert/strict';
import test from 'node:test';
import {openWav,readWav} from '../src/core/symbian/wav';
import {parseWave} from '../src/core/j2me/audio-formats';

function chunk(id:string,data:Buffer,pad=true){
  const header=Buffer.alloc(8);
  header.write(id);
  header.writeUInt32LE(data.length,4);
  return Buffer.concat([header,data,Buffer.alloc(pad?data.length%2:0)]);
}
function wave(...chunks:Buffer[]){
  return chunk('RIFF',Buffer.concat([Buffer.from('WAVE'),...chunks]),false);
}
function format(codec=1,bits=8,channels=1,rate=11025,length=16){
  const fmt=Buffer.alloc(length),align=channels*bits/8;
  fmt.writeUInt16LE(codec);
  fmt.writeUInt16LE(channels,2);
  fmt.writeUInt32LE(rate,4);
  fmt.writeUInt32LE(rate*align,8);
  fmt.writeUInt16LE(align,12);
  fmt.writeUInt16LE(bits,14);
  if(length>=18)fmt.writeUInt16LE(length-18,16);
  return fmt;
}

test('WAV counts only frames, with or without a final pad and with optional fact and LIST chunks',()=>{
  const expected={sampleRate:11025,channels:1,bitRate:88200};
  for(const pad of [true,false]){
    const bytes=wave(chunk('fmt ',format()),chunk('data',Buffer.alloc(4781),pad));
    const slice=Buffer.concat([Buffer.alloc(3),bytes]).subarray(3);
    assert.deepEqual(readWav(slice),{...expected,durationUs:433651});
  }
  const bytes=wave(chunk('JUNK',Buffer.alloc(3)),chunk('fmt ',format(1,8,1,11025,18)),
    chunk('fact',Buffer.of(0x9a,0x21,0,0)),chunk('data',Buffer.alloc(8602)),chunk('LIST',Buffer.alloc(24)));
  assert.deepEqual(readWav(bytes),{...expected,durationUs:780227});
});

test('WAV supports multichannel PCM, float, G.711 and extensible PCM containers',()=>{
  for(const [codec,bits] of [[1,16],[1,24],[1,32],[3,32],[3,64],[6,8],[7,8],[0xfffe,32]]){
    const fmt=format(codec,bits,2,48000,codec===0xfffe?40:18);
    if(codec===0xfffe){
      fmt.writeUInt16LE(24,18);
      fmt.set(Buffer.from('0100000000001000800000aa00389b71','hex'),24);
    }
    const bytes=wave(chunk('fmt ',fmt),chunk('data',Buffer.alloc(48*2*bits/8)));
    assert.deepEqual(readWav(bytes),{sampleRate:48000,channels:2,bitRate:48000*2*bits,durationUs:1000});
  }
});

test('WAV rejects truncated containers, ambiguous chunks and inconsistent or unsupported formats',()=>{
  const fmt=chunk('fmt ',format()),data=chunk('data',Buffer.alloc(3)),ok=wave(fmt,data);
  for(let end=0;end<ok.length;end++)assert.throws(()=>readWav(ok.subarray(0,end)),/WAV/);
  for(const bad of [wave(fmt),wave(data),wave(fmt,fmt,data),wave(fmt,data,data),wave(fmt,chunk('data',Buffer.alloc(0))),
    wave(fmt,data,Buffer.alloc(3)),wave(chunk('fmt ',Buffer.alloc(15)),data),wave(chunk('fmt ',Buffer.alloc(17)),data)])
    assert.throws(()=>readWav(bad),/WAV/);
  for(const offset of [0,8,16,40]){
    const bad=Buffer.from(ok);
    bad.writeUInt32LE(0xffffffff,offset);
    assert.throws(()=>readWav(bad),/WAV/);
  }
  const extra=format(1,8,1,11025,18),badRate=format(),badAlign=format();
  extra.writeUInt16LE(10,16);
  badRate.writeUInt32LE(1,8);
  badAlign.writeUInt16LE(2,12);
  for(const bad of [extra,badRate,badAlign,format(1,8,0),format(1,8,1,0),format(1,16),
    format(0x55),format(3,8),format(0xfffe),format(0xfffe,8,1,11025,40)])
    assert.throws(()=>readWav(wave(chunk('fmt ',bad),data)),/WAV/);
});

test('CMda emits only a detached-safe canonical WAV, without LIST, JUNK or trailing bytes',()=>{
  const body=wave(chunk('LIST',Buffer.from('private')),chunk('fmt ',format(1,8,1,8000,18)),
    chunk('JUNK',Buffer.of(1,2,3)),chunk('data',Buffer.alloc(3,128),false));
  const input=Buffer.concat([Buffer.alloc(5),body,Buffer.from('trailing')]).subarray(5);
  const {audio,metadata}=openWav(input,3);
  assert.deepEqual(metadata,readWav(input));
  assert.equal(audio!.samples,3);
  const sent=structuredClone(audio!.bytes,{transfer:[audio!.bytes.buffer]});
  assert.equal(audio!.bytes.length,0);
  assert.deepEqual(input.subarray(0,body.length),body);
  assert.deepEqual(Buffer.from(sent),wave(chunk('fmt ',format(1,8,1,8000)),chunk('data',Buffer.alloc(3,128))));
  assert.deepEqual(parseWave(sent).samples![0],Float32Array.of(0,0,0));
});

test('CMda transports extensible PCM, G.711 and float WAVs through the shared PCM decoder',()=>{
  for(const [codec,bits] of [[1,8],[1,16],[1,24],[1,32],[3,32],[3,64],[6,8],[7,8],[0xfffe,32]]){
    const fmt=format(codec,bits,2,48000,codec===0xfffe?40:18);
    if(codec===0xfffe){
      fmt.writeUInt16LE(24,18);
      fmt.set(Buffer.from('0100000000001000800000aa00389b71','hex'),24);
    }
    const samples=Buffer.alloc(4*bits/8,codec===1&&bits===8?128:0);
    if(codec===6)samples.set([0xd5,0x55,0xaa,0x2a]);
    if(codec===7)samples.set([0xff,0x7f,0x80,0x00]);
    if(codec===3&&bits===64){samples.writeDoubleLE(0.25,0);samples.writeDoubleLE(-0.25,8);}
    const input=wave(chunk('fmt ',fmt),chunk('data',samples));
    const {audio,metadata}=openWav(input,4);
    assert.deepEqual(metadata,readWav(input));
    assert.equal(audio!.samples,4);
    const decoded=parseWave(audio!.bytes);
    assert.equal(decoded.frames,2);
    assert.equal(decoded.sampleRate,48000);
    const [left,right]=decoded.samples!;
    if(codec===6){
      assert.deepEqual(left,Float32Array.of(8/32768,32256/32768));
      assert.deepEqual(right,Float32Array.of(-8/32768,-32256/32768));
    }else if(codec===7){
      assert.deepEqual(left,Float32Array.of(0,32124/32768));
      assert.deepEqual(right,Float32Array.of(0,-32124/32768));
    }else if(codec===3&&bits===64){
      assert.deepEqual(left,Float32Array.of(0.25,0));
      assert.deepEqual(right,Float32Array.of(-0.25,0));
    }else assert(decoded.samples!.every(channel=>channel.every(value=>value===0)));
  }
});

test('unsupported output rates, channels, non-finite floats and budget limits preserve virtual timing only',()=>{
  const invalid=Buffer.alloc(4);
  invalid.writeFloatLE(NaN);
  const limit=4*1024*1024;
  for(const [fmt,data] of [
    [format(3,32),invalid],[format(1,8,3),Buffer.alloc(3)],
    [format(1,8,1,7999),Buffer.of(128)],[format(1,8,1,96001),Buffer.of(128)],
    [format(7,8),Buffer.alloc(limit/2,255)],[format(),Buffer.alloc(limit-43,128)],
  ]){
    const input=wave(chunk('fmt ',fmt),chunk('data',data));
    assert.deepEqual(openWav(input,limit),{metadata:readWav(input),audio:undefined});
  }
  const input=wave(chunk('fmt ',format()),chunk('data',Buffer.alloc(limit-44,128)));
  assert.equal(openWav(input).audio,undefined);
  assert.equal(openWav(input,limit-45).audio,undefined);
  assert.equal(openWav(input,limit-44).audio!.bytes.byteLength,limit);
});
