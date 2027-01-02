import {pending,setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';

// TRequestStatus contains the result followed by EActive / ERequestPending.
type Operation='start'|'progress'|'traffic'|'resolve'|'connect'|'send'|'read'|'shutdown';
interface Request {
  owner:object;
  operation:Operation;
  status:number;
  scheduler:ActiveScheduler;
  run:()=>number;
  accepts?:()=>boolean;
  ready:Promise<void>;
  notify:()=>void;
  unschedule?:()=>void;
}

/** Service completions run either in the caller's scheduler or at a synchronous
 * User::WaitForRequest. Never resume ARM or touch RAM from an HTTP callback. */
export class SocketRequests {
  private readonly pending=new Map<number,Request>();
  constructor(private readonly cpu:ArmCpu,private readonly scheduler:()=>ActiveScheduler){}

  private find(owner:object,operation:Operation){
    for(const task of this.pending.values())
      if(task.owner===owner&&task.operation===operation)return task;
  }

  start(owner:object,operation:Operation,status:number,run:()=>number,waiting=false,accepts?:()=>boolean){
    if(this.pending.has(status))throw Error('S60 套接字请求状态重复使用');
    const scheduler=this.scheduler();
    if(this.find(owner,operation))return setRequestStatus(this.cpu,status,-14,scheduler.signals);
    let notify!:()=>void;
    const ready=new Promise<void>(resolve=>{notify=resolve;});
    setRequestStatus(this.cpu,status,pending,scheduler.signals);
    this.pending.set(status,{owner,operation,status,scheduler,run,ready,notify,accepts});
    if(!waiting)this.wake(owner,operation);
    return 0;
  }

  wake(owner:object,operation:Operation){
    const task=this.find(owner,operation);
    if(!task||task.unschedule||(task.accepts&&!task.accepts()))return;
    task.notify();
    task.unschedule=task.scheduler.schedule(0,async()=>this.finish(task));
  }

  private finish(task:Request,error?:number,discard=false){
    if(this.pending.get(task.status)!==task)return;
    this.pending.delete(task.status);
    task.unschedule?.();
    task.notify();
    if(!discard&&this.cpu.u32(task.status)===pending)
      setRequestStatus(this.cpu,task.status,error??task.run(),task.scheduler.signals);
  }

  cancel(owner:object,operation?:Operation,discard=false){
    for(const task of this.pending.values())
      if(task.owner===owner&&(!operation||task.operation===operation))this.finish(task,-3,discard);
    return 0;
  }

  closeThread(scheduler:ActiveScheduler){
    for(const task of this.pending.values())
      if(task.scheduler===scheduler)this.finish(task,-3,true);
  }

  async wait(status:number,other?:number){
    const tasks=[this.pending.get(status),other===undefined?undefined:this.pending.get(other)]
      .filter((task):task is Request=>!!task&&task.scheduler===this.scheduler());
    if(!tasks.length)return false;
    // Commit a prerequisite without re-entering unrelated guest active objects.
    for(const task of tasks)if(task.operation==='read'){
      const send=this.find(task.owner,'send');
      if(send)this.finish(send);
    }else if(task.operation==='progress'&&!task.unschedule){
      const start=this.find(task.owner,'start');
      if(start)this.finish(start);
    }
    // A stage change requires another guest call. Blocking this thread on
    // an unmatched stage alone would prevent that call from ever running.
    if(tasks.every(task=>task.operation==='progress'&&!task.unschedule))return false;
    const task=await Promise.race(tasks.map(async entry=>{await entry.ready;return entry;}));
    this.finish(task);
    return true;
  }
}
