import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';
import type {SymbianAudioCommand} from './audio-player';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';

// SymbianSource mmaudio/mmlibs/mmfw: MdaAudioOutputStream.h, Mda/Common/
// Audio.h, MediaClientAudioStream.def and mmfclientaudiostreamutils.cpp.
const pcm16=0x36315020;
const rates=new Map([[0,8000],[0x10,8000],[0x40,11025],[0x80,12000],[0x100,16000],
  [0x400,22050],[0x800,24000],[0x1000,32000],[0x4000,44100],[0x10000,48000]]);
function format(rate:number,mode:number){
  const hz=rates.get(rate);
  if(!hz||mode>>>31||mode&&!(mode&0x06000000))return;
  return {rate:hz,channels:(mode&0x04000000?2:1) as 1|2};
}
type Format=NonNullable<ReturnType<typeof format>>;
interface BufferEntry {descriptor:number;ptr:number;length:number;offset:number}
interface Stream {
  observer:number;
  owner:ActiveScheduler;
  config:Format;
  override?:Format;
  volume:number;
  opened:boolean;
  opening:boolean;
  serial:number;
  buffers:BufferEntry[];
  position:number;
  bytes:number;
  playing:boolean;
  cancel?:()=>void;
  stopping?:boolean;
}
type Schedule=(delayUs:number,dispatch:()=>Promise<void>)=>()=>void;
const enum ErrorCode {Unsupported=-5,Argument=-6,NotReady=-18,Abort=-39,Cancel=-3,Underflow=-10,InUse=-14}

/** Guest descriptors are borrowed until MaoscBufferCopied. Audio is
 * consumed by the virtual clock even in a silent or diagnostic host. */
export class AudioStreams {
  private readonly streams=new Map<number,Stream>();
  private serial=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly invoke:(address:number,...args:number[])=>Promise<number>,
    private readonly leave:(reason:number)=>never,private readonly emit?:(audio:SymbianAudioCommand)=>void){}

  private notify(s:Stream,slot:number,error:number,...args:number[]){
    return this.invoke(this.cpu.u32(this.cpu.u32(s.observer)+4*slot),s.observer,error,...args);
  }

  private silence(id:number,s:Stream){
    s.cancel?.();s.cancel=undefined;
    if(s.serial)this.send({action:'pcm-stop',id,serial:s.serial});
    s.playing=false;
    s.position=0;
  }

  private send(command:SymbianAudioCommand){
    try{this.emit?.(command);}
    catch{/* An unavailable sink must not change guest timing or callbacks. */}
  }

  private destroy(id:number,s:Stream){
    this.streams.delete(id);
    this.silence(id,s);
    s.buffers.length=0;
  }

  closeThread(owner:ActiveScheduler){
    for(const [id,s] of this.streams)if(s.owner===owner)this.destroy(id,s);
  }

  private async stop(id:number,s:Stream){
    if(s.stopping||!s.playing&&!s.buffers.length)return 0;
    // A queued open still owes its completion, even if the client has
    // already withdrawn all the descriptors waiting for that open.
    if(s.playing)this.silence(id,s);
    s.stopping=true;
    const pending=s.buffers.splice(0);
    for(const entry of pending){
      if(this.streams.get(id)!==s)return 0;
      await this.notify(s,1,ErrorCode.Abort,entry.descriptor);
    }
    s.stopping=false;
    if(this.streams.get(id)===s)await this.notify(s,2,ErrorCode.Cancel);
    return 0;
  }

  private start(id:number,s:Stream,schedule:Schedule){
    if(!s.opened||s.playing||!s.buffers.length)return;
    s.playing=true;
    s.serial=++this.serial;
    s.position=s.bytes=0;
    this.pump(id,s,schedule);
  }

  // Bound each transferable block independently of the application's buffer
  // size. Never transfer a view of the guest's linear memory.
  private pump(id:number,s:Stream,schedule:Schedule){
    const {rate,channels}=s.config,entry=s.buffers[0],serial=s.serial;
    const stride=channels*2;
    const frames=Math.min(Math.floor(rate/20),(entry.length-entry.offset)/stride);
    const end=Math.round(1000000*(s.bytes/stride+frames)/rate);
    const duration=end-s.position;
    // MMF returns even a zero-length descriptor via MaoscBufferCopied.
    // Keep FIFO order on resume, without sending an empty Web Audio block.
    if(this.emit&&frames){
      const bytes=this.cpu.read(entry.ptr+entry.offset,frames*stride);
      const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
      const samples=new Float32Array(frames*channels);
      for(let i=0;i<samples.length;i++)samples[i]=view.getInt16(i*2,true)/32768;
      this.send({action:'pcm',id,serial,samples,channels,rate,level:s.volume});
    }
    s.cancel=schedule(duration,async()=>{
      if(this.streams.get(id)!==s||s.serial!==serial||s.buffers[0]!==entry)return;
      s.cancel=undefined;
      entry.offset+=frames*stride;
      s.position+=duration;
      s.bytes+=frames*stride;
      if(entry.offset===entry.length){
        s.buffers.shift();
        await this.notify(s,1,0,entry.descriptor);
        if(this.streams.get(id)!==s||s.serial!==serial||!s.playing)return;
      }
      if(s.buffers.length)this.pump(id,s,schedule);
      else{
        s.playing=false;
        s.position=0;
        await this.notify(s,2,ErrorCode.Underflow);
      }
    });
  }

  call(library:string,n:number,owner:ActiveScheduler,schedule:Schedule):number|Promise<number>|undefined{
    const {cpu}=this,id=cpu.reg(0),b=cpu.reg(1);
    if(library==='mediaclientaudiostream.dll'&&(n===3||n===4)){
      if(this.streams.size>=16)this.leave(-4);
      cpu.range(id,4);
      const ptr=this.allocate(64);
      cpu.u32(ptr,ptr+4);
      for(let i=0;i<12;i++)cpu.u32(ptr+4+4*i,this.virtual('CMdaAudioOutputStream',i));
      this.streams.set(ptr,{observer:id,owner,config:format(0,0)!,volume:0,opened:false,opening:false,serial:0,
        buffers:[],position:0,bytes:0,playing:false});
      return ptr;
    }
    const s=this.streams.get(id);
    if(!s||s.owner!==owner)return;
    if(library==='mediaclientaudiostream.dll'){
      if(n===2){if(s.playing)this.leave(-16);if(b!==pcm16)this.leave(ErrorCode.Unsupported);return 0;}
      if(n===5)return s.bytes;
      if(n===7)return pcm16;
      // No resource arbiter or hardware preemption in the virtual sink.
      // Never promise a future notification or hold a reservation open.
      if(n>=14&&n<=16)return ErrorCode.Unsupported;
      if(n===17)return 0; // CustomInterface: no hardware-specific extension
      return;
    }
    switch(n){
      case 0:case 1:
        this.destroy(id,s);
        if(n===1)this.free(id);
        return 0;
      case 3:{
        if(s.playing)this.leave(ErrorCode.InUse);
        const selected=format(b,cpu.reg(2));
        if(!selected)this.leave(ErrorCode.Unsupported);
        // MaoscOpenComplete may repeat the exact properties used to
        // prepare a pending descriptor. Never reinterpret queued samples.
        if(s.buffers.length&&(selected.rate!==s.config.rate||selected.channels!==s.config.channels))
          this.leave(ErrorCode.InUse);
        s.override=s.config=selected;
        return 0;
      }
      case 4:{
        if(s.playing||s.cancel)this.leave(ErrorCode.InUse);
        let selected:Format|undefined=format(0,0);
        if(b){
          cpu.range(b,44);
          selected=cpu.u32(b+12)===0x10003949&&cpu.u32(b+16)===0x10003958?
            format(cpu.u32(b+28),cpu.u32(b+32)):undefined;
          if(selected)s.volume=Math.min(100,Math.max(0,cpu.u32(b+36)|0));
        }
        s.opened=false;
        // The format is known synchronously for the local PCM sink. Clients
        // can queue data in this RunL but playback must wait for OpenComplete.
        s.opening=!!selected;
        if(selected)s.config=s.override??selected;
        s.cancel=owner.schedule(0,async()=>{
          if(this.streams.get(id)!==s)return;
          s.cancel=undefined;
          s.opening=false;
          s.opened=!!selected;
          await this.notify(s,0,selected?0:ErrorCode.Unsupported);
          if(this.streams.get(id)===s)this.start(id,s,schedule);
        });
        return 0;
      }
      case 5:return 100;
      case 6:return s.volume;
      case 7:s.volume=Math.min(100,Math.max(0,b|0));return 0;
      case 8:return 0; // No competing hardware priority policy.
      case 9:{
        if((!s.opened&&!s.opening)||s.stopping)this.leave(ErrorCode.NotReady);
        const {ptr,length}=this.des.source(b,1);
        if(length%(2*s.config.channels))this.leave(ErrorCode.Argument);
        if(s.buffers.length>=64)this.leave(-4);
        s.buffers.push({descriptor:b,ptr,length,offset:0});
        this.start(id,s,schedule);
        return 0;
      }
      case 10:return this.stop(id,s);
      case 11:
        cpu.u32(id+56,s.position>>>0);
        cpu.u32(id+60,Math.floor(s.position/0x100000000));
        return id+56;
    }
  }
}
