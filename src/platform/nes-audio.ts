/** Small, bounded PCM queue. No sound is queued until a browser gesture unlocks audio. */
export class NesAudio {
  private context?: AudioContext;
  private gain?: GainNode;
  private sources = new Set<AudioBufferSourceNode>();
  private next = 0;
  private level = .7;
  private muted = false;
  private disposed = false;
  constructor(private status:(value:string)=>void) {}
  async unlock() {
    if(this.disposed)return;
    try {
      this.context ||= new AudioContext();
      if(!this.gain){this.gain=this.context.createGain();this.gain.connect(this.context.destination);this.update();}
      await this.context.resume();
      if(!this.disposed)this.status(this.context.state==='running'?'声音已开启':'点击开启声音');
    }catch { this.status('声音不可用，仍可继续游戏'); }
  }
  volume(value:number){this.level=value/100;this.update();}
  mute(value:boolean){this.muted=value;this.update();}
  private update(){if(this.gain)this.gain.gain.value=this.muted?0:this.level;}
  push(samples:Float32Array){
    const ctx=this.context;
    if(!ctx||ctx.state!=='running'||!this.gain||!samples.length||this.disposed)return;
    if(this.next-ctx.currentTime>.15)this.clear();
    const buffer=ctx.createBuffer(2,samples.length/2,48000);
    for(let ch=0;ch<2;ch++){const out=buffer.getChannelData(ch);for(let i=0;i<out.length;i++)out[i]=samples[i*2+ch];}
    const source=ctx.createBufferSource();source.buffer=buffer;source.connect(this.gain);
    source.onended=()=>{source.disconnect();this.sources.delete(source);};this.sources.add(source);
    const at=Math.max(this.next,ctx.currentTime+.025);source.start(at);this.next=at+buffer.duration;
  }
  clear(){for(const source of this.sources){source.onended=null;source.stop();source.disconnect();}this.sources.clear();this.next=0;}
  dispose(){this.disposed=true;this.clear();void this.context?.close();}
}
