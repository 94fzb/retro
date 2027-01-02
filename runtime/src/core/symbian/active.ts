import type {ArmCpu} from '../handset/arm';
import {pending,RequestSignals,setRequestStatus} from './request-status';

// Cooperative single-thread model of CActive, TRequestStatus and RTimer.
// EABI layout and dispatch order follow SymbianSource kernel/eka/euser/cbase/ub_act.cpp.
const activeFlag=1, pendingFlag=2;
const maxCallbacksPerSlice=256;
interface ActiveObject {priority:number;added:boolean}
interface WaitLoop {owner:number|null;stopped:boolean;callback?:[number,number]}
interface ActivityClock {readonly sequence:number;elapsedUs():number}
interface Timer {
  status:number;
  due:number;
  lock?:{phase:number;lastDue:number;result:number};
  inactivity?:{clock:ActivityClock;sequence:number;interval:number};
}
interface ScheduledEvent {
  due:number;
  dispatch:()=>Promise<void>;
  afterReady?:boolean;
  neededFor?:(status:number,other?:number)=>boolean;
}
export interface SchedulerSlice {
  state:'idle'|'stopped'|'timer'|'budget';
  callbacks:number;
  nowUs:number;
  nextDueUs?:number;
}

export class ActiveScheduler {
  readonly signals=new RequestSignals();
  // Reinsert on Add so equal priorities follow registration order.
  private readonly objects=new Map<number,ActiveObject>();
  private readonly timers=new Map<number,Timer>();
  private readonly requests=new Map<number,Timer>();
  private readonly events=new Set<ScheduledEvent>();
  private next=0x54000001;
  private running=false;
  private stopRequested=false;
  private readonly waits=new Set<number>();
  private readonly loops:WaitLoop[]=[];
  private probeLeft?:number;
  private time=0;
  // Fraction of the wall second at creation, supplied by the guest clock.
  private secondOffset=0;
  alignSeconds(wallMs:number){
    this.secondOffset=((Math.floor(wallMs%1000*1000)-this.time)%1000000+1000000)%1000000;
  }
  private until=0;
  constructor(private readonly cpu:ArmCpu,
    private readonly invoke:(addr:number,...args:number[])=>Promise<number>,
    private readonly runActive?:(object:number)=>Promise<void>){}

  private complete(status:number,result:number){
    setRequestStatus(this.cpu,status,result,this.signals);
    const timer=this.requests.get(status);
    if(timer){
      timer.status=0;
      timer.inactivity=undefined;
      this.requests.delete(status);
    }
  }

  close(id:number){
    const timer=this.timers.get(id);
    if(timer?.status)this.complete(timer.status,-3);
    return this.timers.delete(id);
  }

  private nextDue(){
    let due=Infinity;
    for(const timer of this.requests.values())due=Math.min(due,timer.due);
    for(const event of this.events)due=Math.min(due,event.due);
    return due;
  }

  get nowUs(){return this.time;}
  get stopping(){return this.loops.at(-1)?.stopped??this.stopRequested;}

  // us_exec.cpp: WaitForRequest always waits for at least one signal.
  // Unrelated signals are reposted on return, so it suffices to consume
  // exactly one when a selected status is ready. No RunL re-entry here.
  private readyRequest(a:number,b?:number){
    return this.cpu.u32(a)!==pending||b!==undefined&&this.cpu.u32(b)!==pending;
  }
  takeRequest(a:number,b?:number){
    this.completeDue();
    return this.readyRequest(a,b)&&this.signals.take();
  }
  requestDelay(a:number,b?:number){
    const any=this.readyRequest(a,b);
    let due=Infinity;
    for(const [ptr,timer] of this.requests)
      if(any||ptr===a||ptr===b)due=Math.min(due,timer.due);
    if(Number.isFinite(due))return Math.max(0,due-this.time);
  }

  // Logon and Rendezvous may depend on a worker sleeping on this clock.
  // While the parent is blocked only the requested worker may run, never
  // a main-thread RunL, an unrelated device callback or a nested pump.
  async waitForRequest(a:number,b?:number,frame?:()=>Promise<number>){
    let callbacks=0;
    while(!this.takeRequest(a,b)){
      const delay=this.requestDelay(a,b);
      let next:ScheduledEvent|undefined;
      for(const event of this.events)if(event.neededFor?.(a,b)&&(!next||event.due<next.due))next=event;
      if(!next||delay!==undefined&&this.time+delay<=next.due){
        if(delay===undefined||await this.after(delay,frame)===undefined)return false;
        continue;
      }
      if(++callbacks>maxCallbacksPerSlice||this.probeLeft===0)throw Error('S60 线程等待回调超过预算');
      if(this.probeLeft!==undefined)this.probeLeft--;
      if(await this.after(Math.max(0,next.due-this.time),frame)===undefined)return false;
      if(this.events.delete(next))await next.dispatch();
    }
    return true;
  }

  // Main-thread User::After blocks this call stack, not the browser. Spend
  // time already supplied by the host before waiting for another frame.
  // Timers can expire, but RunL and device callbacks cannot re-enter here.
  async after(delayUs:number,nextFrame?:()=>Promise<number>){
    const wake=this.time+delayUs;
    if(delayUs<0||delayUs!==(delayUs|0)||!Number.isSafeInteger(wake))return;
    if(nextFrame&&delayUs){
      let available=this.running?Math.max(this.time,this.until):this.time,stalled=0;
      while(available<wake){
        const elapsed=await nextFrame();
        if(elapsed<0||!Number.isSafeInteger(available+elapsed))throw Error('S60 调度时间无效');
        if(!elapsed&&++stalled>16)throw Error('S60 宿主时钟未推进');
        if(elapsed)stalled=0;
        available+=elapsed;
      }
      if(this.running)this.until=available;
    }
    this.time=wake;
    this.completeDue();
    return 0;
  }

  // An external event has already arrived when a worker is resumed.
  // Anchor callbacks to that instant before they can arm another timer.
  advanceSuspended(elapsedUs:number){
    if(this.running||elapsedUs<0||!Number.isSafeInteger(this.time+elapsedUs))
      throw Error('S60 辅助线程调度时间无效');
    this.time+=elapsedUs;
  }

  // Service callbacks run on the calling thread, never from a host timer
  // while the guest is inside another service. Use the same slice budget as RunL.
  schedule(delayUs:number,dispatch:()=>Promise<void>,neededFor?:ScheduledEvent['neededFor']){
    const due=this.time+delayUs;
    if(delayUs<0||!Number.isSafeInteger(due)||this.events.size>=256)
      throw Error('S60 异步事件数量或时间无效');
    const event={due,dispatch,neededFor};
    this.events.add(event);
    return ()=>this.events.delete(event);
  }

  // Deferred worker jobs may run on a zero-time poll when nothing has
  // completed yet. Give an already-ready AO one turn before the job,
  // without starving it behind a self-rearming idle object.
  scheduleWork(dispatch:()=>Promise<void>){
    if(this.events.size>=256)throw Error('S60 异步事件数量超过限制');
    const event={due:this.time,dispatch,afterReady:true};
    this.events.add(event);
    return ()=>this.events.delete(event);
  }

  /** Reserve a slot before starting browser I/O. Settlement only wakes the
   * owning thread. Neither guest memory nor a full queue can be touched from
   * the host continuation. Unsettled work has no virtual-time deadline. */
  scheduleResult<T>(start:()=>Promise<T>,dispatch:(result:T|undefined)=>Promise<void>){
    if(this.events.size>=256)throw Error('S60 异步事件数量超过限制');
    let value:T|undefined;
    const event:ScheduledEvent={due:Infinity,dispatch:()=>dispatch(value)};
    this.events.add(event);
    const ready=(result?:T)=>{
      if(!this.events.has(event))return;
      value=result;
      event.due=this.time;
    };
    void Promise.resolve().then(()=>this.events.has(event)?start():undefined).then(ready,()=>ready());
    return ()=>this.events.delete(event);
  }

  private completeDue(){
    for(const timer of this.requests.values()){
      const idle=timer.inactivity;
      if(idle&&idle.sequence!==idle.clock.sequence){
        idle.sequence=idle.clock.sequence;
        timer.due=this.time+Math.max(0,idle.interval-idle.clock.elapsedUs());
      }
      if(timer.due<=this.time)this.complete(timer.status,timer.lock?.result??0);
    }
  }

  private ready(){
    let ready=0,priority=-Infinity;
    for(const [object,item] of this.objects){
      if(item.added && item.priority>priority && (this.cpu.u32(object+8)&activeFlag)
          && this.cpu.u32(object+4)!==pending){
        ready=object;
        priority=item.priority;
      }
    }
    return ready;
  }

  private clearActive(object:number){
    if((this.cpu.u32(object+8)&activeFlag)&&this.cpu.u32(object+4)!==pending)this.signals.take();
    this.cpu.u32(object+8,this.cpu.u32(object+8)&~(activeFlag|pendingFlag));
  }

  /**
   * Dispatch one bounded slice. Omit advanceUs for the launch probe's fast
   * forward mode, or supply elapsed virtual microseconds (zero polls now).
   * After a budget yield resume from nowUs, keeping this scheduler and CPU.
   * The frame host can also yield between callbacks before dispatching
   * more expensive work. Never interrupt a running guest callback.
   */
  async runSlice(maxCallbacks=maxCallbacksPerSlice,advanceUs?:number,shouldYield?:()=>boolean):Promise<SchedulerSlice>{
    if(this.running)throw Error('尚未支持 S60 嵌套调度器');
    if(!Number.isInteger(maxCallbacks)||maxCallbacks<1||maxCallbacks>maxCallbacksPerSlice)
      throw Error('S60 调度回调预算无效');
    if(advanceUs!==undefined && (advanceUs<0||!Number.isSafeInteger(this.time+advanceUs)))
      throw Error('S60 调度时间无效');
    const previousUntil=this.until;
    this.until=advanceUs===undefined?Infinity:this.time+advanceUs;
    let callbacks=0;
    const result=(state:SchedulerSlice['state']):SchedulerSlice=>{
      const due=this.nextDue();
      return Number.isFinite(due)?{state,callbacks,nowUs:this.time,nextDueUs:due}:{state,callbacks,nowUs:this.time};
    };
    this.running=true;
    if(!this.loops.length)this.stopRequested=false;
    try{
      for(;;){
        // Complete all timers at this instant before applying AO priorities.
        this.completeDue();
        let event:ScheduledEvent|undefined;
        for(const entry of this.events){
          if(entry.due<=this.time){event=entry;break;}
        }
        const object=this.ready();
        if(event||object){
          if(callbacks===maxCallbacks||this.probeLeft===0||shouldYield?.()){
            // A self-rearming CIdle must not freeze the host-driven clock.
            // Stop at the next deadline so the next slice can prioritize it.
            if(Number.isFinite(this.until)){
              this.time=Math.max(this.time,Math.min(this.until,this.nextDue()));
              this.completeDue();
            }
            return result('budget');
          }
          callbacks++;
          if(this.probeLeft!==undefined)this.probeLeft--;
          if(object&&event?.afterReady){
            event.afterReady=false;
            event=undefined;
          }
          if(event){
            this.events.delete(event);
            await event.dispatch();
          }else{
            this.clearActive(object);
            if(this.runActive)await this.runActive(object);
            else await this.invoke(this.cpu.u32(this.cpu.u32(object)+4*4),object); // RunL
          }
          if(this.stopping)return result('stopped');
          continue;
        }
        const due=this.nextDue();
        if(!Number.isFinite(due)||due>this.until){
          if(Number.isFinite(this.until))this.time=Math.max(this.time,this.until);
          return result(Number.isFinite(due)?'timer':'idle');
        }
        if(callbacks===maxCallbacks)return result('budget');
        this.time=due;
      }
    }finally{this.running=false;this.until=previousUntil;}
  }

  // Nested CActiveSchedulerWait::Start must not fast-forward a second
  // 256-event loop after the diagnostics screen has spent its allowance.
  async sample(maxCallbacks:number){
    if(this.probeLeft!==undefined)throw Error('S60 启动采样已开始');
    this.probeLeft=maxCallbacks;
    try{return await this.runSlice(maxCallbacks);}
    finally{this.probeLeft=undefined;}
  }

  /** The one-shot probe must not report an idle or suspended app as exited. */
  async pump(){
    const {state}=await this.runSlice();
    if(state==='stopped')return 0;
    if(state==='budget'&&this.probeLeft===0)throw Error('已完成启动采样，可尝试交互运行');
    if(state==='budget')throw Error('S60 定时事件超过启动预算');
    throw Error('S60 调度器正在等待外部事件');
  }

  // CActive construction does not bind the object to a thread. A worker
  // may Add an object prepared by its creator, but cannot steal a live AO.
  adopt(a:number,source:ActiveScheduler){
    if(this.cpu!==source.cpu||this.objects.has(a))return false;
    const item=source.objects.get(a);
    if(!item||item.added||this.cpu.u32(a+8)&activeFlag)return false;
    source.objects.delete(a);
    this.objects.set(a,item);
    return true;
  }

  private add(a:number,item:ActiveObject){
    // CActive::IsAdded is inline and tests iLink.iNext. Keep a local link
    // marker in guest memory; queue traversal is handled by objects above.
    this.cpu.u32(a+12,a+12);
    this.cpu.u32(a+16,a+12);
    item.added=true;
    this.objects.delete(a);
    this.objects.set(a,item);
  }

  private async cancel(a:number){
    if(this.cpu.u32(a+8)&activeFlag){
      await this.invoke(this.cpu.u32(this.cpu.u32(a)+3*4),a); // DoCancel
      this.clearActive(a);
    }
  }

  // A modal wait runs the same input/timer loop as the application. Only
  // one-shot diagnostics should fast-forward timers without a frame host.
  startWait(a:number,loop:()=>Promise<number>){
    return this.startLoop(loop,a);
  }

  // CActiveScheduler::Start (#426) has no wait object. Stop unwinds the
  // innermost anonymous loop. AsyncStop detaches its own loop immediately,
  // but the callback waits for nested loops to return (ub_act.cpp).
  // Keep the same clock and callback budget even through a nested RunL.
  async startLoop(loop:()=>Promise<number>,a:number|null=null){
    if(this.loops.length>=4||a!==null&&(!this.waits.has(a)||this.waitLoop(a)))
      throw Error('S60 等待循环状态无效');
    const running=this.running,frame:WaitLoop={owner:a,stopped:false};
    if(a!==null)this.cpu.u32(a+4,a);
    this.loops.push(frame);
    this.running=false;
    let result:number;
    try{result=await loop();}
    finally{
      this.running=running;
      this.loops.pop();
      // A detached wait can already have been deleted and its address reused.
      if(a!==null&&!frame.stopped)this.cpu.u32(a+4,0);
    }
    if(frame.callback)await this.invoke(...frame.callback);
    return result;
  }

  private waitLoop(owner?:number|null){
    for(let i=this.loops.length-1;i>=0;i--){
      const loop=this.loops[i];
      if(!loop.stopped&&(owner===undefined||loop.owner===owner))return loop;
    }
  }

  private stopWait(a:number,callback?:number){
    const loop=this.waitLoop(a);
    if(!loop)return;
    if(callback!==undefined){
      const entry=this.cpu.u32(callback),arg=this.cpu.u32(callback+4);
      if(entry)loop.callback=[entry,arg];
    }
    this.cpu.u32(a+4,0);
    loop.stopped=true;
    return 0;
  }

  async call(n:number,a=this.cpu.reg(0),b=this.cpu.reg(1),c=this.cpu.reg(2),activity?:ActivityClock):Promise<number|undefined>{
    const {cpu}=this;
    const item=this.objects.get(a);
    switch(n){
      case 508:case 509: // CActiveSchedulerWait. IsStarted reads iLoop inline.
        if(this.waits.size>=128)throw Error('S60 等待对象过多');
        cpu.u32(a+4,0);this.waits.add(a);return a;
      case 511:case 512:
        if(!this.waits.delete(a))return;
        this.stopWait(a);
        return a;
      case 505:return this.startWait(a,()=>this.pump());
      case 1597:return Number(this.waitLoop()?.owner===a);
      case 506:return this.stopWait(a,b);
      case 507:return this.stopWait(a);
      case 887:return this.call(1091,a,b);
      case 881:return this.call(925,a+28);
      case 882:case 884:case 885:case 2080:
        if(!item?.added||cpu.u32(a+8)&activeFlag)throw Error('S60 活动对象状态无效');
        await this.call(n===882?924:n===884?927:n===2080?930:928,a+28,a+4,b,activity);
        return this.call(1090,a);
      case 886:return this.call(929,a+28);
      case 889:case 890:
        this.close(cpu.u32(a+28));
        cpu.u32(a+28,0);
        this.clearActive(a);
        return this.call(1094,a);
      case 1091: // CActive, status at +4, flags at +8 and TPriQueLink at +12
        cpu.fill(a+4,0,24);cpu.u32(a+20,b);
        this.objects.set(a,{priority:b|0,added:false});return a;
      case 424:
        if(!item||item.added)throw Error('S60 活动对象注册无效');
        this.add(a,item);return 0;
      case 1086:
        if(!item||cpu.u32(a+8)&activeFlag)throw Error('S60 活动对象无法调整优先级');
        cpu.u32(a+20,b);item.priority=b|0;
        if(item.added)this.add(a,item);
        return 0;
      case 1087:
        if(!item?.added)throw Error('S60 活动对象未注册');
        await this.cancel(a);
        item.added=false;
        cpu.fill(a+12,0,8);return 0;
      case 1090:
        if(!item?.added||cpu.u32(a+8)&activeFlag)throw Error('S60 活动对象状态无效');
        cpu.u32(a+8,cpu.u32(a+8)|activeFlag);return 0;
      case 1088:
        if(!item)return;
        await this.cancel(a);return 0;
      case 1089:if(item)return b;return; // Default RunError propagates the reason.
      case 1093:case 1094:
        if(!item)return;
        if(cpu.u32(a+8)&activeFlag)throw Error('S60 销毁活动对象前必须取消请求');
        cpu.fill(a+12,0,8);
        this.objects.delete(a);return a;
      case 617: // User::RequestComplete(TRequestStatus*&, TInt)
        this.complete(cpu.u32(a),b);cpu.u32(a,0);return 0;
      case 925:{
        const handle=this.next++;
        cpu.u32(a,handle);this.timers.set(handle,{status:0,due:0});return 0;
      }
      case 924:case 927:case 928:case 929:case 930:{
        const timer=this.timers.get(cpu.u32(a));
        if(!timer)throw Error('S60 定时器句柄无效');
        if(n===929){
          timer.lock=undefined;
          if(timer.status)this.complete(timer.status,-3);
          return 0;
        }
        if(timer.status||this.requests.has(b))throw Error('S60 定时器重复启动');
        if(n===927){ // RTimer::Lock (us_exec.cpp, e32const.h).
          if(c>11)throw Error('S60 秒同步定时器刻度无效');
          // Always pick the next phase, even when armed exactly at a
          // boundary. First completion and missed beats report KErrGeneral.
          const phase=Math.round((c+1)*1000000/12);
          const now=this.time+this.secondOffset;
          const due=this.time+phase-now%1000000+(phase<=now%1000000?1000000:0);
          if(!Number.isSafeInteger(due))throw Error('S60 定时器延迟无效');
          cpu.range(b,8);
          const result=timer.lock?.phase===phase&&timer.lock.lastDue+1000000===due?0:-2;
          timer.lock={phase,lastDue:due,result};
          timer.due=due;timer.status=b;this.requests.set(b,timer);
          cpu.u32(b,pending);cpu.u32(b+4,cpu.u32(b+4)|pendingFlag);
          return 0;
        }
        timer.lock=undefined;
        if(n===924){
          // us_exec.cpp: a missed inactivity deadline waits for the
          // next activity. Zero seconds means the next activity itself.
          cpu.range(b,8);
          const seconds=c|0;
          if(seconds<0||seconds*1000>0x7fffffff){
            this.complete(b,seconds<0?-6:-9);
            return 0;
          }
          const clock=activity??{sequence:0,elapsedUs:()=>this.time};
          const interval=seconds*1000000,remaining=interval-clock.elapsedUs();
          const due=this.time+Math.max(0,remaining);
          if(!Number.isSafeInteger(due)){this.complete(b,-9);return 0;}
          timer.inactivity={clock,sequence:clock.sequence,interval};
          timer.due=remaining>0?due:Infinity;
          cpu.u32(b,pending);cpu.u32(b+4,cpu.u32(b+4)|pendingFlag);
          timer.status=b;this.requests.set(b,timer);
          return 0;
        }
        const due=this.time+(c|0);
        if((c|0)<0||!Number.isSafeInteger(due))throw Error('S60 定时器延迟无效');
        cpu.range(b,8);
        cpu.u32(b,pending);cpu.u32(b+4,cpu.u32(b+4)|pendingFlag);
        timer.status=b;timer.due=due;
        this.requests.set(b,timer);return 0;
      }
      case 425:{
        const loop=this.waitLoop(null);
        if(loop)loop.stopped=true;
        else this.stopRequested=true; // Outer host-driven application loop.
        return 0;
      }
      case 426:return this.startLoop(()=>this.pump());
    }
  }
}
