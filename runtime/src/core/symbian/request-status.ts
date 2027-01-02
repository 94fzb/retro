import type {ArmCpu} from '../handset/arm';

export const pending=0x80000001;

// Each EKA2 thread has one request semaphore, independent of the memory
// holding TRequestStatus. A zero-initialised status is not a completion.
export class RequestSignals {
  private count=0;
  signal(){this.count++;}
  take(){
    if(!this.count)return false;
    this.count--;
    return true;
  }
}

// Synchronous providers use the current guest thread. Remember the issuer
// of a pending request, as cancellation or completion may run in a different
// thread. Key by the isolated WASM instance, never by guest addresses alone.
const contexts=new WeakMap<ArmCpu,{
  current:()=>RequestSignals;
  owners:Map<number,RequestSignals>;
}>();

export function bindRequests(cpu:ArmCpu,current:()=>RequestSignals){
  contexts.set(cpu,{current,owners:new Map()});
}

export function closeRequests(cpu:ArmCpu,thread:RequestSignals){
  const context=contexts.get(cpu);
  if(context)for(const [ptr,owner] of context.owners)if(thread===owner)context.owners.delete(ptr);
}

export function setRequestStatus(cpu:ArmCpu,status:number,result:number,thread?:RequestSignals){
  const flags=cpu.u32(status+4),waiting=(result>>>0)===pending;
  cpu.u32(status,result);
  cpu.u32(status+4,waiting?flags|2:flags&~2); // Preserve EActive.
  const context=contexts.get(cpu);
  if(waiting){
    // Image, socket and queue providers already retain their own scheduler
    // and can discard jobs on exit without retaining a stale pointer here.
    if(context&&!thread){
      if(context.owners.size>=4096&&!context.owners.has(status))throw Error('S60 异步请求超过限制');
      context.owners.set(status,context.current());
    }
  }else{
    const owner=thread??context?.owners.get(status)??context?.current();
    context?.owners.delete(status);
    owner?.signal();
  }
  return 0;
}
