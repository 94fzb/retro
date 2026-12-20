import {parseMidi} from './midi.js';
import {parseNokiaTone} from './nokia-tone.js';

export const MIDI_TYPES=['audio/midi','audio/x-midi','audio/mid','audio/sp-midi'];
export const WAV_TYPES=['audio/wav','audio/x-wav','audio/wave'];
export const AAC_TYPES=['audio/aac','audio/aacp','audio/x-aac'];
export const AUDIO_TYPES=[...MIDI_TYPES,...WAV_TYPES,...AAC_TYPES,'audio/amr'];

// ADTS declares sample rate and raw data blocks for each AAC frame.
function parseAdts(bytes: Uint8Array<ArrayBuffer>){
  const rates=[96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];
  if(!bytes?.length || bytes.length>4*1024*1024)throw Error('AAC 文件大小无效');
  let start=0;
  if(bytes[0]===73 && bytes[1]===68 && bytes[2]===51){
    if(bytes.length<10 || bytes.slice(6,10).some((n: number)=>n>127))throw Error('ID3 标签无效');
    start=10+bytes.slice(6,10).reduce((size: number,n: number)=>size*128+n,0);
    if(bytes[3]===4 && bytes[5]&16)start+=10;
    if(start>=bytes.length)throw Error('缺少 AAC 音频');
  }
  let end=bytes.length;
  if(end>=128 && bytes[end-128]===84 && bytes[end-127]===65 && bytes[end-126]===71)end-=128;
  if(start>=end)throw Error('缺少 AAC 音频');
  let duration=0;
  for(let i=start;i<end;){
    const rate=rates[(bytes[i+2]>>2)&15],channels=((bytes[i+2]&1)<<2)|(bytes[i+3]>>6);
    const length=((bytes[i+3]&3)<<11)|(bytes[i+4]<<3)|(bytes[i+5]>>5);
    const header=bytes[i+1]&1?7:9;
    if(i+header>end || bytes[i]!==255 || (bytes[i+1]&0xf6)!==0xf0 || !rate || channels<1 || channels>2 || length<=header || i+length>end)throw Error('AAC 帧无效');
    duration+=1024*((bytes[i+6]&3)+1)/rate;i+=length;
  }
  if(duration>3600)throw Error('AAC 音频过长');
  return {kind:'encoded',bytes,duration};
}

/** RIFF/WAVE PCM, including odd-length final data found in early phone games. */
export function parseWave(input: Uint8Array<ArrayBuffer>,{decode=true}={}){
  const bytes=input instanceof Uint8Array?input:new Uint8Array(input),v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  function fail(): never {throw new Error('无效或暂不支持的 WAV 文件（支持 PCM 8/16/24/32 位及浮点 32 位）');};
  const tag=(p: number,s: string)=>[...s].every((c,i)=>bytes[p+i]===c.charCodeAt(0));
  if(bytes.length<12||bytes.length>4*1024*1024||!tag(0,'RIFF')||!tag(8,'WAVE'))fail();
  const end=v.getUint32(4,true)+8;if(end>bytes.length||end<12)fail();
  let format,channels = 0,sampleRate = 0,align = 0,bits = 0,data;
  for(let p=12;p<end;){
    if(p+8>end)fail();const size=v.getUint32(p+4,true),start=p+8,next=start+size;if(next>end)fail();
    if(tag(p,'fmt ')){
      if(format!==undefined||size<16)fail();format=v.getUint16(start,true);channels=v.getUint16(start+2,true);sampleRate=v.getUint32(start+4,true);align=v.getUint16(start+12,true);bits=v.getUint16(start+14,true);
      if(![1,2].includes(channels)||sampleRate<8000||sampleRate>96000||!(format===1&&[8,16,24,32].includes(bits)||format===3&&bits===32)||align!==channels*bits/8||v.getUint32(start+8,true)!==sampleRate*align)fail();
    }else if(tag(p,'data')){if(data)fail();data={start,size};}
    p=next+(size%2&&next<end?1:0);
  }
  if(format===undefined||!data||!data.size||data.size%align)fail();
  const frames=data.size/align,duration=frames/sampleRate;if(duration>3600)fail();
  // Metadata validation must reject the same payloads as the browser decoder.
  if(format===3)for(let p=data.start;p<data.start+data.size;p+=4)if(!Number.isFinite(v.getFloat32(p,true)))fail();
  const song: {kind: 'pcm'; duration: number; sampleRate: number; channels: number; frames: number; samples?: Float32Array[]}={kind:'pcm',duration,sampleRate,channels,frames};if(!decode)return song;
  song.samples=Array.from({length:channels},()=>new Float32Array(frames));
  for(let frame=0;frame<frames;frame++)for(let ch=0;ch<channels;ch++){
    const p=data.start+frame*align+ch*bits/8;let value;
    if(format===3){value=v.getFloat32(p,true);if(!Number.isFinite(value))fail();}
    else if(bits===8)value=(bytes[p]-128)/128;
    else if(bits===16)value=v.getInt16(p,true)/32768;
    else if(bits===24)value=((bytes[p]|bytes[p+1]<<8|bytes[p+2]<<16)<<8>>8)/8388608;
    else value=v.getInt32(p,true)/2147483648;
    song.samples[ch][frame]=Math.max(-1,Math.min(1,value));
  }
  return song;
}

// RFC 4867 single-channel AMR-NB storage. Each frame spans 20 ms.
// Actual decoding remains with Web Audio, as for other compressed clips.
export function parseAmr(bytes:Uint8Array<ArrayBuffer>){
  if(bytes.length<=6||String.fromCharCode(...bytes.subarray(0,6))!=='#!AMR\n')throw Error('无效的 AMR 文件头');
  const lengths=[12,13,15,17,19,20,26,31,5,6,5,5,-1,-1,-1,0];
  let frames=0;
  for(let offset=6;offset<bytes.length;){
    const header=bytes[offset++],length=lengths[(header>>3)&15];
    if((header&0x83)||length<0||offset+length>bytes.length)throw Error('无效的 AMR 帧');
    offset+=length;
    if(++frames>180000)throw Error('AMR 音频过长');
  }
  return {kind:'encoded',bytes,duration:frames/50};
}

export function parseAudio({bytes,type='audio/midi',tone}: {bytes?: Uint8Array<ArrayBuffer>; type?: string; tone?: {frequency:number;duration:number}},options?: any){
  type=type.toLowerCase().split(';')[0].trim();
  if(type!=='audio/x-retro-tone'&&!bytes)throw new Error('缺少音频数据');
  if(bytes && MIDI_TYPES.includes(type))return {kind:'midi',...parseMidi(bytes)};
  if(bytes && type==='audio/amr')return parseAmr(bytes);
  if(bytes && AAC_TYPES.includes(type))return parseAdts(bytes);
  if(bytes && WAV_TYPES.includes(type))return parseWave(bytes,options);
  if(bytes && type==='audio/x-nokia-ota')return parseNokiaTone(bytes);
  if(type==='audio/x-retro-tone'){
    if(!tone)throw new Error('无效的蜂鸣音频率或时长');
    const {frequency,duration}=tone;
    if(!Number.isFinite(frequency)||frequency<0||frequency>20000||!Number.isFinite(duration)||duration<=0||duration>3600)throw new Error('无效的蜂鸣音频率或时长');
    return {kind:'tone',duration,events:frequency?[{time:0,frequency,duration,volume:1}]:[]};
  }
  throw new Error('暂不支持音频格式：'+type);
}
