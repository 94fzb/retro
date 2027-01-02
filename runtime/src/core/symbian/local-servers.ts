import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {GuestThread} from './thread';
import {setRequestStatus} from './request-status';

// SymbianSource kernel/eka: eabi/euseru.def, euser/cbase/ub_svr.cpp,
// euser/us_hand.cpp, include/e32{base,cmn,std,const}.h and kernel/object.cpp.
const kernelName=80,fullName=256,serverContainer=1<<16;
const enum Err {NotFound=-1,Argument=-6,BadHandle=-8,AlreadyExists=-11,BadName=-28,PermissionDenied=-46}
interface Server {thread:GuestThread;name?:string;handle:number;ptr:number;request?:Request}
interface Session {server:Server;client:GuestThread;object:number}
interface Request {session:Session;token:number;fn:number;result?:number}
interface Dispatch {
  invoke(address:number,...args:number[]):Promise<number>;
  resume(worker:GuestThread):Promise<number>;
  openThread(id:number,owner:number):number;
  free(ptr:number):void;
}

// TFindServer uses a case-folded descriptor match. Do not compile arbitrary
// guest patterns into regular expressions. Both input lengths are bounded.
function matches(pattern:string,name:string) {
  let p=0,i=0,star=-1,retry=0;
  while (i<name.length) {
    if (pattern[p]==='?' || pattern[p]===name[i]) {p++;i++;}
    else if (pattern[p]==='*') {star=p++;retry=i;}
    else if (star>=0) {p=star+1;i=++retry;}
    else return false;
  }
  while (pattern[p]==='*') p++;
  return p===pattern.length;
}

/** A registry for one guest process. Synchronous client messages can only
 * reach a guest CServer2 running on a suspended worker's active scheduler.
 * There is no connection to system daemons or to the host. */
export class LocalServers {
  private readonly servers=new Map<number,Server>();
  private readonly sessions=new Map<number,Session>();
  private readonly processHandles=new Map<number,GuestThread|null>();

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly nextHandle:()=>number,private readonly processName?:string,
              private readonly dispatch?:Dispatch) {}

  private name(address:number) {
    if ((this.cpu.u32(address)&0x0fffffff)>kernelName) return Err.Argument;
    const name=this.des.read16(address);
    // User::ValidateName allows printable ASCII except wildcards and colon.
    return /[^\x20-\x7e]|[*?:]/.test(name) ? Err.BadName : name;
  }

  private named(name:string) {
    const folded=name.toLowerCase();
    for (const server of this.servers.values()) {
      if (server.name && server.name.toLowerCase()===folded) return server;
    }
  }

  owns(handle:number){return this.sessions.has(handle);}

  // Private aliases, allocated from this process's guest handle namespace.
  // Never interpret a TFindHandle or an RProcess as a host process ID.
  ownsProcess(handle:number,thread:GuestThread){
    const owner=this.processHandles.get(handle);
    return owner===null||owner===thread&&!thread.exited;
  }

  closeProcess(handle:number,thread:GuestThread){
    return this.ownsProcess(handle,thread)&&this.processHandles.delete(handle);
  }

  closeOwnedProcesses(thread:GuestThread){
    for(const [handle,owner] of this.processHandles)if(owner===thread)this.processHandles.delete(handle);
  }

  private method(ptr:number,slot:number,...args:number[]) {
    return this.dispatch!.invoke(this.cpu.u32(this.cpu.u32(ptr)+slot*4),ptr,...args);
  }

  private async receive(server:Server){
    const a=server.ptr;
    this.cpu.u32(a+4,0x80000001);
    this.cpu.u32(a+8,this.cpu.u32(a+8)|2);
    await server.thread.scheduler.call(1090,a);
  }

  private async send(session:Session,fn:number,args:number[]){
    const {cpu,dispatch}=this,{server,client}=session;
    if(server.thread.exited||this.servers.get(server.ptr)!==server)return -15;
    if(!dispatch||client.id!==1||server.thread===client||server.request)return;
    const ptr=server.ptr,msg=ptr+36;
    if(cpu.u32(ptr+4)!==0x80000001||!(cpu.u32(ptr+8)&1))return;
    // RMessage2 is embedded in CServer2. Construct it only after copying
    // the caller's arguments. A message token is valid for one request.
    const request:Request={session,fn,token:this.nextHandle()};
    cpu.fill(msg,0,40);
    cpu.u32(msg,request.token);cpu.u32(msg+4,fn);
    args.forEach((v,i)=>cpu.u32(msg+8+i*4,v));
    cpu.u32(msg+28,session.object);
    setRequestStatus(cpu,ptr+4,0,server.thread.scheduler.signals);
    server.request=request;
    try{
      await dispatch.resume(server.thread);
      return request.result??(server.thread.exited?-15:undefined);
    }finally{server.request=undefined;}
  }

  async close(handle:number,thread:GuestThread){
    const session=this.sessions.get(handle);
    if(!session||session.client!==thread)return;
    if(await this.send(session,-2,[])===undefined)return;
    this.sessions.delete(handle);
    return 0;
  }

  private message(thread:GuestThread,msg:number){
    const token=this.cpu.u32(msg);
    for(const server of this.servers.values()){
      const request=server.request;
      if(server.thread===thread&&request?.token===token&&request.result===undefined)return request;
    }
  }

  private complete(thread:GuestThread,msg:number,result:number){
    const request=this.message(thread,msg);
    if(!request)return;
    this.cpu.u32(msg,0);
    request.result=result|0;
    return 0;
  }

  private async run(server:Server,error?:number){
    const {request,thread,ptr}=server;
    if(!request)return;
    const {session,fn}=request,msg=ptr+36;
    if(error!==undefined){
      if(fn===-1){
        if(session.object)await this.method(session.object,1);
        this.complete(thread,msg,error);
      }else await this.method(session.object,6,msg,error); // ServiceError
    }else if(fn===-1)await this.method(ptr,6,msg); // DoConnect
    else if(fn===-2)await this.method(session.object,7,msg); // Disconnect
    else await this.method(session.object,5,msg); // ServiceL
    if(!(this.cpu.u32(ptr+8)&1))await this.receive(server);
    return 0;
  }

  private next(a:number,b:number) {
    const {cpu,des}=this;
    // TFindHandle contains a packed container/index word, spare, and 64-bit
    // object ID. Resume by ID even if an earlier server's thread has exited.
    const cursor=cpu.u32(a);
    if (cursor && (cursor&0xffff8000)!==serverContainer) return Err.BadHandle;
    if ((cpu.u32(a+16)&0x0fffffff)>fullName) return Err.Argument;
    const pattern=des.read16(a+16).toLowerCase();
    const last=cursor ? cpu.u32(a+8) : 0;
    let index=0;
    if (!cursor || !cpu.u32(a+12)) {
      for (const {name,handle} of this.servers.values()) {
        if (!handle) continue;
        if (handle>last && name && matches(pattern,name.toLowerCase())) {
          des.write16(b,name);
          cpu.u32(a,serverContainer|index);
          cpu.u32(a+8,handle);
          cpu.u32(a+12,0);
          return 0;
        }
        index++;
      }
    }
    des.write16(b,'');
    cpu.u32(a,serverContainer|0x7fff);
    cpu.u32(a+8,0xffffffff);
    cpu.u32(a+12,0x7fffffff);
    return Err.NotFound;
  }

  async call(n:number,thread:GuestThread):Promise<number|undefined> {
    const {cpu,des}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    for (const [ptr,item] of this.servers) if (item.thread.exited) this.servers.delete(ptr);
    if (thread.exited) return;
    switch (n) {
      case 1291: { // CServer2::CServer2(TInt,TServerType)
        if (this.servers.has(a)) return;
        if (this.servers.size>=32) throw Error('S60 应用服务过多');
        cpu.range(a,104);
        await thread.scheduler.call(1091,a,b);
        // CActive (28), iSessionType, default role and options, RServer2.
        cpu.u32(a+28,c&255);
        cpu.u32(a+32,0);
        // RMessage2, spare, CSession2 queue and iterator (e32base.h).
        cpu.fill(a+36,0,44);
        cpu.u32(a+80,a+80);cpu.u32(a+84,a+80);cpu.u32(a+88,8);
        cpu.u32(a+92,8);cpu.u32(a+96,a+80);cpu.u32(a+100,a+80);
        this.servers.set(a,{thread,handle:0,ptr:a});
        return a;
      }
      case 1285: case 1286: { // CServer2::Start / StartL (caller handles Leave)
        const server=this.servers.get(a);
        if (!server || server.thread!==thread) return;
        const name=this.name(b);
        if (typeof name==='number') return name;
        if (name.startsWith('!')) return Err.PermissionDenied; // no ProtServ
        if (cpu.u32(a+28)>2) return Err.Argument;
        if (server.handle || this.named(name)) return Err.AlreadyExists;
        if (!cpu.u32(a+12)) await thread.scheduler.call(424,a);
        const handle=this.nextHandle();
        cpu.u32(a+32,handle);
        await this.receive(server);
        server.name=name;
        server.handle=handle;
        // Object creation order is Start order, independent of C++ allocation.
        this.servers.delete(a);
        this.servers.set(a,server);
        return 0;
      }
      case 211: { // RSessionBase::CreateSession(name,version,slots)
        const name=this.name(b);
        if (typeof name==='number') return name;
        const slots=cpu.reg(3)|0;
        if (!name || slots< -1 || slots>255) return Err.Argument;
        const server=this.named(name);
        if(server){
          if(!this.dispatch)return;
          if(this.sessions.size>=64)return -4;
          const session:Session={server,client:thread,object:0};
          const result=await this.send(session,-1,[cpu.u32(c)]);
          if(result===undefined||(!result&&!session.object))return;
          if(result){cpu.u32(a,0);return result;}
          const handle=this.nextHandle();
          this.sessions.set(handle,session);
          cpu.u32(a,handle);
          return 0;
        }
        cpu.u32(a,0);
        return Err.NotFound;
      }
      case 1547:{ // DoSendReceive(TInt,TIpcArgs const*)
        const session=this.sessions.get(cpu.u32(a));
        if(!session||session.client!==thread)return;
        if((b|0)<0)return Err.Argument;
        return this.send(session,b,c?[0,4,8,12].map(i=>cpu.u32(c+i)):[]);
      }
      case 1284:case 1287:case 1288:case 1289:case 1290:{
        const server=this.servers.get(a);
        if(!server||server.thread!==thread||!this.dispatch)return;
        if(n===1287){await this.receive(server);return 0;}
        if(n===1288)return setRequestStatus(cpu,a+4,-3,thread.scheduler.signals);
        if(n!==1290)return this.run(server,n===1289?b:undefined);
        const request=this.message(thread,b);
        if(!request||request!==server.request||request.fn!==-1||request.session.object)return;
        // DoConnectL calls NewSessionL with the packed TVersion from Int0.
        const session=request.session;
        const object=await this.method(a,7,b+8,b);
        cpu.range(object,24);
        session.object=object;
        cpu.u32(object+16,a);
        await this.method(object,3); // CreateL
        const last=cpu.u32(a+84),link=object+8;
        cpu.u32(link,a+80);cpu.u32(link+4,last);
        cpu.u32(last,link);cpu.u32(a+84,link);
        return this.complete(thread,b,0);
      }
      case 1292:case 1293:case 1294:{ // CServer2 destructor
        const server=this.servers.get(a);
        if(!server||server.thread!==thread||!this.dispatch||server.request)return;
        // Within the base destructor Cancel uses CServer2's own DoCancel.
        if(cpu.u32(a+8)&1){
          cpu.u32(a+4,-3);cpu.u32(a+8,cpu.u32(a+8)&~3);
        }
        for(const session of this.sessions.values()){
          if(session.server===server&&session.object){
            await this.method(session.object,1);
            session.object=0;
          }
        }
        cpu.u32(a+32,0);
        this.servers.delete(a);
        await thread.scheduler.call(1094,a);
        if(n===1292)this.dispatch.free(a);
        return a;
      }
      case 1393:cpu.fill(a+4,0,20);return a;
      case 1392:return 0; // CSession2::CreateL is empty by default.
      case 1394:case 1395:case 1396:{
        if(!this.dispatch)return;
        const next=cpu.u32(a+8),prev=cpu.u32(a+12);
        if(next){
          cpu.u32(prev,next);cpu.u32(next+4,prev);cpu.u32(a+8,0);
        }
        if(n===1394)this.dispatch.free(a);
        return a;
      }
      case 1387:{
        const request=this.message(thread,b);
        if(request?.fn!==-2||request.session.object!==a)return;
        await this.method(a,1);
        return this.complete(thread,b,0);
      }
      case 1388:return !cpu.u32(b)?0:this.complete(thread,b,c);
      case 1540:{ // RMessagePtr2::Client(RThread&,TOwnerType)
        const request=this.message(thread,a);
        if(!request||!this.dispatch)return;
        const handle=this.dispatch.openThread(request.session.client.id,c);
        if(handle<0)return handle;
        cpu.u32(b,handle);
        return 0;
      }
      case 1544:return this.complete(thread,a,b);
      case 402: case 403: case 404: case 405: case 406: {
        // TFindHandleBase::Find / constructors. Copy before resetting so
        // callers may use a descriptor pointing into the previous pattern.
        const defaults=n===404 || n===406;
        if (!defaults && (cpu.u32(b)&0x0fffffff)>fullName) throw Error('S60 服务匹配模式过长');
        const pattern=defaults ? '*' : des.read16(b);
        cpu.range(a,16+8+2*fullName);
        cpu.fill(a,0,16);
        des.initBuf16(a+16,fullName);
        des.write16(a+16,pattern);
        return n===402 ? 0 : a;
      }
      case 119:{ // RHandleBase::Open(TFindHandleBase,TOwnerType)
        if(c>1)return Err.Argument;
        if(!this.processName||cpu.u32(b)!==1||cpu.u32(b+4)!==0||
           cpu.u32(b+8)!==1||cpu.u32(b+12)!==0)return Err.NotFound;
        if(this.processHandles.size>=256)return -4;
        const handle=this.nextHandle();
        cpu.u32(a,handle);
        this.processHandles.set(handle,c?thread:null);
        return 0;
      }
      case 216:{ // TFindProcess::Next. The guest can see only itself.
        if((cpu.u32(a+16)&0x0fffffff)>fullName)return Err.Argument;
        const match=!cpu.u32(a)&&this.processName&&matches(des.read16(a+16).toLowerCase(),this.processName.toLowerCase());
        des.write16(b,match?this.processName!:'');
        cpu.u32(a,match?1:0x7fff);
        cpu.u32(a+8,match?1:0xffffffff);cpu.u32(a+12,match?0:0x7fffffff);
        return match?0:Err.NotFound;
      }
      case 159: return this.next(a,b);
    }
  }
}
