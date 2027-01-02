// SymbianSource/oss.FCL.sf.mw.messagingmw messagingfw/msgsrvnstore/server:
// eabi/v6_msgsU.def, inc/MSVAPI.H and src/{MCLSESS,MSVSTD}.CPP.
import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';
import type {FixedArrays} from './fixed-arrays';
import type {S60Link} from './linker';

const enum Err {NotFound=-1,NoMemory=-4,NotSupported=-5,BadHandle=-8,NotReady=-18}
const serverFailedToStart=9;
const sms=0x1000102c;
type Access='sync'|'async'|'observe';
interface Session {scheduler:ActiveScheduler;access:Access;cancel?:()=>void}
interface Client {session:Session;owner:number;kind:'registry'|'sms'}

/** A private, empty message store with SMS client metadata only. No
 * server process, host inbox, transport or outgoing message queue. */
export class Messaging {
  private readonly sessions=new Map<number,Session>();
  private readonly clients=new Map<number,Client>();
  constructor(private readonly cpu:ArmCpu,private readonly fixed:FixedArrays,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],
    private readonly invoke:(address:number,...args:number[])=>Promise<number>,
    private readonly leave:(reason:number)=>never){}

  private open(observer:number,scheduler:ActiveScheduler,access:Access){
    const {cpu}=this;
    cpu.range(observer,4);
    if(this.sessions.size>=64)return this.leave(Err.NoMemory);
    // Only the CActive base and its virtual methods are visible to the guest.
    const ptr=this.allocate(48);
    if(!ptr)return this.leave(Err.NoMemory);
    const session:Session={scheduler,access};
    try{
      cpu.u32(ptr,ptr+24);
      for(let i=0;i<6;i++)cpu.u32(ptr+24+4*i,this.virtual('CMsvSession',i));
      // MCLSESS.CPP OpenAsObserverL constructs synchronously. The guest
      // can subscribe to the empty, private inbox without an MTM or an
      // OpenAsyncL completion. There is no host message event source.
      if(access==='async')session.cancel=scheduler.schedule(0,async()=>{
        session.cancel=undefined;
        // MMsvSessionObserver::HandleSessionEventL(this, event, &error, 0, 0).
        // The fifth AAPCS argument belongs on the stack. Keep the error there
        // too, as the observer is allowed to delete the session in its callback.
        const sp=cpu.reg(13);
        cpu.range(sp-8,8);
        cpu.u32(sp-8,0);cpu.u32(sp-4,Err.NotSupported);
        cpu.reg(13,sp-8);
        try{await this.invoke(cpu.u32(cpu.u32(observer)),observer,serverFailedToStart,sp-4,0);}
        finally{cpu.reg(13,sp);}
      });
    }catch(error){
      this.free(ptr);
      throw error;
    }
    this.sessions.set(ptr,session);
    return ptr;
  }

  private destroy(ptr:number,session:Session,deleting:boolean){
    session.cancel?.();
    this.sessions.delete(ptr);
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  // MTCLREG.CPP and MTCLBASE.CPP. A newly constructed client has a
  // session and a type, but no current entry until SwitchCurrentEntryL.
  private client(owner:number,session:Session,kind:Client['kind']){
    if(this.clients.size>=128)return this.leave(Err.NoMemory);
    const slots=kind==='sms'?32:4;
    const ptr=this.allocate(16+slots*4);
    if(!ptr)return this.leave(Err.NoMemory);
    try{
      const destructor=kind==='sms'?346:251;
      const type=kind==='sms'?'CSmsClientMtm':'CClientMtmRegistry';
      this.cpu.fill(ptr,0,16);
      this.cpu.u32(ptr,ptr+16);
      for(let i=0;i<slots;i++)this.cpu.u32(ptr+16+i*4,
        i<2?this.virtual('msgs.dll',destructor+1-i):this.virtual(type,i));
      this.clients.set(ptr,{owner,session,kind});
    }catch(error){
      this.free(ptr);
      throw error;
    }
    return ptr;
  }

  closeThread(scheduler:ActiveScheduler){
    for(const [ptr,client] of this.clients)if(client.session.scheduler===scheduler){
      this.clients.delete(ptr);
      this.free(ptr);
    }
    for(const [ptr,session] of this.sessions)if(session.scheduler===scheduler)this.destroy(ptr,session,true);
  }

  call(library:string,n:number,scheduler:ActiveScheduler):number|undefined{
    const {cpu}=this,a=cpu.reg(0);
    if(library==='CMsvSession'){
      const session=this.sessions.get(a);
      if(!session||session.scheduler!==scheduler)return;
      if(n===0||n===1)return this.destroy(a,session,n===1);
      if(n===2)return Err.NotSupported;
      if(n===3){session.cancel?.();session.cancel=undefined;return 0;}
      if(n===5)return cpu.reg(1); // CActive::RunError
      return;
    }
    if(library!=='msgs.dll')return;
    const session=this.sessions.get(a),client=this.clients.get(a);
    if(client&&client.session.scheduler===scheduler){
      if(client.kind==='registry'?n>=251&&n<=253:n>=346&&n<=348){
        this.clients.delete(a);
        if(n===251||n===346){this.free(a);return 0;}
        return a;
      }
      // A session address can be reused by the guest allocator.
      if(this.sessions.get(client.owner)!==client.session)return this.leave(Err.BadHandle);
      if(client.kind==='registry'){
        if(n===250&&cpu.reg(1)===sms)return this.client(client.owner,client.session,'sms');
      }else{
        switch(n){
          case 338:return Err.NotSupported; // QueryCapability, leave the response intact.
          case 827:return 0; // GetInterface
          case 829:return client.owner;
          case 830:return 0; // HasContext
          case 832:return sms;
        }
      }
    }
    switch(n){
      case 18:return this.open(a,scheduler,'async');
      case 27:return this.open(a,scheduler,'observe');
      case 34:return this.open(a,scheduler,'sync');
      case 249:
        if(!session||session.scheduler!==scheduler)return this.leave(Err.BadHandle);
        if(session.access!=='sync')return this.leave(Err.NotReady);
        return this.client(a,session,'registry');
      case 250:case 343:return this.leave(Err.NotFound); // No MTM or current entry.
      case 254:{ // CMsvEntrySelection is a CArrayFixFlat<TMsvId> with granularity 32.
        const previous=cpu.reg(1);
        cpu.reg(1,32);
        try{return this.fixed.call(259);}
        finally{cpu.reg(1,previous);}
      }
      case 625:case 630:return session?.scheduler===scheduler?Err.NotFound:Err.BadHandle;
      case 631:return this.leave(session?.scheduler===scheduler?Err.NotFound:Err.BadHandle);
    }
  }
}
