import type {ArmCpu} from '../handset/arm';
import {parseMidi} from '../handset/midi';
import type {ActiveScheduler} from './active';
import type {AudioCommand,SymbianAudioCommand} from './audio-player';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import type {S60Link} from './linker';

// SymbianSource os.mmaudio/mmlibs/mmfw/MIDI: MidiClient.def,
// midiclientutility.h and midiclientutilitybody.cpp.
const enum State {Closed=0,Open=1,Playing=2,ClosedEngaged=5,OpenEngaged=6}
const maxFile=4*1024*1024;
interface Client {
  id:number;observer:number;clock:ActiveScheduler;state:State;
  clip?:{serial:number;duration:number;bytes:number;events:number};
  position:number;since?:number;volume:number;repeats:number;silence:number;
  event?:()=>void;timer?:()=>void;fade?:()=>void;
}

/** The ARM scheduler owns elapsed time, repeats and observer calls. The
 * shared AudioEngine accepts the original SMF bytes when a sink exists. */
export class MidiClients {
  private readonly clients=new Map<number,Client>();
  private serial=0;
  private bytes=0;
  private events=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly fs:Pick<FileServer,'readResource'>,
    private readonly allocate:(n:number)=>number,private readonly free:(p:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly invoke:(address:number,...args:number[])=>Promise<number>,
    private readonly leave:(code:number)=>never,private readonly emit?:(data:SymbianAudioCommand)=>void){}

  private send(c:Client,command:AudioCommand){
    if(!c.clip)return;
    try{this.emit?.({id:c.id,serial:c.clip.serial,...command});}
    catch{/* Audio sink errors must not stop the scheduler. */}
  }

  private interval(address:number){
    const value=this.cpu.u32(address)+(this.cpu.u32(address+4)|0)*0x100000000;
    if(!Number.isSafeInteger(value))this.leave(-6);
    return value;
  }
  private putInterval(address:number,value:number){
    this.cpu.u32(address,value);
    this.cpu.u32(address+4,Math.floor(value/0x100000000));
    return address;
  }
  private position(c:Client){
    if(c.since===undefined)return c.position;
    return Math.min(c.clip!.duration,c.position+c.clock.nowUs-c.since);
  }

  private transition(c:Client,next:State,error=0,time=0){
    c.event?.();
    c.event=c.clock.schedule(0,async()=>{
      c.event=undefined;
      const old=c.state;
      c.state=next;
      // MmcuoStateChanged(this, old, next, &time, error). The fifth
      // argument is on the stack, followed by the aligned TInt64.
      const {cpu}=this,sp=cpu.reg(13);
      cpu.range(sp-16,16);
      cpu.u32(sp-16,error);
      this.putInterval(sp-8,time);
      cpu.reg(13,sp-16);
      try{await this.invoke(cpu.u32(cpu.u32(c.observer)),c.observer,old,next,sp-8);}
      finally{cpu.reg(13,sp);}
    });
  }

  private halt(c:Client){
    c.timer?.();c.timer=undefined;
    c.fade?.();c.fade=undefined;
    if(c.since!==undefined){
      c.position=this.position(c);
      c.since=undefined;
      this.send(c,{action:'stop'});
    }
  }
  private close(c:Client){
    c.event?.();c.event=undefined;
    this.halt(c);
    if(c.clip){
      this.send(c,{action:'close'});
      this.bytes-=c.clip.bytes;this.events-=c.clip.events;
      c.clip=undefined;
    }
    c.position=c.repeats=c.silence=0;
  }
  private destroy(c:Client,deleting:boolean){
    this.close(c);
    this.clients.delete(c.id);
    if(deleting)this.free(c.id);
    return deleting?0:c.id;
  }
  closeThread(scheduler:ActiveScheduler){
    for(const c of this.clients.values())if(c.clock===scheduler)this.destroy(c,true);
  }

  private descriptor(ptr:number){
    const source=this.des.source(ptr,1);
    if(!source.length)return -5;
    if(source.length>maxFile)return -40;
    this.des.charge(source.length);
    return this.cpu.read(source.ptr,source.length);
  }
  private open(c:Client,source:number,file:boolean){
    this.close(c);
    const data=file?this.fs.readResource(source,0,maxFile):this.descriptor(source);
    if(typeof data==='number')return this.transition(c,State.Closed,data);
    if(this.bytes+data.length>2*maxFile)return this.transition(c,State.Closed,-4);
    // The worker transfers ownership of the copy, never WASM or drive RAM.
    const bytes=new Uint8Array(data);
    let song;
    try{song=parseMidi(bytes);}
    catch{return this.transition(c,State.Closed,-5);}
    if(this.events+song.events.length>128000)return this.transition(c,State.Closed,-4);
    this.events+=song.events.length;this.bytes+=bytes.length;
    c.clip={serial:++this.serial,duration:Math.max(1,Math.round(song.duration*1e6)),bytes:bytes.length,events:song.events.length};
    this.send(c,{action:'create',type:'audio/midi',bytes});
    this.volume(c);
    this.transition(c,State.Open);
  }
  private volume(c:Client,scale=1){
    this.send(c,{action:'volume',level:c.volume*10*scale,muted:false});
  }
  private start(c:Client){
    c.since=c.clock.nowUs;
    this.volume(c);
    this.send(c,{action:'start',position:c.position/1e6,loops:1});
    c.timer=c.clock.schedule(c.clip!.duration-c.position,async()=>{
      c.since=undefined;
      c.position=c.clip!.duration;
      c.timer=undefined;
      this.send(c,{action:'stop'});
      if(c.repeats&&!c.fade){
        c.repeats--;
        c.timer=c.clock.schedule(c.silence,async()=>{c.position=0;this.start(c);});
      }else{
        this.halt(c);
        this.transition(c,State.OpenEngaged,0,c.position);
      }
    });
  }
  private stop(c:Client,fade:number){
    if(fade<0)this.leave(-6);
    c.repeats=c.silence=0;
    const end=c.clock.nowUs+fade;
    const step=()=>{
      const remaining=end-c.clock.nowUs;
      if(c.since!==undefined&&remaining>0){
        this.volume(c,remaining/fade);
        c.fade=c.clock.schedule(Math.min(remaining,Math.ceil(fade/16)),async()=>step());
        return;
      }
      this.halt(c);
      this.transition(c,c.clip?State.Open:State.Closed,0,c.position);
    };
    c.fade?.();step();
  }

  call(library:string,n:number,clock:ActiveScheduler):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(library==='midiclient.dll'&&(n===31||n===90)){
      cpu.range(a,4);
      if(this.clients.size>=32)this.leave(-4);
      const id=this.allocate(20);
      if(!id)this.leave(-4);
      cpu.u32(id,id+8);cpu.u32(id+4,0);
      for(let i=0;i<3;i++)cpu.u32(id+8+i*4,this.virtual('CMidiClientUtility',i));
      this.clients.set(id,{id,observer:a,clock,state:State.Closed,volume:5,position:0,repeats:0,silence:0});
      return id;
    }
    const c=this.clients.get(n===70||n===71?b:a);
    if(!c||c.clock!==clock)return;
    if(library==='CMidiClientUtility'){
      if(n===0||n===1)return this.destroy(c,n===1);
      if(n===2)return -5;
      return;
    }
    if(library!=='midiclient.dll')return;
    switch(n){
      case 1:c.volume=Math.max(0,Math.min(10,b|0));this.volume(c);return 0;
      case 3:{
        const silence=this.interval(cpu.reg(2));
        if((b|0)<0||silence<0)this.leave(-6);
        c.repeats=b;c.silence=silence;return 0;
      }
      case 28:{
        if(!c.clip)this.leave(-18);
        const position=Math.max(0,Math.min(c.clip.duration,this.interval(b)));
        const playing=!!c.timer;
        this.halt(c);c.position=position;
        if(playing)this.start(c);
        return 0;
      }
      case 32:
        if(c.timer)return 0;
        if(c.clip){
          if(c.position===c.clip.duration)c.position=0;
          this.start(c);
        }
        this.transition(c,c.clip?State.Playing:State.ClosedEngaged);
        return 0;
      case 33:this.stop(c,this.interval(b));return 0;
      case 34:
        if(c.state!==State.Closed||c.event||c.clip){
          this.close(c);this.transition(c,State.Closed);
        }
        return 0;
      case 36:case 39:this.open(c,b,n===39);return 0;
      case 47:return c.repeats;
      case 48:return 10;
      case 70:case 71:
        if(!c.clip)this.leave(-18);
        return this.putInterval(a,n===70?c.clip.duration:this.position(c));
      case 75:return c.state;
      case 76:return c.volume;
    }
  }
}
