import {installVideo,movie,videoControl,videoTypes} from './video.js';
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import { AUDIO_TYPES,parseAudio } from './audio-formats.js';
import { installNokiaSound } from './nokia-sound.js';

/** MMAPI Player lifecycle; the host owns the Web Audio playback clock. */
export function installMedia(vm: VM){
  const root='javax/microedition/media/',P=root+'Player',V=root+'control/VolumeControl';
  const C=(c: string, p?: string | null, i?: string[])=>vm.nativeClass(c,p,i),N=(c: string, n: string, d: string, fn: NativeMethod, s=false)=>vm.native(c,n,d,fn,s),O=(c: string)=>vm.object(c);
  C(root+'MediaException','java/lang/Exception');C(root+'Manager');C(root+'Control');C(root+'Controllable');C(P,'java/lang/Object',[root+'Controllable']);C(V,'java/lang/Object',[root+'Control']);
  N(root+'MediaException','<init>','()V',()=>{});N(root+'MediaException','<init>','(Ljava/lang/String;)V',(s,[message])=>{s.message=message;});
  const stopControl=root+'control/StopTimeControl',reset=9223372036854775807n;
  C(stopControl,'java/lang/Object',[root+'Control']);
  installVideo(vm);
  const mimeTypes=[...AUDIO_TYPES,...videoTypes];
  const strings=(values: string[])=>{const a=vm.array('Ljava/lang/String;',values.length);a.data=[...values];return a;};
  N(root+'Manager','getSupportedProtocols','(Ljava/lang/String;)[Ljava/lang/String;',(_,[type])=>strings(vm.readFile&&(type==null||mimeTypes.includes(type))?['file']:[]),true);
  N(root+'Manager','getSupportedContentTypes','(Ljava/lang/String;)[Ljava/lang/String;',(_,[protocol])=>strings(protocol==null||protocol==='file'&&vm.readFile?mimeTypes:[]),true);
  const players=vm.mediaPlayers=new Map();let nextId=1;
  const listenerClass=root+'PlayerListener',listenerDesc=`(L${P};Ljava/lang/String;Ljava/lang/Object;)V`;C(listenerClass);
  vm.abstract(listenerClass,'playerUpdate',listenerDesc);
  const notify=(player: any,event: string,data: unknown=null)=>{player.onEvent?.(event);for(const listener of player.listeners||[])vm.event(listener,'playerUpdate',listenerDesc,[player,event,data]);};
  const mediaTime=(value: any)=>({...O('java/lang/Long'),value});
  const open=(player: any)=>{if(player.state===0)vm.raise('java/lang/IllegalStateException','Player is closed');};
  const send=(p: any,action: string,extra={})=>{
    const msg={id:p.id,serial:p.serial,action,...extra};
    if(p.video)vm.host.frame?.([{op:'video',...msg}]);else vm.host.audio?.(msg);
  };
  const time=(p: any)=>{
    const value=p.position+(p.state===400&&p.audible?BigInt(Math.max(0,Math.trunc(vm.clock-p.startedAt)))*1000n:0n);
    return value>p.duration?(p.loopCount===1?p.duration:value%p.duration):value;
  };
  const armed=new Set();
  const stopAtTime=(p: any)=>{
    if(p.state!==400 || time(p)<p.stopTime)return false;
    p.position=p.stopTime;p.stopTime=reset;armed.delete(p);p.state=300;p.audible=false;p.serial++;
    send(p,'stop',{position:Number(p.position)/1e6});notify(p,'stoppedAtTime',mediaTime(p.position));return true;
  };
  vm.pollMediaStops=()=>{for(const p of armed)stopAtTime(p);};
  vm.audioStatus=data=>{
    const p=players.get(data.id);if(!p||data.serial!==p.serial||![300,400].includes(p.state))return;
    if(Number.isFinite(data.position)){p.position=BigInt(Math.round(Math.max(0,data.position)*1e6));p.startedAt=vm.clock;}
    if(data.loops===-1||Number.isInteger(data.loops)&&data.loops>0)p.remainingLoops=data.loops;
    if(p.state!==400)return;
    p.audible=!!data.playing;
    if(!data.error && armed.has(p) && stopAtTime(p))return;
    if(data.ended||data.error){p.state=300;p.audible=false;if(data.error){vm.host.log?.('音乐播放失败：'+data.error);notify(p,'error',data.error);}else notify(p,'endOfMedia',mediaTime(p.position));}
  };
  const create=({bytes,type,tone}: {bytes?: Uint8Array<ArrayBuffer>; type: string; tone?: {frequency:number;duration:number}})=>{
    let song,video;try{if(bytes&&videoTypes.includes(type))song=video=movie(bytes);else song=parseAudio({bytes,type,tone},{decode:false});}catch(e){vm.raise(root+'MediaException',(e instanceof Error ? e.message : String(e)));}
    if(players.size>=64)vm.raise(root+'MediaException','打开的播放器数量超过限制');
    const p: ReturnType<VM['object']>={...O(P),id:nextId++,serial:0,state:100,type,position:0n,duration:BigInt(Math.round(song.duration*1e6)),startedAt:0,audible:false,loopCount:1,remainingLoops:1,listeners:new Set()};
    p.stopTime=reset;p.stopControl={...O(stopControl),player:p};
    p.volume={...O(V),player:p,level:100,muted:false};players.set(p.id,p);
    if(video)p.video={...O(videoControl),player:p,x:0,y:0,width:video.width,height:video.height,source:video,visible:false};
    send(p,'create',{bytes,type,tone});return p;
  };
  N(root+'Manager','createPlayer',`(Ljava/io/InputStream;Ljava/lang/String;)L${P};`,(_,[stream,type])=>{
    vm.nonnull(stream);vm.nonnull(type);
    const mime=(typeof type==='string'?type:type.value).toLowerCase().split(';')[0].trim();
    if(!mimeTypes.includes(mime))vm.raise(root+'MediaException','暂不支持音频格式：'+type);
    while(stream.stream)stream=stream.stream;
    if(!stream.data)vm.raise(root+'MediaException','暂不支持此音频流');
    const p=create({bytes:new Uint8Array(stream.data.slice(stream.pos||0,stream.end)),type:mime});
    stream.pos=stream.end??stream.data.length;
    return p;
  },true);
  N(root+'Manager','createPlayer',`(Ljava/lang/String;)L${P};`,async(_,[locator])=>{
    vm.nonnull(locator);locator=typeof locator==='string'?locator:locator.value;
    if(!/^file:/i.test(locator)||!vm.readFile)vm.raise(root+'MediaException','Unsupported media locator');
    const bytes=await vm.readFile(locator),header=String.fromCharCode(...bytes.slice(0,4)),type=header==='MThd'?'audio/midi':header==='RIFF'?'audio/wav':((bytes[0]===255 && (bytes[1]&0xf6)===0xf0)||header.startsWith('ID3') && /\.aac(?:\?|$)/i.test(locator))?'audio/aac':null;
    if(!type)vm.raise(root+'MediaException','Unsupported file audio format');return create({bytes,type});
  },true);
  N(P,'getState','()I',s=>s.state);
  for(const name of ['addPlayerListener','removePlayerListener'])N(P,name,`(L${listenerClass};)V`,(s,[listener])=>{open(s);if(!listener)vm.raise('java/lang/IllegalArgumentException');s.listeners[name==='addPlayerListener'?'add':'delete'](listener);});
  N(P,'realize','()V',s=>{open(s);if(s.state<200)s.state=200;});
  N(P,'prefetch','()V',s=>{open(s);if(s.state<300)s.state=300;});
  N(P,'start','()V',s=>{open(s);if(s.state!==400){if(s.position>=s.duration){s.position=0n;s.remainingLoops=s.loopCount;}s.state=400;s.audible=false;s.startedAt=vm.clock;s.serial++;send(s,'start',{position:Number(s.position)/1e6,loops:s.remainingLoops});notify(s,'started',mediaTime(s.position));}});
  N(P,'stop','()V',s=>{open(s);if(s.state===400){s.position=time(s);s.state=300;s.audible=false;s.serial++;send(s,'stop');notify(s,'stopped',mediaTime(s.position));}});
  N(P,'deallocate','()V',s=>{open(s);const started=s.state===400;if(started)s.position=time(s);if(s.state>200)s.state=200;s.audible=false;s.serial++;send(s,'stop');if(started)notify(s,'stopped',mediaTime(s.position));});
  N(P,'close','()V',s=>{if(!s.state)return;s.state=0;s.audible=false;s.serial++;send(s,'close');players.delete(s.id);armed.delete(s);notify(s,'closed');s.listeners.clear();});
  N(P,'setLoopCount','(I)V',(s,[count])=>{open(s);if(s.state===400)vm.raise('java/lang/IllegalStateException');if(count===0||count< -1)vm.raise('java/lang/IllegalArgumentException');s.loopCount=s.remainingLoops=count;});
  N(P,'getMediaTime','()J',s=>{open(s);return time(s);});
  N(P,'setMediaTime','(J)J',(s,[value])=>{open(s);if(s.state===100)vm.raise('java/lang/IllegalStateException');s.position=value<0n?0n:value>s.duration?s.duration:value;s.startedAt=vm.clock;s.audible=false;s.serial++;send(s,'seek',{position:Number(s.position)/1e6});return s.position;});
  N(P,'getDuration','()J',s=>{open(s);return s.duration;});
  N(P,'getContentType','()Ljava/lang/String;',s=>{open(s);if(s.state===100)vm.raise('java/lang/IllegalStateException');return s.type;});
  for(const owner of [P,root+'Controllable']){
    N(owner,'getControl',`(Ljava/lang/String;)L${root}Control;`,(s,[name])=>{open(s);if(s.state===100)vm.raise('java/lang/IllegalStateException');vm.nonnull(name);if(name==='VideoControl'||name===videoControl.replaceAll('/','.'))return s.video??null;return name==='VolumeControl'||name===V.replaceAll('/','.')?s.volume:name==='StopTimeControl'||name===stopControl.replaceAll('/','.')?s.stopControl:null;});
    N(owner,'getControls',`()[L${root}Control;`,s=>{open(s);if(s.state===100)vm.raise('java/lang/IllegalStateException');const a=vm.array('L'+root+'Control;',s.video?3:2);a.data=[s.volume,s.stopControl];if(s.video)a.data.push(s.video);return a;});
  }
  N(stopControl,'getStopTime','()J',s=>{open(s.player);return s.player.stopTime;});
  N(stopControl,'setStopTime','(J)V',(s,[value])=>{
    const p=s.player;open(p);
    if(p.state===400 && p.stopTime!==reset && value!==reset)vm.raise('java/lang/IllegalStateException','Stop time already set');
    p.stopTime=value<0n?0n:value;
    if(p.stopTime===reset)armed.delete(p);else{armed.add(p);stopAtTime(p);}
  });
  const volume=(s: any)=>{open(s.player);send(s.player,'volume',{level:s.level,muted:s.muted});notify(s.player,'volumeChanged',s);};
  N(V,'setLevel','(I)I',(s,[level])=>{open(s.player);const next=Math.max(0,Math.min(100,level));if(s.level!==next){s.level=next;volume(s);}return s.level;});N(V,'getLevel','()I',s=>{open(s.player);return s.level;});
  N(V,'setMute','(Z)V',(s,[mute])=>{open(s.player);if(s.muted!==!!mute){s.muted=!!mute;volume(s);}});N(V,'isMuted','()Z',s=>{open(s.player);return s.muted?1:0;});
  const control=(p: ReturnType<VM["object"]>,name: string,desc: string,args: any[]=[])=>vm.findMethod(P,name,desc).fn(p,args);
  installNokiaSound(vm,{create,control,volume});
  const clip='com/samsung/util/AudioClip';
  if(!vm.jar.files.has(clip+'.class')){
    C(clip);
    N(clip,'<init>','(I[BII)V',(s,[,data,offset,length])=>{
      vm.nonnull(data);
      if(offset<0||length<0||offset+length>data.data.length)vm.raise('java/lang/IndexOutOfBoundsException');
      const bytes=new Uint8Array(data.data.slice(offset,offset+length));
      const signature=String.fromCharCode(...bytes.subarray(0,4));
      const type=signature==='MThd'?'audio/midi':signature==='RIFF'?'audio/wav':null;
      if(type)s.player=create({type,bytes});
      else vm.host.log?.('Samsung AudioClip 音频格式暂不支持，已静音');
    });
    const stopClip=(s:any)=>{if(s.player?.state===400)control(s.player,'stop','()V');};
    N(clip,'stop','()V',stopClip);
    N(clip,'play','(II)V',(s,[loops,level])=>{
      if(!s.player)return;
      stopClip(s);
      s.player.position=0n;
      s.player.volume.level=Math.max(0,Math.min(100,level*20));
      volume(s.player.volume);
      control(s.player,'setLoopCount','(I)V',[loops<=0?-1:loops]);
      control(s.player,'start','()V');
    });
  }
  N(root+'Manager','playTone','(III)V',(_,[note,duration,level])=>{
    if(note<0||note>127||duration<=0)vm.raise('java/lang/IllegalArgumentException');
    const p=create({type:'audio/x-retro-tone',tone:{frequency:440*2**((note-69)/12),duration:duration/1000}});
    p.volume.level=Math.max(0,Math.min(100,level));volume(p.volume);
    p.onEvent=(event: any)=>{if(event==='endOfMedia'||event==='error')control(p,'close','()V');};control(p,'start','()V');
  },true);
}
