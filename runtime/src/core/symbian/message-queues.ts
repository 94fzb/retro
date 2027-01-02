import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {GuestThread} from './thread';
import {pending as requestPending,setRequestStatus} from './request-status';

// SymbianSource kernel/eka/euser/us_mqueue.cpp and kernel/smqueue.cpp.
// Named and anonymous queues both belong to a single guest process.
type Direction='data'|'space';
interface Waiter {thread:GuestThread;status?:number}
interface Queue {
  name?:string;
  base:number;
  slots:number;
  length:number;
  head:number;
  count:number;
  data?:Waiter;
  space?:Waiter;
}
interface Handle {queue:Queue;owner?:GuestThread}

export class MessageQueues {
  private readonly handles=new Map<number,Handle>();
  private readonly names=new Map<string,Queue>();

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly reserve:(bytes:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly nextHandle:()=>number,private readonly wake:(thread:GuestThread)=>Promise<number>|undefined){}

  owns(handle:number){return this.handles.has(handle);}

  private open(n:number,ptr:number,thread:GuestThread){
    const {cpu}=this;
    const named=n!==309;
    const owner=cpu.argument(n===308?2:named?4:3);
    if(owner>1)return -6;
    if(this.owns(cpu.u32(ptr)))return -14;
    let name:string|undefined;
    if(named){
      const input=cpu.reg(1);
      if((cpu.u32(input)&0xfffffff)>80)return -6;
      name=this.des.read16(input).toLowerCase();
      if(/[^\x20-\x7e]|[*?:]/.test(name))return -28;
    }
    let queue=name?this.names.get(name):undefined;
    if(this.handles.size>=256)return -4;
    if(n===308){
      if(!queue)return -1;
    }else{
      if(queue)return -11;
      const slots=cpu.reg(named?2:1),length=cpu.reg(named?3:2);
      if(length<4||length>256||length%4)throw Error('S60 Panic KERN-EXEC 48');
      if((slots|0)<=0)throw Error('S60 Panic KERN-EXEC 49');
      if(slots>0x3fffffff/length||slots*length>cpu.size)return -4;
      const base=this.reserve(slots*length);
      if(!base)return -4;
      queue={name,base,slots,length,head:0,count:0};
      if(name)this.names.set(name,queue);
    }
    const handle=this.nextHandle();
    this.handles.set(handle,{queue,owner:owner?thread:undefined});
    cpu.u32(ptr,handle);
    return 0;
  }

  private signal(q:Queue,key:Direction,thread:GuestThread,code:number){
    const pending=q[key];
    q[key]=undefined;
    if(!pending||pending.thread.exited)return;
    const {status}=pending;
    if(status!==undefined){
      setRequestStatus(this.cpu,status,code,pending.thread.scheduler.signals);
    }
    if(pending.thread!==thread&&pending.thread.id!==1)return this.wake(pending.thread);
  }

  async close(handle:number,thread:GuestThread){
    const item=this.handles.get(handle);
    if(!item||item.owner&&item.owner!==thread)return;
    const q=item.queue;
    this.handles.delete(handle);
    for(const entry of this.handles.values())if(entry.queue===q)return 0;
    if(q.name)this.names.delete(q.name);
    this.free(q.base);
    await this.signal(q,'data',thread,-3);
    await this.signal(q,'space',thread,-3);
    return 0;
  }

  async closeOwned(thread:GuestThread){
    // Drop dead stack pointers before the thread's memory is returned.
    for(const {queue} of this.handles.values()){
      if(queue.data?.thread===thread)queue.data=undefined;
      if(queue.space?.thread===thread)queue.space=undefined;
    }
    for(const [id,entry] of this.handles)if(entry.owner===thread)await this.close(id,thread);
  }

  async call(n:number,thread:GuestThread):Promise<number|undefined>{
    const {cpu}=this;
    const a=cpu.reg(0),b=cpu.reg(1),length=cpu.reg(2);
    if(n===308||n===309||n===311)return this.open(n,a,thread);
    const handle=cpu.u32(a),entry=this.handles.get(handle);
    if(!entry||entry.owner&&entry.owner!==thread)return -8;
    const q=entry.queue;
    if(n===310)return q.length;
    if(n>=314&&n<=317){
      const key=n<316?'data':'space';
      if(!(n&1)){await this.signal(q,key,thread,-3);return 0;}
      if(q[key])throw Error('S60 Panic KERN-EXEC 47');
      cpu.range(b,8);
      const ready=key==='data'?q.count>0:q.count<q.slots;
      setRequestStatus(cpu,b,ready?0:requestPending,thread.scheduler.signals);
      if(!ready)q[key]={thread,status:b};
      return 0;
    }
    const send=n===320||n===312;
    if(send?length<1||length>q.length:length!==q.length)throw Error('S60 Panic KERN-EXEC 48');
    const wait=send?'space':'data';
    while(send?q.count===q.slots:q.count===0){
      if(n===320||n===321)return send?-9:-10;
      // The main thread owns the CPU switch and cannot suspend itself.
      if(thread.id===1)return;
      if(q[wait])throw Error('S60 Panic KERN-EXEC 47');
      const waiter={thread};
      q[wait]=waiter;
      while(q[wait]===waiter)await thread.suspend();
      if(this.handles.get(handle)!==entry)return;
    }
    if(send){
      const dest=q.base+((q.head+q.count)%q.slots)*q.length;
      cpu.write(dest,cpu.read(b,length));
      if(length<q.length)cpu.fill(dest+length,0,q.length-length);
      q.count++;
    }else{
      cpu.write(b,cpu.read(q.base+q.head*q.length,q.length));
      q.head=(q.head+1)%q.slots;
      q.count--;
    }
    await this.signal(q,send?'data':'space',thread,0);
    return 0;
  }
}
