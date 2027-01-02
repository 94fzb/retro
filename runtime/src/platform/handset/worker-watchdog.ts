// SPDX-License-Identifier: MIT
import {SessionClock} from '../../core/handset/clock';
import {observePageVisibility} from './visibility';

/** Time only foreground work owed by a Worker. A progress report renews
 * the idle timeout but never moves the hard deadline for that operation. */
export class WorkerWatchdog {
  private readonly clock=new SessionClock();
  private timer?:ReturnType<typeof setTimeout>;
  private deadline?:number;
  private limit=Infinity;
  private hidden=false;
  private readonly unsubscribe:()=>void;

  constructor(private readonly idleMs:number,private readonly expired:(atLimit:boolean)=>void){
    this.unsubscribe=observePageVisibility(this.visibility);
  }

  private visibility=(hidden:boolean)=>{
    if(this.hidden===hidden)return;
    this.hidden=hidden;
    if(hidden)this.clock.pause();
    else this.clock.resume();
    this.schedule();
  };

  private schedule(){
    clearTimeout(this.timer);
    if(this.hidden||this.deadline===undefined)return;
    const delay=Math.max(0,this.deadline-this.clock.monotonicMs());
    this.timer=setTimeout(()=>this.expired(this.deadline===this.limit),Math.ceil(delay));
  }

  start(maxMs=Infinity){
    const now=this.clock.monotonicMs();
    this.limit=now+maxMs;
    this.deadline=Math.min(this.limit,now+this.idleMs);
    this.schedule();
  }

  progress(){
    const now=this.clock.monotonicMs();
    if(this.deadline===undefined||now>=this.deadline)return;
    this.deadline=Math.min(this.limit,now+this.idleMs);
    this.schedule();
  }

  stop(){
    clearTimeout(this.timer);
    this.deadline=undefined;
  }

  close(){
    this.stop();
    this.unsubscribe();
  }
}
