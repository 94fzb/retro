import {BrowserSpeaker} from './handset/speaker';
import {PcmQueue} from './handset/pcm-queue';
import { parseAudio } from '../core/j2me/audio-formats.js';
import { TinySynth } from '../vendor/tinysynth.js';

type PcmMessage={id:number;serial:number}&(
  {action:'pcm';samples:Float32Array;channels:1|2;rate:number;level:number}|{action:'pcm-stop'}
);

/** Browser audio transport. Also accepts an offline context for real PCM tests. */
export class AudioEngine {
  private readonly speaker: BrowserSpeaker;
  private readonly streams=new Map<number,{serial:number;queue:PcmQueue}>();
  get context() { return this.speaker.context; }
  get outputState(){
    if(this.failure)return 'unavailable';
    if(this.muted||!this.level)return 'muted';
    if(this.paused)return 'paused';
    return this.context?.state==='running'?'running':'waiting';
  }
  declare autoTimer: boolean;
  declare onState: (status: string) => void;
  declare players: Map<any, any>;
  declare level: number;
  declare muted: boolean;
  declare paused: boolean;
  declare disposed: boolean;
  declare report: (event: Record<string,unknown>) => void;
  declare master: GainNode;
  declare timer: ReturnType<typeof setInterval>;
  declare failure: string;

  constructor({context=null,autoTimer=true,onState=()=>{}}: {context?:AudioContext|null;autoTimer?:boolean;onState?:(status:string)=>void}={}){
    this.speaker=new BrowserSpeaker(context);this.autoTimer=autoTimer;this.onState=onState;
    this.players=new Map();this.level=70;this.muted=false;this.paused=false;this.disposed=false;this.report=()=>{};
    if(context)this.initialize(context);
  }
  initialize(ctx: AudioContext){
    this.master=ctx.createGain();this.master.connect(ctx.destination);this.updateVolume();
    ctx.onstatechange=()=>{this.tick();this.status();};
    if(this.autoTimer)this.timer=setInterval(()=>this.tick(),25);
  }
  status(){
    const failure=this.failure||Array.from(this.players.values()).find(p=>p.error)?.error;
    this.onState(failure?'声音不可用：'+failure:this.muted?'已静音':this.paused?'声音已暂停':this.context?.state==='running'?'声音已开启':'点击开启声音');
  }
  async unlock(){
    if(this.disposed)return;
    try{
      await this.speaker.unlock(ctx => this.initialize(ctx));
      if(this.disposed)return;
      this.failure='';this.tick();this.status();
    }catch(e){this.failure=(e instanceof Error ? e.message : String(e));this.status();}
  }
  beginSession(report: AudioEngine["report"]){this.clear();this.report=report;this.paused=false;this.status();}
  updateVolume(){if(this.master&&this.context)this.master.gain.setValueAtTime(this.muted?0:this.level/100,this.context.currentTime);}
  setVolume(level: number){this.level=Number.isFinite(level)?Math.min(100,Math.max(0,level)):0;this.updateVolume();this.status();}
  setMuted(muted: boolean){this.muted=muted;this.updateVolume();this.status();}
  emit(p: any,extra={}){
    this.report({id:p.id,serial:p.serial,position:p.position,loops:p.loops,playing:p.playing&&p.song?.kind!=='encoded'&&!this.paused&&this.context?.state==='running',...extra});
  }
  fail(p: any,error: any){
    this.dropVoice(p);p.playing=false;p.error=(error instanceof Error ? error.message : String(error));
    this.emit(p,{error:p.error});this.status();
  }
  async decode(p: any){
    p.decoding=true;
    try{
      const buffer=await this.context!.decodeAudioData(p.song.bytes.slice().buffer);
      // Decoding can finish after stop, replacement, a new software session or disposal.
      if(this.disposed||this.players.get(p.id)!==p)return;
      if(!buffer.length||buffer.numberOfChannels>2||!Number.isFinite(buffer.duration)||buffer.duration<=0||buffer.duration>3600)throw new Error((p.format||'MP3')+' 解码后的声道或时长超出支持范围');
      p.buffer=buffer;p.song={kind:'pcm',duration:buffer.duration};
      this.tick();this.status();
    }catch(error){
      if(!this.disposed&&this.players.get(p.id)===p)this.fail(p,new Error((p.format||'MP3')+' 解码失败：'+((error instanceof Error ? error.message : String(error)))));
    }finally{p.decoding=false;}
  }
  // Stream timing and completion belong to the guest, independently of file
  // players (which may use the same numeric id). Never replay pre-pause PCM.
  private stream(data:PcmMessage){
    const {id,serial}=data;
    if(!Number.isSafeInteger(id)||!Number.isSafeInteger(serial))return;
    let active=this.streams.get(id);
    if(active&&serial<active.serial)return;
    if(active&&(data.action==='pcm-stop'||serial!==active.serial)){
      active.queue.clear();this.streams.delete(id);active=undefined;
    }
    const ctx=this.context;
    if(data.action==='pcm-stop'||this.paused||ctx?.state!=='running')return;
    if(!active&&this.streams.size>=8)return;
    const queue=active?.queue??new PcmQueue(ctx,this.master,.5,()=>this.streams.delete(id));
    try{
      if(queue.push(data.samples,data.channels,data.rate,data.level)&&!active)this.streams.set(id,{serial,queue});
    }catch{
      queue.clear();this.streams.delete(id);
      this.onState('音频流播放失败');
    }
  }
  private clearStreams(){
    for(const {queue} of this.streams.values())queue.clear();
    this.streams.clear();
  }
  handle(data: any){
    if(this.disposed)return;
    if(data.action==='pcm'||data.action==='pcm-stop'){this.stream(data);return;}
    let p=this.players.get(data.id);
    try{
      if(data.action==='create'){
        if(p)this.dropVoice(p);
        p={id:data.id,serial:data.serial,song:null,position:0,playing:false,loops:1,level:100,muted:false,lastReport:-Infinity};
        this.players.set(p.id,p);
        // MP3 uses the browser decoder; MIDI and PCM WAV keep their shared, synchronous parser.
        if(['audio/mpeg','audio/mp3'].includes(data.type?.toLowerCase().split(';')[0].trim())){
          const bytes=new Uint8Array(data.bytes);
          if(!bytes.length||bytes.length>4*1024*1024)throw new Error('MP3 文件大小无效（最多 4 MiB）');
          p.song={kind:'encoded',bytes};
        }else{
          p.song=parseAudio(data);
          if(p.song.kind==='encoded')p.format=data.type==='audio/amr'?'AMR':'AAC';
        }
        this.status();return;
      }
      if(!p)return;p.serial=data.serial;
      if(data.action==='close'){this.dropVoice(p);this.players.delete(p.id);this.status();return;}
      if(p.error)return;
      if(data.action==='volume'){
        p.level=data.level;p.muted=data.muted;
        if(p.gain&&this.context)p.gain.gain.setValueAtTime(p.muted?0:p.level/100,this.context.currentTime);
        return;
      }
      if(data.action==='stop'){
        this.capture(p);p.playing=false;this.dropVoice(p);this.emit(p);return;
      }
      if(data.action==='start'){
        this.dropVoice(p);p.position=data.position;p.loops=data.loops;p.playing=true;
      }else if(data.action==='seek'){
        this.dropVoice(p);p.position=data.position;
      }
      if(p.playing)this.tick();else this.emit(p);
      this.status();
    }catch(e){if(p)this.fail(p,e);}
  }
  capture(p: any){if(p.anchor!==undefined&&this.context)p.position=Math.max(0,Math.min(p.song.duration,this.context.currentTime-p.anchor));}
  dropVoice(p: any){
    p.synth?.dispose();
    if(p.source){try{p.source.stop();}catch{}p.source.disconnect();p.source=null;}
    for(const voice of p.tones||[]){voice.osc.onended=null;try{voice.osc.stop();}catch{}voice.osc.disconnect();voice.gain.disconnect();}
    p.tones?.clear();p.gain?.disconnect();p.synth=null;p.gain=null;p.anchor=undefined;
  }
  beginVoice(p: any,anchor=this.context!.currentTime-p.position){
    const ctx=this.context!;
    p.gain=ctx.createGain();p.gain.gain.value=p.muted?0:p.level/100;p.gain.connect(this.master);
    p.anchor=anchor;p.cursor=0;
    if(p.song.kind==='pcm'){
      if(!p.buffer){p.buffer=ctx.createBuffer(p.song.channels,p.song.frames,p.song.sampleRate);p.song.samples.forEach((samples: any,i: number)=>p.buffer.getChannelData(i).set(samples));}
      p.source=ctx.createBufferSource();p.source.buffer=p.buffer;p.source.loop=p.loops!==1;p.source.loopStart=0;p.source.loopEnd=p.song.duration;p.source.connect(p.gain);
      p.source.start(ctx.currentTime,Math.min(p.position,p.song.duration));
      if(p.loops!==-1)p.source.stop(ctx.currentTime+p.song.duration*p.loops-p.position);
      p.lastReport=-Infinity;return;
    }
    if(p.song.kind==='tone'){
      p.tones=new Set();
      while(p.cursor<p.song.events.length&&p.song.events[p.cursor].time<p.position){const event=p.song.events[p.cursor++];if(event.time+event.duration>p.position)this.scheduleTone(p,event);}
      p.lastReport=-Infinity;return;
    }
    p.synth=new TinySynth(ctx,p.gain,{autoTimer:false});
    // Restore channel settings and held notes when resuming/seeking midway.
    const held=new Map(),sustained=new Map(),pedal=new Array(16).fill(false);
    while(p.cursor<p.song.events.length&&p.song.events[p.cursor].time<p.position){
      const {message:m}=p.song.events[p.cursor++],kind=m[0]&240,ch=m[0]&15,key=ch*128+m[1];
      if(kind===144&&m[2]){held.set(key,m);sustained.delete(key);}
      else if(kind===128||(kind===144&&!m[2])){if(pedal[ch]&&held.has(key))sustained.set(key,held.get(key));held.delete(key);}
      else if(kind!==160&&kind!==208){
        p.synth.send(m,ctx.currentTime);
        if(kind===176){
          if(m[1]===64||m[1]===121){pedal[ch]=m[1]===64&&m[2]>=64;if(!pedal[ch])for(const key of sustained.keys())if(key>>7===ch)sustained.delete(key);}
          if([120,123,124,125,126,127].includes(m[1]))for(const notes of [held,sustained])for(const key of notes.keys())if(key>>7===ch)notes.delete(key);
        }
      }
    }
    for(const [key,m] of sustained){p.synth.send(m,ctx.currentTime);p.synth.send([128|(key>>7),m[1],0],ctx.currentTime);}
    for(const m of held.values())if((m[0]&15)!==9)p.synth.send(m,ctx.currentTime);
    p.lastReport=-Infinity;
  }
  scheduleTone(p: any,event: any){
    const ctx=this.context!,start=Math.max(ctx.currentTime,p.anchor+event.time),end=p.anchor+event.time+event.duration;if(end<=start)return;
    const osc=ctx.createOscillator(),gain=ctx.createGain(),voice={osc,gain},edge=Math.min(.003,(end-start)/3);
    osc.type='square';osc.frequency.value=event.frequency;
    gain.gain.setValueAtTime(0,start);gain.gain.linearRampToValueAtTime(event.volume*.2,start+edge);gain.gain.linearRampToValueAtTime(event.volume*.2,end-edge);gain.gain.linearRampToValueAtTime(0,end);
    osc.connect(gain);gain.connect(p.gain);p.tones.add(voice);
    osc.onended=()=>{p.tones.delete(voice);osc.disconnect();gain.disconnect();};osc.start(start);osc.stop(end);
  }
  tick(){
    if(this.disposed)return;
    const ctx=this.context;
    if(ctx?.state!=='running'&&this.streams.size)this.clearStreams();
    for(const p of this.players.values()){
      if(!p.playing)continue;
      if(this.paused||!ctx||ctx.state!=='running'){this.capture(p);this.emit(p,{playing:false});continue;}
      if(p.song.kind==='encoded'){if(!p.decoding)void this.decode(p);continue;}
      try{
        if(p.anchor===undefined)this.beginVoice(p);
        const now=ctx.currentTime,duration=p.song.duration;
        if(now-p.anchor>=duration){
          const internalLoop=p.song.loopStart,cycles=Math.floor((now-p.anchor)/duration);
          if(internalLoop===undefined&&p.loops!==-1&&cycles>=p.loops){
            p.position=duration;p.playing=false;this.dropVoice(p);this.emit(p,{ended:true});continue;
          }
          if(internalLoop===undefined&&p.loops!==-1)p.loops-=cycles;
          const position=internalLoop===undefined?(now-p.anchor)%duration:internalLoop+(now-p.anchor-duration)%(duration-internalLoop),anchor=now-position;p.position=position;
          if(p.song.kind==='pcm')p.anchor=anchor;
          else{this.dropVoice(p);this.beginVoice(p,anchor);}
        }
        p.position=Math.max(0,now-p.anchor);
        const until=Math.min(duration,now-p.anchor+0.08);
        let count=0;
        while(p.song.events&&p.cursor<p.song.events.length&&p.song.events[p.cursor].time<=until){
          if(++count>10000)throw new Error('音频同时事件数量过多');
          const event=p.song.events[p.cursor++];if(p.song.kind==='tone')this.scheduleTone(p,event);else p.synth.send(event.message,Math.max(now,p.anchor+event.time));
        }
        p.synth?._tick();
        if(now-p.lastReport>=0.2){p.lastReport=now;this.emit(p);}
      }catch(e){this.fail(p,e);}
    }
  }
  pause(){
    this.tick();this.paused=true;this.clearStreams();
    for(const p of this.players.values()){this.capture(p);this.dropVoice(p);if(p.playing)this.emit(p,{playing:false});}
    this.status();
  }
  resume(){this.paused=false;this.tick();this.status();}
  clear(){this.clearStreams();for(const p of this.players.values())this.dropVoice(p);this.players.clear();this.paused=false;this.status();}
  dispose(){
    if(this.disposed)return;this.clear();this.disposed=true;clearInterval(this.timer);
    this.master?.disconnect();if(this.context)this.context.onstatechange=null;this.speaker.close();
  }
}
