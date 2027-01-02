import {BrowserSpeaker} from './handset/speaker';
import {PcmQueue} from './handset/pcm-queue';

/** Small, bounded PCM queue. No sound is queued until a browser gesture unlocks audio. */
export class NesAudio {
  private speaker=new BrowserSpeaker();
  private gain?: GainNode;
  private queue?:PcmQueue;
  private level = .7;
  private muted = false;
  private failed = false;
  get outputState(){
    if(this.failed)return 'unavailable';
    if(this.muted||!this.level)return 'muted';
    return this.speaker.context?.state==='running'?'running':'waiting';
  }
  private disposed = false;
  constructor(private status:(value:string)=>void) {}
  async unlock() {
    if(this.disposed||this.gain&&this.speaker.context?.state==='running')return;
    try {
      await this.speaker.unlock(context=>{
        this.gain=context.createGain();
        this.gain.connect(context.destination);
        this.queue=new PcmQueue(context,this.gain);
        this.update();
      });
      this.failed=false;
      if(!this.disposed)this.report();
    }catch { this.failed=true;if(!this.disposed)this.status('声音不可用，仍可继续游戏'); }
  }
  private report(){
    this.status(this.muted||!this.level?'已静音':this.speaker.context?.state==='running'?'声音已开启':'点击开启声音');
  }
  volume(value:number){this.level=Number.isFinite(value)?Math.min(100,Math.max(0,value))/100:0;this.update();if(this.gain&&!this.disposed)this.report();}
  mute(value:boolean){this.muted=value;this.update();if(this.gain&&!this.disposed)this.report();}
  private update(){if(this.gain)this.gain.gain.value=this.muted?0:this.level;}
  push(samples:Float32Array){this.queue?.push(samples,2,48000);}
  clear(){this.queue?.clear();}
  dispose(){
    this.disposed=true;this.clear();this.queue=undefined;
    this.gain?.disconnect?.();this.gain=undefined;this.speaker.close();
  }
}
