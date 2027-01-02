import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';
import type {FileServer} from './file-server';
import {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import {openWav,type readWav} from './wav';

export type AudioCommand =
  | {action:'create';type:'audio/wav'|'audio/midi';bytes:Uint8Array<ArrayBuffer>}
  | {action:'pcm';samples:Float32Array<ArrayBuffer>;rate:number;channels:1|2;level:number}
  | {action:'pcm-stop'}
  | {action:'volume';level:number;muted:boolean}
  | {action:'start';position:number;loops:1}
  | {action:'stop'}
  | {action:'close'};
export type SymbianAudioCommand=AudioCommand&{id:number;serial:number};

// The shared decoder allocates one Float32 per sample in addition to the
// browser's AudioBuffer. Bound active and pending players together (32 MiB).
const maxSamples=8*1024*1024;

interface Player {
  observer:number;
  scheduler:ActiveScheduler;
  clip?:ReturnType<typeof readWav>;
  voice?:{id:number;serial:number;samples:number};
  cancel?:()=>void;
  playingSince?:number;
  position:number;
  volume:number;
}

// MdaAudioSamplePlayer.h and MediaClientAudio.def. Host sound is optional.
// Only the AO clock controls playback position and observer callbacks.
export class AudioPlayers {
  private readonly players=new Map<number,Player>();
  private samples=0;
  private serial=0;
  constructor(private readonly cpu:ArmCpu,private readonly fs:Pick<FileServer,'readResource'>,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],
    private readonly invoke:(address:number,...args:number[])=>Promise<number>,
    private readonly emit?:(audio:SymbianAudioCommand)=>void,
    private readonly des=new Descriptors(cpu)){}

  private send(player:Player,command:AudioCommand){
    if(!player.voice||!player.clip)return;
    const {id,serial}=player.voice;
    try{this.emit?.({id,serial,...command});}
    catch{/* A disconnected audio sink must not interrupt a guest callback. */}
  }
  private volume(player:Player){
    this.send(player,{action:'volume',level:player.volume*10,muted:false});
  }

  private interval(out:number,us:number){
    this.cpu.u32(out,us);
    this.cpu.u32(out+4,Math.floor(us/4294967296));
  }
  private stop(player:Player){
    if(player.playingSince!==undefined)this.send(player,{action:'stop'});
    player.cancel?.();
    player.cancel=undefined;
    player.position=0;
    player.playingSince=undefined;
  }
  private close(player:Player){
    this.stop(player);
    if(player.voice){
      this.send(player,{action:'close'});
      this.samples-=player.voice.samples;
      player.voice=undefined;
    }
    player.clip=undefined;
  }
  private position(player:Player){
    const elapsed=player.playingSince===undefined?0:player.scheduler.nowUs-player.playingSince;
    return Math.min(player.clip?.durationUs??0,player.position+elapsed);
  }
  private play(player:Player){
    if(player.playingSince!==undefined||!player.clip&&player.cancel)return 0;
    const error=player.clip?0:-18;
    player.playingSince=player.scheduler.nowUs;
    player.cancel=player.scheduler.schedule((player.clip?.durationUs??0)-player.position,async()=>{
      this.stop(player);
      const observer=player.observer;
      await this.invoke(this.cpu.u32(this.cpu.u32(observer)+4),observer,error);
    });
    this.send(player,{action:'start',position:player.position/1_000_000,loops:1});
    return 0;
  }
  private descriptor(address:number){
    const {ptr,length}=this.des.source(address,1);
    this.des.charge(length);
    // openWav reads synchronously and copies any transferable audio.
    // No pending callback can retain or detach the guest's descriptor.
    return this.cpu.read(ptr,length);
  }
  private open(ptr:number,player:Player,source:number,inMemory=false){
    this.close(player);
    this.interval(ptr+16,0);
    const bytes=inMemory?this.descriptor(source):this.fs.readResource(source);
    let error=0,clip:Player['clip'],audio:ReturnType<typeof openWav>['audio'];
    if(typeof bytes==='number')error=bytes;
    else {
      try{({metadata:clip,audio}=openWav(bytes,this.emit?maxSamples-this.samples:0));}
      catch{error=-5;}
    }
    player.cancel=player.scheduler.schedule(0,async()=>{
      player.cancel=undefined;
      player.clip=clip;
      this.interval(ptr+16,clip?.durationUs??0);
      if(audio){
        this.send(player,{action:'create',type:'audio/wav',bytes:audio.bytes});
        this.volume(player);
      }
      const observer=player.observer;
      await this.invoke(this.cpu.u32(this.cpu.u32(observer)),observer,error,ptr+16);
    });
    if(audio){
      this.samples+=audio.samples;
      player.voice={id:ptr,serial:++this.serial,samples:audio.samples};
    }
  }

  call(library:string,n:number,scheduler:ActiveScheduler):number|undefined{
    const {cpu}=this;
    const a=cpu.reg(0),b=cpu.reg(1);
    if(library==='mediaclientaudio.dll'&&(n===17||n===19||n===28||n===35)){
      if(this.players.size>=64)throw Error('S60 音频播放器数量超限');
      const observer=n===35?a:b;
      cpu.range(observer,4);
      const ptr=this.allocate(64);
      cpu.u32(ptr,ptr+24);
      for(let i=0;i<10;i++)cpu.u32(ptr+24+4*i,this.virtual('CMdaAudioPlayerUtility',i));
      const player={observer,scheduler,position:0,volume:5};
      this.players.set(ptr,player);
      if(n!==35)this.open(ptr,player,a,n!==19);
      return ptr;
    }
    const player=this.players.get(a);
    if(!player||player.scheduler!==scheduler)return;
    if(library==='CMdaAudioPlayerUtility'){
      switch(n){
        case 0:case 1:
          this.close(player);
          this.players.delete(a);
          if(n===1)this.free(a);
          return 0;
        case 3:return this.play(player);
        case 4:if(player.clip||player.playingSince!==undefined)this.stop(player);return 0;
        case 5:player.volume=Math.max(0,Math.min(10,b|0));this.volume(player);return 0;
        case 8:return a+16;
        case 9:return 10;
      }
    }
    if(library!=='mediaclientaudio.dll')return;
    switch(n){
      case 12:if(!player.clip)return -18;cpu.u32(b,player.clip.bitRate);return 0;
      case 14:if(!player.clip)return -18;this.interval(b,this.position(player));return 0;
      case 15:{ // SetPosition: signed TTimeIntervalMicroSeconds, clipped to the file
        if(!player.clip)return 0;
        const us=(cpu.u32(b+4)|0)*0x100000000+cpu.u32(b);
        const resume=player.playingSince!==undefined;
        if(resume)this.stop(player);
        player.position=Math.max(0,Math.min(us,player.clip.durationUs));
        return resume?this.play(player):0;
      }
      case 36:this.close(player);this.interval(a+16,0);return 0;
      case 37:{
        if(player.playingSince===undefined)return -18;
        const position=this.position(player);
        this.stop(player);player.position=position;return 0;
      }
      case 38:this.open(a,player,b,true);return 0;
      case 40:cpu.u32(b,player.volume);return 0;
      case 42:this.open(a,player,b);return 0;
      case 159:this.interval(b,player.clip?.durationUs??0);return player.clip?0:1;
    }
  }
}
