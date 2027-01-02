// SPDX-License-Identifier: MIT
/** A live stream borrows its host's unlocked graph. Keep only a short lead,
 * including when a Worker runs ahead or sends a burst of tiny buffers. */
export class PcmQueue {
  private readonly sources=new Set<AudioBufferSourceNode>();
  private next=0;
  constructor(private readonly context:AudioContext,private readonly output:AudioNode,
    private readonly maxLead=.15,private readonly drained?:()=>void){}

  push(samples:Float32Array,channels:1|2,rate:number,level=100):boolean{
    const ctx=this.context;
    if(ctx.state!=='running'||!(samples instanceof Float32Array)||!samples.length||
      channels!==1&&channels!==2||samples.length%channels!==0||
      !Number.isInteger(rate)||rate<8000||rate>48000||!Number.isFinite(level))return false;
    const frames=samples.length/channels;
    if(frames>rate/4)return false;
    if(this.next-ctx.currentTime>this.maxLead||this.sources.size>=32)this.clear();
    const buffer=ctx.createBuffer(channels,frames,rate);
    const volume=Math.min(100,Math.max(0,level))/100;
    for(let ch=0;ch<channels;ch++){
      const out=buffer.getChannelData(ch);
      for(let i=0;i<frames;i++){
        const sample=samples[i*channels+ch];
        out[i]=Number.isFinite(sample)?Math.min(1,Math.max(-1,sample))*volume:0;
      }
    }
    const source=ctx.createBufferSource();
    const at=Math.max(this.next,ctx.currentTime+.025);
    try{
      source.buffer=buffer;
      source.connect(this.output);
      source.onended=()=>{
        if(!this.sources.delete(source))return;
        source.onended=null;
        source.disconnect();
        if(!this.sources.size)this.drained?.();
      };
      source.start(at);
    }catch(error){
      source.onended=null;
      source.disconnect();
      throw error;
    }
    this.sources.add(source);
    this.next=at+buffer.duration;
    return true;
  }

  clear(){
    for(const source of this.sources){
      source.onended=null;
      source.stop();
      source.disconnect();
    }
    this.sources.clear();
    this.next=0;
  }
}
