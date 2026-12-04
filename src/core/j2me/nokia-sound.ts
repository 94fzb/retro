import {JavaThrow} from './vm.js';
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
/** Nokia UI API 1.1 Sound, backed by the same transport as MMAPI. */
export function installNokiaSound(vm: VM,{create,control,volume}: {create: any; control: any; volume: any}){
  const S='com/nokia/mid/sound/Sound',L='com/nokia/mid/sound/SoundListener',LIMIT=16;
  vm.nativeClass(S);vm.nativeClass(L);vm.abstract(L,'soundStateChanged',`(L${S};I)V`);
  const N=(name: string, desc: string, fn: NativeMethod, stat=false)=>vm.native(S,name,desc,fn,stat);let order=0;
  for(const [key,value]of Object.entries({FORMAT_TONE:1,FORMAT_WAV:5,SOUND_PLAYING:0,SOUND_STOPPED:1,SOUND_UNINITIALIZED:3}))vm.getClass(S).statics.set(key+'I',value);
  const state=(s: any)=>s.player?(s.player.state===400?0:s.player.state===0?3:1):3;
  const changed=(s: any,value: number)=>{if(s.listener)vm.event(s.listener,'soundStateChanged',`(L${S};I)V`,[s,value]);};
  const stop=(s: any)=>{if(state(s)===0)control(s.player,'stop','()V');};
  const release=(s: any)=>{if(!s.player)return;stop(s);control(s.player,'close','()V');s.player=null;s.played=false;};
  const init=(s: any,source: () => any,format: number)=>{
    release(s);
    let p;try{p=create(source());}catch(e){if(e instanceof JavaThrow&&e.object?.className==='javax/microedition/media/MediaException')vm.raise('java/lang/IllegalArgumentException',e.object.message);throw e;}
    s.player=p;s.format=format;s.played=false;s.gain??=255;p.nokiaSound=s;
    p.volume.level=s.gain*100/255;volume(p.volume);control(p,'realize','()V');
    p.onEvent=(event: any)=>{if(event==='started')changed(s,0);else if(['stopped','endOfMedia','error'].includes(event))changed(s,1);else if(event==='closed')changed(s,3);};
    changed(s,1);
  };
  const data=(s: any,[a,type]: any[])=>init(s,()=>{
    vm.nonnull(a);if(type!==1&&type!==5)vm.raise('java/lang/IllegalArgumentException','Unsupported Nokia sound format');
    return {bytes:new Uint8Array(a.data),type:type===1?'audio/x-nokia-ota':'audio/wav'};
  },type);
  const tone=(s: any,[frequency,duration]: any[])=>init(s,()=>{
    if(duration<=0n||duration>3600000n||frequency<0||frequency>20000)vm.raise('java/lang/IllegalArgumentException');
    return {type:'audio/x-retro-tone',tone:{frequency,duration:Number(duration)/1000}};
  },1);
  for(const name of ['<init>','init']){N(name,'([BI)V',data);N(name,'(IJ)V',tone);}
  const start=(s: any,loops: any,restart: boolean)=>{
    // Enforce the advertised voice count: a newer sound preempts the oldest voice.
    const active=[...vm.mediaPlayers.values()].filter(p=>p!==s.player&&p.state===400&&p.nokiaSound?.format===s.format).sort((a,b)=>a.nokiaOrder-b.nokiaOrder);
    while(active.length>=LIMIT)stop(active.shift().nokiaSound);
    const p=s.player;if(restart){p.position=0n;control(p,'setLoopCount','(I)V',[loops]);}
    p.nokiaOrder=++order;s.played=true;control(p,'start','()V');
  };
  N('play','(I)V',(s,[loops])=>{if(loops<0)vm.raise('java/lang/IllegalArgumentException');if(state(s)===3)return;stop(s);start(s,loops===0?-1:loops,true);});
  N('stop','()V',stop);N('release','()V',release);
  N('resume','()V',s=>{if(state(s)!==1||!s.played)return;start(s,s.player.loopCount,s.format===1);});
  N('getState','()I',state);
  N('setGain','(I)V',(s,[gain])=>{s.gain=Math.max(0,Math.min(255,gain));if(s.player){s.player.volume.level=s.gain*100/255;volume(s.player.volume);}});
  N('getGain','()I',s=>s.gain??255);
  N('setSoundListener',`(L${L};)V`,(s,[listener])=>{s.listener=listener;});
  N('getSupportedFormats','()[I',()=>{const a=vm.array('I',2);a.data=[1,5];return a;},true);
  N('getConcurrentSoundCount','(I)I',(_,[type])=>{if(type!==1&&type!==5)vm.raise('java/lang/IllegalArgumentException');return LIMIT;},true);
}
