import type {ArmCpu} from '../handset/arm';
import {handsetHttpMessage,httpResponseHead,MAX_REQUEST,type HttpReply,type WireRequest} from '../handset/http-wire';
import type {SocketNetwork} from './http-sockets';
import type {S60Link} from './linker';
import type {ActiveScheduler} from './active';
import type {Descriptors} from './descriptors';
import {HttpFields} from './http-fields';
import type {InetProtUtil} from './inetprotutil';
import type {StringPools} from './string-pools';

interface Session {ptr:number;pool:number;scheduler:ActiveScheduler;auth?:number}
interface Transaction {
  ptr:number;
  id:number;
  session:Session;
  uri:ReturnType<InetProtUtil['copy8']>;
  callback:number;
  method:number;
  body:number;
  status?:number;
  supplier?:number;
  length?:number;
  release?:()=>void;
  cancel?:()=>void;
}
const enum Event {CouldNotConnect=-34,Headers=4,Body=5,Complete=6,Succeeded=8,Failed=9}
const request=4,response=8,event=12;

// HTTPTransportFW/EABI/httpU.def, RHTTPSession, RHTTPTransaction and
// MHTTPTransactionCallback. The same optional, origin-bound transport serves
// ESock. A host reply can only enqueue work on the owning guest scheduler.
export class OfflineHttp {
  private readonly sessions=new Map<number,Session>();
  private readonly transactions=new Map<number,Transaction>();
  private readonly fields:HttpFields;
  private nextId=1;
  private readonly pending=new Set<AbortController>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly strings:StringPools,private readonly inet:InetProtUtil,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly invoke:(address:number,...args:number[])=>Promise<number>,
    private readonly leave:(reason:number,name:string)=>never,
    private readonly http?:SocketNetwork['http'],private readonly virtual?:S60Link['virtual']){
    this.fields=new HttpFields(cpu,des,strings,leave,allocate,free);
  }

  private open(a:number,scheduler:ActiveScheduler){
    const {cpu,strings}=this;
    if(cpu.u32(a))this.leave(-14,'OpenL');
    if(this.sessions.size>=32)this.leave(-4,'OpenL');
    const ptr=this.allocate(4);
    // CHTTPManager owns one folded string pool per guest thread.
    const existing=[...this.sessions.values()].find(s=>s.scheduler===scheduler);
    cpu.u32(ptr,existing?.pool??0);
    try{
      if(!existing)strings.open(ptr,strings.httpTable());
    }catch(error){this.free(ptr);throw error;}
    this.fields.create(ptr);
    this.sessions.set(ptr,{ptr,pool:cpu.u32(ptr),scheduler});
    cpu.u32(a,ptr);
    return 0;
  }
  private close(session:Session){
    const {ptr,scheduler}=session;
    for(const tx of this.transactions.values())if(tx.session===session)this.destroy(tx);
    if(session.auth)this.free(session.auth);
    this.fields.destroy(ptr);
    this.sessions.delete(ptr);
    if(![...this.sessions.values()].some(s=>s.scheduler===scheduler)){
      this.cpu.u32(ptr,session.pool);
      this.strings.close(ptr);
    }
    this.free(ptr);
  }

  // CAuthenticationFilterInterface.h: InstallFilterL passes a borrowed
  // TAuthenticationParams, not a session handle by value. The installed
  // filter belongs to the session and is destroyed on its guest thread.
  // This device has no HTTP credentials. Never prompt, supply a password
  // or retry a challenge. The caller receives the original 401 and body.
  installAuthentication(offset:number,params:number,scheduler:ActiveScheduler){
    const {cpu}=this;
    if(offset!==4||!params)this.leave(-6,'InstallFilterL');
    const address=cpu.u32(params),callback=cpu.u32(params+4);
    const session=address&&this.sessions.get(cpu.u32(address));
    if(!session||session.scheduler!==scheduler)this.leave(-8,'InstallFilterL');
    if(callback)cpu.range(callback,4);
    if(session.auth)this.leave(-11,'InstallFilterL');
    const filter=this.allocate(12);
    if(!filter)this.leave(-4,'InstallFilterL');
    // The inline installer discards the returned object. Its destructor
    // key and callback are session-local, never owned by the caller.
    cpu.u32(filter,0);
    cpu.u32(filter+4,filter);
    cpu.u32(filter+8,callback);
    session.auth=filter;
    return filter;
  }
  closeThread(scheduler:ActiveScheduler){
    for(const session of this.sessions.values())if(session.scheduler===scheduler)this.close(session);
  }
  dispose(){
    // The process may have stopped inside another thread. Do not free memory
    // from the wrong guest heap during process teardown.
    for(const tx of this.transactions.values())tx.cancel?.();
  }

  private transaction(session:Session,uri:number,callback:number){
    const {cpu,strings}=this,{pool}=session;
    if(this.transactions.size>=64)this.leave(-4,'OpenTransactionL');
    cpu.range(callback,4);
    const name=cpu.argument(4);
    const method=name||strings.tableToken(pool,strings.httpTable(),2); // GET
    if(!method||name&&cpu.reg(3)!==pool)this.leave(-6,'OpenTransactionL');
    const copy=this.inet.copy8(uri);
    let ptr:number;
    try{
      ptr=this.allocate(event+12);
    }catch(error){copy.close();throw error;}
    if(!strings.retain(pool,method)){
      this.free(ptr);copy.close();this.leave(-6,'OpenTransactionL');
    }
    // Separate transaction properties, request headers and response headers.
    for(const handle of [ptr,ptr+request,ptr+response]){
      cpu.u32(handle,pool);
      this.fields.create(handle);
    }
    this.transactions.set(ptr,{ptr,id:this.nextId++,session,uri:copy,callback,method,body:0});
    return ptr;
  }
  private destroy(tx:Transaction){
    tx.cancel?.();
    tx.cancel=undefined;
    this.clearResponse(tx);
    this.transactions.delete(tx.ptr);
    for(const handle of [tx.ptr,tx.ptr+request,tx.ptr+response])this.fields.destroy(handle);
    this.strings.release(tx.session.pool,tx.method);
    tx.uri.close();
    this.free(tx.ptr);
  }

  private clearResponse(tx:Transaction){
    if(tx.supplier)this.free(tx.supplier);
    tx.supplier=undefined;
    tx.release=undefined;
    tx.length=undefined;
    tx.status=undefined;
    this.fields.responseHeaders(tx.ptr+response,[]);
  }

  // MHTTPDataSupplier exposes a borrowed TPtrC8. The bounded HTTP bridge
  // returns a single complete part. Hold EResponseComplete until ReleaseData.
  supplier(slot:number,scheduler:ActiveScheduler){
    const {cpu}=this,a=cpu.reg(0),out=cpu.reg(1);
    if(!a)return;
    const tx=[...this.transactions.values()].find(t=>t.supplier===a&&t.session.scheduler===scheduler);
    if(!tx)return;
    switch(slot){
      case 0:
        cpu.range(out,8);
        cpu.u32(out,0x10000000|tx.length!);
        cpu.u32(out+4,a+20);
        return 1;
      case 1:tx.release?.();return 0;
      case 2:return tx.length;
      case 3:return -5;
    }
  }

  private receive(tx:Transaction,reply:HttpReply,method:string){
    const {noBody,fields:headers}=httpResponseHead(reply,method);
    this.fields.responseHeaders(tx.ptr+response,headers);
    tx.status=reply.status;
    if(noBody||!reply.bytes.length)return;
    if(!this.virtual)throw Error('缺少 HTTP 数据接口');
    const address=this.allocate(20+reply.bytes.length);
    if(!address)throw Error('HTTP 响应内存不足');
    tx.supplier=address;
    tx.length=reply.bytes.length;
    this.cpu.u32(address,address+4);
    for(let i=0;i<4;i++)this.cpu.u32(address+4+i*4,this.virtual('MHTTPDataSupplier',i));
    this.cpu.write(address+20,reply.bytes);
  }

  private async message(tx:Transaction,signal:AbortSignal):Promise<WireRequest|undefined>{
    const {cpu}=this;
    let method:string,url:string,headers:Record<string,string>;
    try{
      method=this.strings.text(tx.session.pool,tx.method);
      url=this.inet.uriText8(tx.uri.uri);
      headers=this.fields.requestHeaders(tx.ptr+request);
    }catch{return;}
    let body=new Uint8Array();
    if(tx.body){
      if(method!=='POST')return;
      const sender=tx.body,table=cpu.u32(sender),out=this.allocate(8);
      try{
        // A guest callback can leave, exit, or close the transaction. Never
        // convert those control transfers into a recoverable network error.
        cpu.u32(out,0x10000000);cpu.u32(out+4,0);
        const last=await this.invoke(cpu.u32(table),sender,out);
        if(signal.aborted)return;
        try{
          const {ptr,length}=this.des.source(out,1);
          if(!last||length>MAX_REQUEST)return;
          if(length)body=new Uint8Array(cpu.read(ptr,length));
        }finally{await this.invoke(cpu.u32(table+4),sender);}
      }finally{this.free(out);}
    }
    try{return handsetHttpMessage({url,method,headers,body});}
    catch{return;}
  }

  private submit(tx:Transaction,failedOnly=false){
    const {cpu,http}=this,{ptr,callback,session}=tx;
    tx.cancel?.();
    this.clearResponse(tx);
    const controller=new AbortController(),{signal}=controller;
    let unschedule:(()=>void)|undefined;
    const cancel=()=>{
      tx.release=undefined;
      unschedule?.();
      controller.abort();
      this.pending.delete(controller);
    };
    tx.cancel=cancel;
    const schedule=(task:()=>Promise<void>)=>{
      if(tx.cancel!==cancel||signal.aborted)return;
      unschedule=session.scheduler.schedule(0,task);
    };
    // Re-check submission identity after every guest callback. It may
    // close, retry or cancel the transaction synchronously.
    const queue=(status:Event)=>schedule(async()=>{
      const terminal=status===Event.Succeeded||status===Event.Failed;
      if(terminal)tx.cancel=undefined;
      if(status===Event.Body)tx.release=()=>{
        tx.release=undefined;
        queue(Event.Complete);
      };
      cpu.u32(ptr+event,status);
      cpu.u32(ptr+event+4,0x1000a441);
      cpu.u32(ptr+event+8,0);
      await this.invoke(cpu.u32(cpu.u32(callback)),callback,ptr,ptr+event);
      if(tx.cancel!==cancel)return;
      if(status===Event.CouldNotConnect)queue(Event.Failed);
      if(status===Event.Headers)queue(tx.supplier?Event.Body:Event.Complete);
      if(status===Event.Complete)queue(tx.status!<300?Event.Succeeded:Event.Failed);
    });
    if(failedOnly||!http)queue(failedOnly?Event.Failed:Event.CouldNotConnect);
    else schedule(async()=>{
      if(this.pending.size>=4){queue(Event.CouldNotConnect);return;}
      const message=await this.message(tx,signal);
      if(signal.aborted)return;
      if(!message){queue(Event.CouldNotConnect);return;}
      this.pending.add(controller);
      // Never block input or take ownership of guest memory in the browser
      // promise continuation. All mutations run on the guest thread.
      unschedule=session.scheduler.scheduleResult(()=>http({...message,signal}),async reply=>{
        this.pending.delete(controller);
        if(!reply){queue(Event.CouldNotConnect);return;}
        try{this.receive(tx,reply,message.method);}
        catch{this.clearResponse(tx);queue(Event.CouldNotConnect);return;}
        queue(Event.Headers);
      });
    });
    return 0;
  }

  call(n:number,scheduler:ActiveScheduler):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n===59||n===297)return this.strings.httpTable();
    if(n===228)return 0; // No protocol filter chain to reconfigure offline.
    if(n===55||n===56||n===57){
      if(n===56&&c)this.leave(-5,'OpenL');
      if(n!==57&&this.des.read8(b).toUpperCase()!=='HTTP/TCP')this.leave(-5,'OpenL');
      return this.open(a,scheduler);
    }
    if(n===54||n===202||n===203||n===46||n===48||n===58){
      const ptr=cpu.u32(a),session=this.sessions.get(ptr);
      if(n===54&&!ptr)return 0;
      if(!session||session.scheduler!==scheduler)return;
      if(n===202)return session.pool;
      if(n===203)return ptr;
      if(n===48)return this.transaction(session,b,c);
      if(n===58&&!this.http)this.leave(-18,'ConnectL');
      if(n===54){this.close(session);cpu.u32(a,0);}
      return 0;
    }
    if(n>=128&&n<=131||n>=218&&n<=222||n===306){
      const ptr=cpu.u32(a),tx=this.transactions.get(ptr);
      if((n===129||n===130)&&!ptr)return 0;
      if(!tx||tx.session.scheduler!==scheduler)return;
      switch(n){
        case 128:return this.submit(tx,true);
        case 129:this.destroy(tx);cpu.u32(a,0);return 0;
        case 130:tx.cancel?.();tx.cancel=undefined;return 0;
        case 131:case 306:return this.submit(tx);
        case 218:return ptr;
        case 219:return tx.id;
        case 220:return ptr+request;
        case 221:return tx.session.ptr;
        case 222:return ptr+response;
      }
    }
    if(n>=40&&n<=42||n>=198&&n<=201||n===205){
      const handle=cpu.u32(n===201?b:a);
      const tx=this.transactions.get(handle-request)??this.transactions.get(handle-response);
      if(!tx||tx.session.scheduler!==scheduler)return;
      const outgoing=handle===tx.ptr+request;
      if(n===41)return handle;
      if(n===198)return outgoing?tx.body:tx.supplier??0;
      if(n===199)return Number(!!(outgoing?tx.body:tx.supplier));
      if(!outgoing)return n===205?tx.status??0:undefined;
      if(n===40||n===42){tx.body=n===42?b:0;return 0;}
      if(n===200)return tx.uri.uri;
      if(n===201){
        cpu.range(a,8);
        cpu.u32(a,tx.session.pool);cpu.u32(a+4,tx.method);
        return a;
      }
    }
    return this.fields.call(n);
  }
}
