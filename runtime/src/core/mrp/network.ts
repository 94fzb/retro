// SPDX-License-Identifier: MIT
// HTTP-over-Mythroad-sockets adapter, independently implemented from public ABI
// declarations. This is not a raw TCP/UDP tunnel. DNS tokens identify hostnames
// locally; the shared HTTP bridge resolves and validates the actual destination.
import {MAX_DATAGRAM,type DatagramTransport} from '../handset/datagram.js';
import {HandsetHttpRequest,httpWireResponse,MAX_RESPONSE} from '../handset/http-wire.js';
const ipString=(ip: number)=>[24,16,8,0].map(shift=>ip>>>shift&255).join('.');
function ipv4(host: string){
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(host))return null;
  const parts=host.split('.').map(Number);if(parts.some((n)=>n>255))return null;
  return parts.reduce((n: number,b: number)=>(n*256+b)>>>0,0);
}
export class MrpNetwork {
  declare http: any;
  declare log: (message: string) => void;
  declare sockets: Map<any, any>;
  declare hosts: Map<any, any>;
  declare nextSocket: number;
  declare nextHost: number;
  declare callbacks: any[];
  declare generation: number;
  declare initialized: boolean;

  constructor(http: any,log: (message: string)=>void=()=>{},private readonly datagram?:DatagramTransport){this.http=http;this.log=log;this.sockets=new Map();this.hosts=new Map();this.nextSocket=1;this.nextHost=0x64400001;this.callbacks=[];this.generation=0;this.initialized=false;}
  get enabled(){return typeof this.http==='function'||typeof this.datagram==='function';}
  defer(callback: any,value: number){if(!callback?.address)return value;if(this.callbacks.length>=64)return -1;this.callbacks.push({...callback,value,generation:this.generation});return 2;}
  init(callback: any){if(!this.enabled){this.log('本站未启用 MRP 联网');return -1;}this.initialized=true;return this.defer(callback,0);}
  close(){for(const id of this.sockets.keys())this.closeSocket(id);this.initialized=false;this.callbacks=[];this.hosts.clear();this.generation++;return 0;}
  resolve(name: string,callback: any){
    if(!this.initialized)return -1;
    name=name.toLowerCase();if(name.length>253||!name.split('.').every((p)=>/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(p)))return -1;
    let ip=ipv4(name);
    if(ip===null){for(const [key,host] of this.hosts)if(host===name){ip=key;break;}
      if(ip===null){if(this.hosts.size>=256||this.nextHost>=0x64800000)return -1;ip=this.nextHost++;this.hosts.set(ip,name);}}
    return this.defer(callback,ip);
  }
  socket(type: number,protocol: number){
    if(!this.initialized||this.sockets.size>=4||this.nextSocket>0x7fffffff)return -1;
    const udp=type===1&&protocol===1;
    if(udp?!this.datagram:type!==0||protocol!==0||!this.http)return -1;
    const id=this.nextSocket++;
    this.sockets.set(id,{udp,pending:false,received:null,read:0,connected:false,failed:false});
    return id;
  }
  connect(id: number,ip: number,port: number,type: number){
    const s=this.sockets.get(id);if(!s||s.udp||s.connected||port<1||port>65535||![0,1].includes(type))return -1;
    s.host=this.hosts.get(ip>>>0)||ipString(ip);s.port=port;s.connected=true;
    s.request=new HandsetHttpRequest(s.host,port);
    // Opens a logical HTTP session. DNS, TCP and HTTP errors surface on recv
    // after the first complete request has reached the real bridge.
    return 0;
  }
  state(id: number){const s=this.sockets.get(id);return s?.connected&&!s.failed?0:-1;}
  closeSocket(id: number){const s=this.sockets.get(id);if(!s)return -1;this.sockets.delete(id);s.controller?.abort();return 0;}
  sendTo(id:number,bytes:Uint8Array<ArrayBuffer>,ip:number,port:number){
    const s=this.sockets.get(id),exchange=this.datagram;
    if(!s?.udp||!exchange||!ip||!Number.isInteger(port)||port<1||port>65535||bytes.length>MAX_DATAGRAM)return -1;
    if(!bytes.length||s.pending||s.received)return 0;
    const host=this.hosts.get(ip>>>0)??ipString(ip),controller=new AbortController();
    s.controller=controller;s.pending=true;s.failed=false;
    // Keep one reply per socket. Only recvfrom touches the guest buffer.
    const live=()=>this.sockets.get(id)===s&&!controller.signal.aborted;
    const payload=bytes.slice();
    Promise.resolve().then(async()=>{
      if(!live())return;
      const reply=await exchange({host,port,bytes:payload,signal:controller.signal});
      if(!live())return;
      if(!(reply instanceof Uint8Array)||!reply.length||reply.length>MAX_DATAGRAM)throw Error('UDP 应答长度无效');
      s.received={bytes:reply.slice(),ip:ip>>>0,port};s.pending=false;
    }).catch(error=>{
      if(!live())return;
      s.pending=false;s.failed=true;
      this.log('MRP UDP 请求失败，'+(error instanceof Error?error.message:'未收到应答'));
    });
    return bytes.length;
  }
  receiveFrom(id:number,length:number):{bytes:Uint8Array<ArrayBuffer>;ip:number;port:number}|null|undefined {
    const s=this.sockets.get(id);
    if(!s?.udp||s.failed||!Number.isInteger(length)||length<0||length>MAX_RESPONSE)return null;
    if(!length||!s.received)return;
    // Like a datagram socket, a short read discards the remainder of this message.
    const {ip,port,bytes}=s.received;
    s.received=null;
    return {ip,port,bytes:bytes.subarray(0,length)};
  }
  fail(s: any,error: any){s.pending=false;s.failed=true;s.request=undefined;s.received=null;this.log('MRP HTTP：'+(error.message||String(error)));return -1;}
  send(id: number,bytes: Uint8Array<ArrayBuffer>){
    const s=this.sockets.get(id);if(!s?.connected||s.failed)return -1;if(s.pending)return 0;
    // Each reconstructed response advertises Connection: close.
    if(s.received)return -1;
    let req;try{req=s.request.append(bytes);}catch(e){return this.fail(s,e);}
    if(!req)return bytes.length;
    s.request=undefined;s.pending=true;s.controller=new AbortController();
    this.log(`MRP HTTP ${req.method} ${new URL(req.url).origin}${new URL(req.url).pathname}（${req.body.length} 字节）`);
    const generation=this.generation;
    const live=()=>generation===this.generation&&this.sockets.get(id)===s;
    // Never write guest memory or call ARM from a Promise completion.
    Promise.resolve().then(()=>{if(live())return this.http({...req,signal:s.controller.signal});}).then(result=>{
      if(!live())return;s.received=httpWireResponse(result,req.method);s.pending=false;
      this.log(`MRP HTTP ${result.status}（${result.bytes.length} 字节）`);
    }).catch(error=>{if(live())this.fail(s,error);});
    return bytes.length;
  }
  recv(id: number,length: number){
    const s=this.sockets.get(id);if(!s?.connected||s.failed||!Number.isInteger(length)||length<0||length>MAX_RESPONSE)return null;
    if(!length||!s.received)return new Uint8Array();if(s.read===s.received.length)return null;
    const bytes=s.received.subarray(s.read,s.read+length);s.read+=bytes.length;return bytes;
  }
}
