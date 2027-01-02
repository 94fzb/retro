import type {ArmCpu} from '../handset/arm';
import type {Heap} from '../handset/heap';
import {ActiveScheduler} from './active';
import {Callbacks} from './callbacks';
import {pending,setRequestStatus} from './request-status';
import type {S60Link} from './linker';

const currentThreadHandle=0xffff8001; // e32const.h: KCurrentThreadHandle, KHandleNoClose

// TExcType to KException* categories from e32const.h.
const abort=1,kill=2,userInterrupt=4,fpe=8,fault=16,integer=32,debug=64;
const exceptionCategories=[
  userInterrupt,integer,debug,debug,integer,fault,fault,fault,fault,fault,fault,fault,fault,
  fpe,fpe,fpe,fpe,fpe,fpe,fpe,abort,kill,userInterrupt,fault,fault,
];

// RThread::RequestComplete can wake a worker while the signalling thread
// still holds the queue's mutex. Preserve its blocked Wait on that thread's
// own call stack. Recursive ownership ends only at the last Signal.
export class GuestMutex {
  constructor(readonly name?:string){}
  owner=0;
  depth=0;
  private readonly blocked=new Set<GuestThread>();
  async wait(thread:GuestThread){
    if(thread.id===1)throw Error('S60 线程正在等待互斥锁');
    this.blocked.add(thread);
    try{
      while(this.owner&&this.owner!==thread.id)await thread.suspend();
    }finally{this.blocked.delete(thread);}
  }
  acquire(thread:GuestThread){
    if(this.owner&&this.owner!==thread.id)throw Error('S60 线程正在等待互斥锁');
    this.owner=thread.id;
    this.depth++;
  }
  release(thread:GuestThread){
    if(this.owner!==thread.id)throw Error('S60 线程未持有互斥锁');
    if(--this.depth)return;
    this.owner=0;
    return this.blocked.values().next().value;
  }
}

// A thread ID names a task. Each successful Open creates a separate, closable
// reference to it. EOwnerThread limits use of that reference to the caller.
export class ThreadHandles {
  private readonly handles=new Map<number,{thread:GuestThread;owner:number}>();
  private readonly workers=new Set<GuestThread>();
  constructor(private readonly main:GuestThread,private readonly current:()=>GuestThread,
              private readonly next:()=>number,private readonly releaseUnstarted?:(thread:GuestThread)=>void,
              private readonly resume?:(thread:GuestThread)=>Promise<number>){
    main.bindWaiters(current,this.notify);
  }

  // Completing a logon can run inside another worker's exit path. Defer
  // the context switch until its registers and stack have been released.
  private readonly notify=(owner:GuestThread)=>{
    const resume=this.resume;
    if(!resume||!owner.canWake)return;
    this.main.scheduler.schedule(0,async()=>{if(owner.canWake)await resume(owner);},owner.watchedBy);
  };

  // The host advances only the main thread clock. A timed device callback
  // still runs with the register state and heap of the requesting thread.
  scheduleDevice(resume:(thread:GuestThread)=>Promise<number>){
    const owner=this.current();
    return (delayUs:number,dispatch:()=>Promise<void>)=>{
      if(owner===this.main)return owner.scheduler.schedule(delayUs,dispatch);
      let cancel=this.main.scheduler.schedule(delayUs,async()=>{
        if(owner.exited)return;
        cancel=owner.scheduler.schedule(0,dispatch);
        await resume(owner);
      },owner.watchedBy);
      return ()=>cancel();
    };
  }

  // The regular EKA2 timer queue ticks at 64 Hz. In particular a worker
  // polling with User::After(1) must sleep for a tick, not consume every
  // callback in the UI frame before any other timer can become ready.
  afterTicks(delayUs:number,resume:(thread:GuestThread)=>Promise<number>){
    return this.after(delayUs>0?Math.max(15625,delayUs):delayUs,resume);
  }

  // User::After is synchronous for the caller. Only the main scheduler
  // advances with host frames, including while a worker is suspended.
  after(delayUs:number,resume:(thread:GuestThread)=>Promise<number>){
    const thread=this.current();
    if(thread===this.main||delayUs<0||delayUs!==(delayUs|0))return;
    return thread.sleep(this.main.scheduler,delayUs,resume);
  }

  // The parent owns context switches. A worker releasing another worker
  // queues the wakeup on the main clock instead of nesting CPU transfers.
  wake(thread:GuestThread,resume:(thread:GuestThread)=>Promise<number>){
    if(!thread.canWake)return;
    if(this.current()===this.main)return resume(thread);
    this.main.scheduler.schedule(0,async()=>{if(thread.canWake)await resume(thread);},thread.watchedBy);
  }

  async waitForRequest(a:number,b:number|undefined,resume:(thread:GuestThread)=>Promise<number>,frame?:()=>Promise<number>){
    const caller=this.current(),scheduler=caller.scheduler;
    if(caller!==this.main)return caller.waitForRequest(a,b,this.main.scheduler,resume);
    return scheduler.waitForRequest(a,b,frame);
  }

  // A worker in CActiveScheduler::Start can be woken by RequestComplete,
  // device I/O or its earliest timer. Keep a single deadline on the main
  // clock. An earlier wake can cancel or replace the timer in its RunL.
  async runScheduler(resume:(thread:GuestThread)=>Promise<number>){
    const worker=this.current(),clock=this.main.scheduler;
    if(worker===this.main)return clock.pump();
    let time=clock.nowUs;
    for(;;){
      worker.scheduler.advanceSuspended(clock.nowUs-time);
      time=clock.nowUs;
      const before=worker.scheduler.nowUs;
      const slice=await worker.scheduler.runSlice(256,0);
      // A synchronous timer wait inside RunL already advanced this clock.
      time=Math.min(clock.nowUs,time+worker.scheduler.nowUs-before);
      if(slice.state==='stopped')return 0;
      if(slice.state==='budget')throw Error('S60 辅助线程调度回调超过预算');
      const complete=worker.completions.shift();
      if(complete){await complete();continue;}
      const cancel=slice.nextDueUs===undefined?undefined:
        clock.schedule(slice.nextDueUs-slice.nowUs,async()=>{if(!worker.exited)await resume(worker);},worker.watchedBy);
      try{await worker.suspend();}
      finally{cancel?.();}
    }
  }

  get canCreate(){
    return this.workers.size<8&&this.handles.size<64;
  }
  adoptActive(address:number){
    const target=this.current().scheduler;
    if(target.adopt(address,this.main.scheduler))return;
    for(const thread of this.workers)
      if(!thread.exited&&target.adopt(address,thread.scheduler))return;
  }
  add(handle:number,thread:GuestThread,owner:number){
    if(thread!==this.main&&!this.workers.has(thread)){
      this.workers.add(thread);
      thread.bindWaiters(this.current,this.notify);
    }
    this.handles.set(handle,{thread,owner:owner===1?this.current().id:0});
  }
  owns(handle:number){return this.handles.has(handle);}
  rename(name:string){
    if(name.length>80||!name)return -6;
    if(/[^\x20-\x7e]|[*?:]/.test(name))return -28;
    const thread=this.current(),lower=name.toLowerCase();
    const taken=(item:GuestThread)=>item!==thread&&!item.exited&&item.name?.toLowerCase()===lower;
    if(taken(this.main)||[...this.workers].some(taken))return -11;
    thread.name=name;
    return 0;
  }
  open(previous:number,low:number,high:number,owner:number){
    if(owner!==0&&owner!==1)return -6;
    if(this.owns(previous))return -14;
    if(high||!low)return -1;
    const thread=low===this.main.id?this.main:[...this.workers].find(t=>t.id===low);
    if(!thread||thread.exited)return -1;
    if(this.handles.size>=64)return -4;
    const handle=this.next();
    this.add(handle,thread,owner);
    return handle;
  }
  get(handle:number){
    if(handle===currentThreadHandle)return this.current();
    const entry=this.handles.get(handle);
    if(!entry||entry.owner&&entry.owner!==this.current().id)throw Error('S60 线程句柄无效');
    return entry.thread;
  }
  close(handle:number){
    if(handle===currentThreadHandle)return true;
    if(!this.handles.has(handle))return false;
    const thread=this.get(handle);
    this.handles.delete(handle);
    if(this.workers.has(thread)&&!thread.started&&![...this.handles.values()].some(h=>h.thread===thread)){
      this.workers.delete(thread);
      thread.exited=true;
      thread.completeExit(-3);
      this.releaseUnstarted?.(thread);
    }
    return true;
  }
  closeOwned(){
    const owner=this.current();
    if(owner.exited){
      this.workers.delete(owner);
      this.main.dropWaiters(owner);
      for(const worker of this.workers)worker.dropWaiters(owner);
    }
    for(const [handle,entry] of this.handles)if(entry.owner===owner.id)this.close(handle);
  }
}

// Threads share the guest address space and execution budget. Transfers are
// cooperative at service boundaries; at most one task owns the WASM CPU.
export class GuestThread {
  fbsSession?:{address:number;count:number;heap:Heap};
  critical=0;
  name?:string;
  readonly completions:(()=>Promise<number>)[]=[];
  readonly tls=new Map<number,number>();
  readonly cleanup:{ptr:number;destroy?:number;base?:boolean;close?:()=>void}[]=[];
  readonly marks:{handler:number;depth:number}[]=[];
  readonly exceptions:{ptr:number;reason:number;caught:boolean}[]=[];
  readonly scheduler:ActiveScheduler;
  readonly callbacks:Callbacks;
  trapHandler=0;
  // User::RaiseException is separate from C++ leaves and the host's RAM
  // and instruction guards. A handler belongs only to its registering thread.
  exceptionHandler=0;
  exceptionMask=0;
  handlesException(type:number){
    return !!this.exceptionHandler&&!!(exceptionCategories[type]&this.exceptionMask);
  }
  async raiseException(type:number){
    if(!this.handlesException(type))throw Error('S60 Panic USER-EXEC 3');
    await this.invoke(this.exceptionHandler,type);
    return 0;
  }
  strtokNext=0;
  depth=0;
  priority=0;
  schedulerAddress=0;
  private readonly registers=new Uint32Array(17);
  private wake?:()=>void;
  private release?:()=>void;
  private sleeping=false;
  private launched=false;
  get started(){return this.launched;}
  // A signal can precede the initial Resume or arrive during User::After.
  // Keep it pending without starting a thread or shortening the delay.
  get canWake(){return !!this.wake&&!this.sleeping&&!this.exited;}
  exited=false;
  // TExitType in E32CONST.H. Completing a thread or calling User::Exit
  // is EExitKill, even with a nonzero exit reason. Suspension is pending.
  get exitType(){return this.exited?0:3;}
  private readonly waiters=new Map<number,{kind:'rendezvous'|'logon';owner?:GuestThread}>();
  private current?:()=>GuestThread;
  private notify?:(owner:GuestThread)=>void;
  private waiting?:[number,number|undefined];
  bindWaiters(current:()=>GuestThread,notify:(owner:GuestThread)=>void){
    this.current=current;this.notify=notify;
  }
  dropWaiters(owner:GuestThread){
    for(const [status,request] of this.waiters)if(request.owner===owner)this.waiters.delete(status);
  }
  // A synchronous main-thread join may depend on a worker which itself
  // joined a helper. Advance only events on the actual wait chain.
  readonly watchedBy=(status:number,other?:number)=>this.neededFor(status,other,new Set());
  private neededFor(status:number,other:number|undefined,seen:Set<GuestThread>):boolean{
    if(seen.has(this))return false;
    seen.add(this);
    if(this.waiters.has(status)||other!==undefined&&this.waiters.has(other))return true;
    for(const [ptr,{owner}] of this.waiters){
      if(owner?.waiting?.includes(ptr)&&owner.neededFor(status,other,seen))return true;
    }
    return false;
  }
  private exitReason?:number;
  constructor(private readonly cpu:ArmCpu,readonly id:number,readonly heap:Heap,
              readonly stackStart:number,readonly stackTop:number,
              private readonly invoke:(address:number,...args:number[])=>Promise<number>,
              allocate:(size:number,required:boolean)=>number,virtual:S60Link['virtual'],
              private readonly entry=0,private readonly argument=0,runActive?:(object:number)=>Promise<void>){
    this.scheduler=new ActiveScheduler(cpu,invoke,runActive);
    this.callbacks=new Callbacks(cpu,this.scheduler,allocate,p=>heap.free(p,0),virtual,invoke);
    this.registers[13]=stackTop;
    this.registers[16]=cpu.reg(16)&~32;
  }
  save(){
    for(let i=0;i<=16;i++)this.registers[i]=this.cpu.reg(i);
  }
  restore(){
    for(let i=0;i<=16;i++)this.cpu.reg(i,this.registers[i]);
  }

  private watch(status:number,kind:'rendezvous'|'logon'){
    if(this.waiters.has(status)||this.waiters.size>=32)throw Error('S60 线程通知请求重复或过多');
    this.cpu.range(status,8);
    const reason=kind==='logon'?this.exitReason:undefined;
    setRequestStatus(this.cpu,status,this.exited?reason??-13:pending);
    if(!this.exited)this.waiters.set(status,{kind,owner:this.current?.()});
  }
  rendezvous(status:number){this.watch(status,'rendezvous');}
  logon(status:number){this.watch(status,'logon');}
  private finishRequest(status:number,reason:number){
    const request=this.waiters.get(status);
    if(!request)return -1;
    this.waiters.delete(status);
    if(request.owner?.exited)return 0;
    setRequestStatus(this.cpu,status,reason);
    if(request.owner)this.notify?.(request.owner);
    return 0;
  }
  cancelRendezvous(status:number){return this.waiters.get(status)?.kind==='rendezvous'?this.finishRequest(status,-3):-1;}
  cancelLogon(status:number){return this.waiters.get(status)?.kind==='logon'?this.finishRequest(status,-3):-1;}
  completeRendezvous(reason:number){
    for(const [status,{kind}] of this.waiters)if(kind==='rendezvous')this.finishRequest(status,reason);
  }
  completeExit(reason:number){
    this.exitReason=reason;
    for(const status of this.waiters.keys())this.finishRequest(status,reason);
  }

  sleep(clock:ActiveScheduler,delayUs:number,resume:(thread:GuestThread)=>Promise<number>){
    if(!this.release)return;
    clock.schedule(delayUs,async()=>{
      this.sleeping=false;
      await resume(this);
    },this.watchedBy);
    this.sleeping=true;
    return this.suspend().then(()=>0);
  }

  // User::WaitForRequest blocks a worker until its exact status (or either
  // status for the two-request overload) is signalled. A plain Resume or
  // RequestComplete for another status must not release this call.
  async waitForRequest(status:number,other?:number,clock?:ActiveScheduler,resume?:(thread:GuestThread)=>Promise<number>){
    if(!this.release)return false;
    this.waiting=[status,other];
    try{return await this.waitForSignal(status,other,clock,resume);}
    finally{this.waiting=undefined;}
  }
  private async waitForSignal(status:number,other?:number,clock?:ActiveScheduler,resume?:(thread:GuestThread)=>Promise<number>){
    while(!this.scheduler.takeRequest(status,other)){
      const delay=this.scheduler.requestDelay(status,other);
      if(!clock||!resume||delay===undefined){await this.suspend();continue;}
      const time=clock.nowUs;
      const cancel=clock.schedule(delay,async()=>{if(!this.exited)await resume(this);},this.watchedBy);
      try{await this.suspend();}
      finally{cancel();}
      await this.scheduler.after(clock.nowUs-time);
    }
    return true;
  }

  // Preserve the native call stack and the pending service invocation.
  suspend(){
    if(!this.release)throw Error('S60 线程无法挂起');
    const signal=this.release;
    this.release=undefined;
    return new Promise<void>(resolve=>{this.wake=resolve;signal();});
  }
  private failure?:{error:unknown};
  private async start(){
    try{this.completeExit(await this.invoke(this.entry,this.argument));}
    catch(error){this.failure={error};}
    finally{
      this.exited=true;
      this.release!();
      this.release=undefined;
    }
  }
  async run(){
    // RThread::Resume and RequestComplete cannot shorten User::After.
    if(this.sleeping)return;
    if(this.exited||this.release)throw Error('S60 辅助线程状态无效');
    const wait=new Promise<void>(resolve=>{this.release=resolve;});
    if(!this.launched){
      this.launched=true;
      void this.start();
    }else{
      const wake=this.wake;
      if(!wake)throw Error('S60 线程没有待恢复的调用');
      this.wake=undefined;
      wake();
    }
    await wait;
    if(this.failure)throw this.failure.error;
  }
}
