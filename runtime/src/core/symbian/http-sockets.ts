import type {ArmCpu} from '../handset/arm';
import {HandsetHttpRequest,httpWireResponse,MAX_HEADERS,MAX_REQUEST,
  type HttpReply,type WireRequest} from '../handset/http-wire';
import type {ActiveScheduler} from './active';
import type {Descriptors} from './descriptors';
import {SocketRequests} from './socket-requests';

// SymbianSource datacommsserver/esockserver/{eabi/esockU.DEF,inc/ES_SOCK.H,
// csock/CS_CLI.CPP} and esockapiextensions/internetsockets/inc/in_sock.h.
const enum Err {
  NotFound=-1,Cancel=-3,NoMemory=-4,NotSupported=-5,Argument=-6,BadHandle=-8,InUse=-14,
  NotReady=-18,Eof=-25,TimedOut=-33,CouldNotConnect=-34,Disconnected=-36,WouldBlock=-1000,
}
export interface SocketNetwork {
  http:(request:WireRequest&{signal:AbortSignal})=>Promise<HttpReply>;
  scheduler:()=>ActiveScheduler;
}
interface Endpoint {
  kind:'socket'|'resolver';
  server:number;
  connection:number;
  traffic?:{sent:number;received:number};
  handle:number;
  scheduler:ActiveScheduler;
  options:Map<number,number>;
  stream?:Stream;
}
interface Stream {
  ip:number;
  port:number;
  request?:HandsetHttpRequest;
  controller?:AbortController;
  timer?:ReturnType<typeof setTimeout>;
  response?:Uint8Array;
  received:number;
  error?:Err;
}

export const dotted=(ip:number)=>[24,16,8,0].map(shift=>ip>>>shift&255).join('.');
export function parseIp(name:string){
  const parts=name.split('.');
  if(parts.length>4||parts.some(p=>!/^([0-9]{1,10}|0x[a-f0-9]{1,8})$/i.test(p)))return;
  // Symbian TInetAddr::Ipv4Input permits a single wide final component.
  let ip=0;
  for(let i=0;i<parts.length;i++){
    const n=Number(parts[i]),bits=i===parts.length-1?32-i*8:8;
    if(n>=2**bits)return;
    ip=ip*2**bits+n;
  }
  return ip>>>0;
}

/** One HTTP/1.x exchange per logical TCP socket. DNS results are local
 * tokens only. The caller's HTTP bridge owns real resolution and policy. */
export class HttpSockets {
  readonly requests:SocketRequests;
  private readonly endpoints=new Map<number,Endpoint>();
  private readonly names=new Map<number,string>();
  private nextAddress=0x64400001;
  private copyBudget=64*1024*1024;

  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly network:SocketNetwork,private readonly nextHandle:()=>number,
    private readonly readIp:(ptr:number)=>number,private readonly writeIp:(ptr:number,ip:number,port:number)=>void){
    this.requests=new SocketRequests(cpu,network.scheduler);
  }

  // TDes8::SetLength also updates the associated HBufC8 for a TBufCPtr.
  output(address:number,size:number){
    const {cpu}=this,kind=cpu.u32(address)>>>28;
    if(kind<2||cpu.u32(address+4)<size)throw Error('S60 网络输出描述符无效');
    const {ptr}=this.des.source(address,1);
    cpu.u32(address,kind<<28|size);
    if(kind===4)cpu.u32(ptr-4,size);
    return ptr;
  }

  open(kind:Endpoint['kind'],address:number,server:number,connection:number,traffic?:Endpoint['traffic']){
    if(this.endpoints.has(address)||this.cpu.u32(address+4))return Err.InUse;
    const limit=kind==='socket'?4:16;
    if([...this.endpoints.values()].filter(e=>e.kind===kind).length>=limit)return Err.NoMemory;
    const handle=this.nextHandle();
    this.cpu.u32(address,server);
    this.cpu.u32(address+4,handle);
    this.endpoints.set(address,{kind,server,handle,connection,traffic,scheduler:this.network.scheduler(),
      options:new Map([[2,4096],[3,4096],[4,0]])});
    return 0;
  }

  private disconnect(ep:Endpoint){
    const stream=ep.stream;
    ep.stream=undefined;
    clearTimeout(stream?.timer);
    stream?.controller?.abort();
  }

  close(address:number,discard=false){
    const ep=this.endpoints.get(address);
    if(!ep)return;
    this.endpoints.delete(address);
    this.requests.cancel(ep,undefined,discard);
    this.disconnect(ep);
    if(!discard&&this.cpu.u32(address+4)===ep.handle)this.cpu.fill(address,0,8);
  }

  closeFor(server:number,connection?:number){
    for(const [ptr,ep] of this.endpoints)
      if(ep.server===server&&(connection===undefined||connection===ep.connection))this.close(ptr);
  }

  closeThread(scheduler:ActiveScheduler){
    this.requests.closeThread(scheduler);
    for(const [ptr,ep] of this.endpoints)if(ep.scheduler===scheduler)this.close(ptr,true);
  }

  dispose(){
    for(const ptr of this.endpoints.keys())this.close(ptr,true);
    this.names.clear();
  }

  private resolve(name:string){
    if(!name||name.length>253||!name.split('.').every(part=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)))return;
    for(const [ip,known] of this.names)if(known===name)return ip;
    if(this.names.size>=256)return;
    let ip=parseIp(name);
    if(ip!==undefined){
      if(!ip||this.names.has(ip))return;
    }else{
      if(/^[0-9.]+$/.test(name))return;
      while(this.names.has(this.nextAddress))this.nextAddress++;
      ip=this.nextAddress++;
    }
    this.names.set(ip,name);
    return ip;
  }

  private lookup(n:number,b:number,c:number){
    const reverse=n===114||n===115;
    if(!reverse&&this.des.source(b,2).length>253)return Err.Argument;
    const ip=reverse?this.readIp(b):this.resolve(this.des.read16(b).toLowerCase());
    const name=ip&&this.names.get(ip);
    if(!name||!ip)return Err.NotFound;
    // TNameEntry = TPckgBuf<TNameRecord>. Its payload is THostName
    // (TBuf<256>), TSockAddr (TBuf8<32>), then TInt iFlags.
    const ptr=this.output(c,564);
    this.des.initBuf16(ptr,256);
    this.des.write16(ptr,name);
    this.writeIp(ptr+520,ip,0);
    this.cpu.u32(ptr+560,0);
    return 0;
  }

  private connect(ep:Endpoint,addr:number){
    if(ep.stream)return Err.InUse;
    const ip=this.readIp(addr),port=this.cpu.u32(addr+12);
    if(!ip||!port||port>65535)return Err.Argument;
    ep.stream={ip,port,received:0,request:new HandsetHttpRequest(this.names.get(ip)??dotted(ip),port)};
    return 0;
  }

  private complete(ep:Endpoint,stream:Stream,error?:Err){
    if(ep.stream!==stream||stream.error!==undefined)return;
    clearTimeout(stream.timer);
    stream.request=undefined;
    stream.error=error;
    if(error)stream.controller?.abort();
    stream.controller=undefined;
    this.requests.wake(ep,'read');
  }

  private deadline(ep:Endpoint,stream:Stream){
    stream.timer??=setTimeout(()=>this.complete(ep,stream,Err.TimedOut),30000);
  }

  private cancelRead(ep:Endpoint,all:boolean){
    this.requests.cancel(ep,all?undefined:'read');
    const stream=ep.stream;
    if(stream?.request){
      clearTimeout(stream.timer);
      stream.timer=undefined;
    }else if(all&&stream?.controller)this.complete(ep,stream,Err.Cancel);
    return 0;
  }

  private async exchange(ep:Endpoint,stream:Stream,request:WireRequest){
    const controller=new AbortController();
    stream.controller=controller;
    this.deadline(ep,stream);
    try{
      const reply=await this.network.http({...request,signal:controller.signal});
      if(controller.signal.aborted||ep.stream!==stream)return;
      stream.response=httpWireResponse(reply,request.method);
      if(ep.traffic)ep.traffic.received+=stream.response.length;
    }catch{
      if(!controller.signal.aborted)this.complete(ep,stream,Err.CouldNotConnect);
      return;
    }
    this.complete(ep,stream);
  }

  private send(ep:Endpoint,data:number,flags:number,transferred:number){
    const stream=ep.stream;
    if(!stream?.request)return stream?.error??Err.Disconnected;
    if(flags)return Err.NotSupported;
    const {ptr,length}=this.des.source(data,1);
    if(length>MAX_REQUEST+MAX_HEADERS)return Err.Argument;
    if(transferred)this.cpu.u32(this.output(transferred,4),0);
    let request:WireRequest|null;
    try{
      request=stream.request.append(this.cpu.read(ptr,length));
    }catch{
      this.complete(ep,stream,Err.NotSupported);
      return Err.NotSupported;
    }
    if(transferred)this.cpu.u32(this.output(transferred,4),length);
    if(ep.traffic)ep.traffic.sent+=length;
    if(request){
      stream.request=undefined;
      void this.exchange(ep,stream,request);
    }
    return 0;
  }

  private read(ep:Endpoint,data:number,flags:number,transferred:number){
    const stream=ep.stream;
    if(!stream)return Err.Disconnected;
    if(flags&~1)return Err.NotSupported;
    if(transferred)this.cpu.u32(this.output(transferred,4),0);
    if(stream.error)return stream.error;
    if(!stream.response)return Err.WouldBlock;
    const size=Math.min(this.cpu.u32(data+4),stream.response.length-stream.received);
    // In particular a KSockReadPeek loop must not copy the same large reply
    // indefinitely without consuming guest instruction budget.
    if(size>this.copyBudget)return Err.NoMemory;
    this.copyBudget-=size;
    const ptr=this.output(data,size);
    if(stream.received===stream.response.length)return Err.Eof;
    if(!size)return Err.Argument;
    this.cpu.write(ptr,stream.response.subarray(stream.received,stream.received+size));
    if(transferred)this.cpu.u32(this.output(transferred,4),size);
    if(!(flags&1))stream.received+=size; // KSockReadPeek
    return 0;
  }

  private option(ep:Endpoint,n:number,name:number,level:number,value:number){
    const set=n===230||n===231;
    if(level!==1)return Err.NotSupported; // KSOLSocket
    if(set){
      if(name===4||name===5){ep.options.set(4,Number(name===4));return 0;}
      if(name!==2&&name!==3)return Err.NotSupported;
      if(n===230){
        const src=this.des.source(value,1);
        if(src.length!==4)return Err.Argument;
        value=this.cpu.u32(src.ptr);
      }
      ep.options.set(name,value);
      return 0;
    }
    const stream=ep.stream;
    let result=ep.options.get(name);
    if(name===5)result=Number(!ep.options.get(4));
    if(name===6)result=stream?.error?4:stream?.response?1:stream?.request?2:0;
    if(name===7)result=stream?.response?stream.response.length-stream.received:0;
    if(result===undefined)return Err.NotSupported;
    this.cpu.u32(n===224?this.output(value,4):value,result);
    return 0;
  }

  call(n:number,a:number,b:number,c:number,d:number):number|undefined{
    const ep=this.endpoints.get(a),{requests,cpu}=this;
    if(!ep||ep.server!==cpu.u32(a)||ep.handle!==cpu.u32(a+4))return;
    if(ep.kind==='resolver'){
      switch(n){
        case 114:case 126:return this.lookup(n,b,c);
        case 115:case 127:return requests.start(ep,'resolve',d,()=>this.lookup(n,b,c));
        case 118:return Err.Eof;
        case 119:return requests.start(ep,'resolve',c,()=>Err.Eof);
        case 122:this.close(a);return 0;
        case 125:return requests.cancel(ep);
      }
      return;
    }
    switch(n){
      case 195:case 196:return this.cancelRead(ep,false);
      case 197:case 200:return requests.cancel(ep,'send');
      case 198:
        if(!ep.stream)return Err.NotReady;
        this.writeIp(b,ep.stream.ip,ep.stream.port);return 0;
      case 203:return requests.cancel(ep,'connect');
      case 204:case 214:case 215:case 216:case 558:{
        const length=n===204||n===216?cpu.argument(4):0;
        const flags=n===214?0:c,stream=ep.stream;
        const wait=!!stream&&!stream.response&&!stream.error&&!(flags&~1)&&!ep.options.get(4);
        if(wait)this.deadline(ep,stream!);
        return requests.start(ep,'read',n===214?c:d,()=>this.read(ep,b,flags,length),wait);
      }
      case 217:case 218:case 221:{
        const length=n===218?cpu.argument(4):0;
        return requests.start(ep,'send',n===221?c:d,()=>this.send(ep,b,n===221?0:c,length));
      }
      case 219:this.close(a);return 0;
      case 224:case 225:case 230:case 231:return this.option(ep,n,b,c,d);
      case 232:return requests.start(ep,'connect',c,()=>this.connect(ep,b));
      case 236:return requests.start(ep,'shutdown',c,()=>{
        if(b!==0&&b!==3)return Err.NotSupported;
        requests.cancel(ep);this.disconnect(ep);return 0;
      });
      case 239:return this.cancelRead(ep,true);
    }
  }
}
