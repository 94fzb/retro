// SPDX-License-Identifier: MIT
// HTTP-over-Mythroad-sockets adapter, independently implemented from public ABI
// declarations. This is not a raw TCP/UDP tunnel. DNS tokens identify hostnames
// locally; the shared HTTP bridge resolves and validates the actual destination.
const MAX_REQUEST=1024*1024,MAX_RESPONSE=8*1024*1024,MAX_HEADERS=16384;
const token=/^[!#$%&'*+.^_`|~A-Za-z0-9-]+$/;
const latin=(bytes: Uint8Array<ArrayBuffer>)=>Array.from(bytes,b=>String.fromCharCode(b)).join('');
const encode=(text: string)=>Uint8Array.from(text,ch=>ch.charCodeAt(0));
const join=(a: any,b: any)=>{const out=new Uint8Array(a.length+b.length);out.set(a);out.set(b,a.length);return out;};
const ipString=(ip: number)=>[24,16,8,0].map(shift=>ip>>>shift&255).join('.');
function ipv4(host: string){
  if(!/^\d+\.\d+\.\d+\.\d+$/.test(host))return null;
  const parts=host.split('.').map(Number);if(parts.some((n)=>n>255))return null;
  return parts.reduce((n: number,b: number)=>(n*256+b)>>>0,0);
}
function authority(value: string){
  if(!/^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/.test(value))throw new Error('HTTP 目标地址无效');
  const url=new URL('http://'+value);if(!url.hostname||url.port==='0')throw new Error('HTTP 端口无效');return url;
}
function request(bytes: Uint8Array<ArrayBuffer>,socket: any){
  // Header parsing is bounded independently of the binary request body.
  const head=latin(bytes.subarray(0,MAX_HEADERS+4)),end=head.indexOf('\r\n\r\n');
  if(!['GET ','HEAD ','POST '].some(prefix=>prefix.startsWith(head)||head.startsWith(prefix)))throw new Error('MRP 网络目前仅支持 HTTP GET/HEAD/POST，不支持私有 TCP 协议');
  if(end<0){if(bytes.length>MAX_HEADERS)throw new Error('HTTP 请求头超过 16 KiB');return null;}
  if(end+4>MAX_HEADERS)throw new Error('HTTP 请求头超过 16 KiB');
  const lines=head.slice(0,end).split('\r\n'),first=/^(GET|HEAD|POST) (\S+) HTTP\/1\.[01]$/.exec(lines.shift() ?? '');
  if(!first)throw new Error('MRP 网络目前仅支持 HTTP GET/HEAD/POST，不支持私有 TCP 协议');
  const headers=Object.create(null);
  if(lines.length>100)throw new Error('HTTP 请求头过多');
  for(const line of lines){
    const colon=line.indexOf(':'),name=line.slice(0,colon).toLowerCase(),value=line.slice(colon+1).trim();
    if(colon<=0||!token.test(name)||!/^[\t\x20-\x7e\x80-\xff]*$/.test(value))throw new Error('HTTP 请求头无效');
    if(Object.hasOwn(headers,name))throw new Error('重复的 HTTP 请求头');headers[name]=value;
  }
  if(headers['transfer-encoding']||headers.upgrade||headers.expect)throw new Error('MRP 不支持此 HTTP 请求传输方式');
  const length=headers['content-length']??'0';
  if(!/^\d+$/.test(length)||Number(length)>MAX_REQUEST||first[1]!=='POST'&&Number(length)!==0)throw new Error('HTTP 请求体无效或超过 1 MiB');
  const size=end+4+Number(length);if(bytes.length<size)return null;if(bytes.length>size)throw new Error('MRP 不支持 HTTP 请求流水线');
  const connected=authority(socket.host+':'+socket.port),gateway=socket.host==='10.0.0.172';
  const target=gateway?authority(headers['x-online-host']||headers.host||''):connected;
  if(headers.host&&authority(headers.host).host!==target.host)throw new Error('HTTP Host 与连接目标不一致');
  let url;
  if(first[2].startsWith('/')){if(first[2].startsWith('//')||first[2].includes('\\'))throw new Error('HTTP 请求路径无效');url=new URL(target.origin+first[2]);}
  else url=new URL(first[2]);
  if(url.protocol!=='http:'||url.host!==target.host||url.username||url.password||url.hash)throw new Error('HTTP 请求目标无效');
  return {url:url.href,method:first[1],headers,body:bytes.slice(end+4)};
}
function response(result: any,method: string){
  if(!Number.isInteger(result.status)||result.status<200||result.status>599)throw new Error('HTTP 响应状态无效');
  if(!(result.bytes instanceof Uint8Array)||result.bytes.length>MAX_RESPONSE)throw new Error('HTTP 响应超过 8 MiB');
  const reason=result.statusText||'';if(!/^[\x20-\x7e\x80-\xff]*$/.test(reason)||reason.length>1024)throw new Error('HTTP 响应状态文字无效');
  const headers=result.headers||[],blocked=new Set(['content-length','transfer-encoding','connection','keep-alive','proxy-connection','trailer','upgrade']);
  for(const [key,value] of headers)if(key.toLowerCase()==='connection')for(const name of value.split(','))blocked.add(name.trim().toLowerCase());
  let wire=`HTTP/1.1 ${result.status} ${reason}\r\n`,declared;
  for(const [key,value] of headers){
    if(!token.test(key)||!/^[\t\x20-\x7e\x80-\xff]*$/.test(value))throw new Error('HTTP 响应头无效');
    const name=key.toLowerCase();if(name==='content-length')declared=value;
    if(!blocked.has(name))wire+=key.replace(/(^|-)[a-z]/g,(s: any)=>s.toUpperCase())+': '+value+'\r\n';
    if(wire.length>MAX_HEADERS)throw new Error('HTTP 响应头超过上限');
  }
  const noBody=method==='HEAD'||result.status===204||result.status===304;
  const length=noBody&&/^\d+$/.test(declared||'')?declared:noBody?0:result.bytes.length;
  wire+=`Content-Length: ${length}\r\nConnection: close\r\n\r\n`;
  return join(encode(wire),noBody?new Uint8Array():result.bytes);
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

  constructor(http: any,log: (message: string)=>void=()=>{}){this.http=http;this.log=log;this.sockets=new Map();this.hosts=new Map();this.nextSocket=1;this.nextHost=0x64400001;this.callbacks=[];this.generation=0;this.initialized=false;}
  get enabled(){return typeof this.http==='function';}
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
  socket(type: number,protocol: number){if(!this.initialized||type!==0||protocol!==0||this.sockets.size>=4||this.nextSocket>0x7fffffff)return -1;const id=this.nextSocket++;this.sockets.set(id,{pending:false,request:new Uint8Array(),received:null,read:0,connected:false,failed:false});return id;}
  connect(id: number,ip: number,port: number,type: number){
    const s=this.sockets.get(id);if(!s||s.connected||port<1||port>65535||![0,1].includes(type))return -1;
    s.host=this.hosts.get(ip>>>0)||ipString(ip);s.port=port;s.connected=true;
    // Opens a logical HTTP session. DNS, TCP and HTTP errors surface on recv
    // after the first complete request has reached the real bridge.
    return 0;
  }
  state(id: number){const s=this.sockets.get(id);return s?.connected&&!s.failed?0:-1;}
  closeSocket(id: number){const s=this.sockets.get(id);if(!s)return -1;this.sockets.delete(id);s.controller?.abort();return 0;}
  fail(s: any,error: any){s.pending=false;s.failed=true;s.request=new Uint8Array();s.received=null;this.log('MRP HTTP：'+(error.message||String(error)));return -1;}
  send(id: number,bytes: Uint8Array<ArrayBuffer>){
    const s=this.sockets.get(id);if(!s?.connected||s.failed)return -1;if(s.pending)return 0;
    // Each reconstructed response advertises Connection: close.
    if(s.received)return -1;
    if(s.request.length+bytes.length>MAX_REQUEST+MAX_HEADERS)return this.fail(s,new Error('HTTP 请求超过上限'));
    s.request=join(s.request,bytes);
    let req;try{req=request(s.request,s);}catch(e){return this.fail(s,e);}
    if(!req)return bytes.length;
    s.request=new Uint8Array();s.pending=true;s.controller=new AbortController();
    this.log(`MRP HTTP ${req.method} ${new URL(req.url).origin}${new URL(req.url).pathname}（${req.body.length} 字节）`);
    const generation=this.generation;
    const live=()=>generation===this.generation&&this.sockets.get(id)===s;
    // Never write guest memory or call ARM from a Promise completion.
    Promise.resolve().then(()=>{if(live())return this.http({...req,signal:s.controller.signal});}).then(result=>{
      if(!live())return;s.received=response(result,req.method);s.pending=false;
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
