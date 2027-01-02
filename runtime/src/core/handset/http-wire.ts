// SPDX-License-Identifier: MIT
// Handset runtimes can carry one HTTP/1.x request over a logical client
// socket. No protocol negotiation, upgrade, tunnelling or raw TCP forwarding.
export const MAX_REQUEST=1024*1024,MAX_RESPONSE=8*1024*1024,MAX_HEADERS=16384;
const token=/^[!#$%&'*+.^_~|`a-zA-Z0-9-]+$/;
const headerValue=/^[\t\x20-\x7e\x80-\xff]*$/;
const methods=['GET ','HEAD ','POST '];
const unsupported='此连接仅支持 HTTP GET/HEAD/POST，不支持私有 TCP 协议';
export interface HttpReply {
  status:number;
  statusText?:string;
  headers?:string[][];
  bytes:Uint8Array<ArrayBuffer>;
}
export interface WireRequest {
  method:string;
  url:string;
  headers:Record<string,string>;
  body:Uint8Array<ArrayBuffer>;
}
function authority(value:string) {
  if(!/^[A-Za-z0-9.-]+(?::[0-9]{1,5})?$/.test(value))throw Error('HTTP 目标地址无效');
  const url=new URL('http://'+value);
  if(!url.hostname||url.port==='0')throw Error('HTTP 端口无效');
  return url;
}
function destination(host:string,port:number,path:string,headers:Record<string,string>) {
  if(/[\x00-\x20\x7f\\#]/.test(path)||!(path.startsWith('/')&&!path.startsWith('//')||/^http:\/\/[^/]/i.test(path)))
    throw Error('HTTP 请求路径无效');
  const connected=authority(host+':'+port);
  const gateway=connected.hostname==='10.0.0.172';
  const requested=path.startsWith('/')?null:new URL(path);
  if(requested&&(requested.protocol!=='http:'||requested.username||requested.password||requested.port==='0'))
    throw Error('HTTP 请求目标无效');
  // Legacy clients may keep an empty Host and a stale WAP routing hint
  // after switching to a direct socket. Only its connected endpoint can
  // supply the authority of an origin-form request. Never relay the hint.
  if(!gateway&&!requested&&headers.host===''){
    headers.host=connected.host;
    delete headers['x-online-host'];
  }
  // Old CMWAP clients put either the gateway itself or the actual destination
  // in Host and/or the absolute request line. All real targets must agree.
  const declared=headers.host===undefined?null:authority(headers.host);
  const online=gateway&&headers['x-online-host']!==undefined?authority(headers['x-online-host']):null;
  let target:URL|null=gateway?null:connected;
  for(const next of [requested,online,declared]){
    if(!next||gateway&&next.host===connected.host)continue;
    // Some CMWAP clients send an absolute URL with a non-default port but
    // put only its hostname in Host. An explicit port must always agree.
    if(gateway&&next===declared&&!headers.host.includes(':')&&target?.hostname===declared.hostname)continue;
    if(target&&target.host!==next.host)throw Error('HTTP Host 与连接目标不一致');
    target=next;
  }
  if(!target||target.hostname==='10.0.0.172')throw Error('CMWAP 请求缺少有效目标');
  const route=requested?requested.pathname+requested.search:path;
  return new URL(target.origin+route).href;
}

function parseHead(text:string,host:string,port:number) {
  const lines=text.split('\r\n');
  const first=/^(GET|HEAD|POST) (\S+) HTTP\/1\.[01]$/.exec(lines.shift()??'');
  if(!first)throw Error(unsupported);
  if(lines.length>100)throw Error('HTTP 请求头过多');
  const headers:Record<string,string>=Object.create(null);
  for(const line of lines){
    const at=line.indexOf(':'),name=line.slice(0,at).toLowerCase(),raw=line.slice(at+1);
    if(at<=0||!token.test(name)||!headerValue.test(raw))throw Error('HTTP 请求头无效');
    if(Object.hasOwn(headers,name))throw Error('重复的 HTTP 请求头');
    headers[name]=raw.trim();
  }
  if(['transfer-encoding','upgrade','expect'].some(k=>Object.hasOwn(headers,k)))
    throw Error('不支持此 HTTP 请求传输方式');
  const length=headers['content-length']??'0';
  if(!/^\d+$/.test(length)||Number(length)>MAX_REQUEST||first[1]!=='POST'&&Number(length)!==0)
    throw Error('HTTP 请求体无效或超过 1 MiB');
  return {method:first[1],url:destination(host,port,first[2],headers),headers,length:Number(length)};
}

// Do not rescan or copy the whole prefix on each byte written by a guest.
export class HandsetHttpRequest {
  private head=new Uint8Array(MAX_HEADERS);
  private used=0;
  private bodyUsed=0;
  private message?:WireRequest;
  constructor(private readonly host:string,private readonly port:number){}
  append(bytes:Uint8Array<ArrayBuffer>|number[]):WireRequest|null {
    let at=0;
    if(!this.message){
      const h=this.head;
      while(at<bytes.length){
        if(this.used>=MAX_HEADERS)throw Error('HTTP 请求头超过 16 KiB');
        h[this.used++]=bytes[at++];
        const n=this.used;
        if(n<=5){
          const prefix=String.fromCharCode(...h.subarray(0,n));
          if(!methods.some(m=>m.startsWith(prefix)||prefix.startsWith(m)))throw Error(unsupported);
        }
        if(n<4||h[n-1]!==10||h[n-2]!==13||h[n-3]!==10||h[n-4]!==13)continue;
        const {length,...fields}=parseHead(String.fromCharCode(...h.subarray(0,n-4)),this.host,this.port);
        this.message={...fields,body:new Uint8Array(length)};
        this.head=new Uint8Array();
        break;
      }
    }
    if(!this.message)return null;
    const count=bytes.length-at,body=this.message.body;
    if(count>body.length-this.bodyUsed)throw Error('不支持 HTTP 请求流水线');
    if(count)body.set(at?bytes.slice(at):bytes,this.bodyUsed);
    this.bodyUsed+=count;
    return this.bodyUsed===body.length?this.message:null;
  }
}

/** A high-level guest API must obey the same URL, header, framing and body
 * restrictions as clients writing an HTTP request to an emulated socket. */
export function handsetHttpMessage({method,url,headers,body}:WireRequest):WireRequest {
  if(!/^http:\/\/[^/]/i.test(url)||/[\x00-\x20\x7f\\#]/.test(url))throw Error('HTTP 请求地址无效');
  const destination=new URL(url);
  if(destination.protocol!=='http:'||destination.username||destination.password||destination.hostname==='10.0.0.172')
    throw Error(unsupported);
  const lines=[method+' '+destination.href+' HTTP/1.1'];
  for(const [key,value] of Object.entries(headers)){
    if(!token.test(key)||!headerValue.test(value))throw Error('HTTP 请求头无效');
    lines.push(key+': '+value);
  }
  if(body.length&&!Object.keys(headers).some(key=>key.toLowerCase()==='content-length'))
    lines.push('Content-Length: '+body.length);
  const head=lines.join('\r\n');
  if(head.length+4>MAX_HEADERS||!['GET','HEAD','POST'].includes(method))throw Error(unsupported);
  const {length,...message}=parseHead(head,destination.hostname,Number(destination.port||80));
  if(length!==body.length)throw Error('HTTP 请求体长度不一致');
  return {...message,body};
}

export function httpResponseHead(result:HttpReply,method:string) {
  if(!Number.isInteger(result.status)||result.status<200||result.status>599)throw Error('HTTP 响应状态无效');
  if(!(result.bytes instanceof Uint8Array)||result.bytes.length>MAX_RESPONSE)throw Error('HTTP 响应超过 8 MiB');
  const reason=result.statusText||'';
  if(!/^[\x20-\x7e\x80-\xff]*$/.test(reason)||reason.length>1024)throw Error('HTTP 响应状态文字无效');
  const headers=result.headers||[];
  const blocked=new Set(['content-length','transfer-encoding','connection','keep-alive','proxy-connection','trailer','upgrade']);
  for(const [key,value] of headers)if(key.toLowerCase()==='connection')
    for(const name of value.split(','))blocked.add(name.trim().toLowerCase());
  let wire='HTTP/1.1 '+result.status+' '+reason+'\r\n',declared='';
  const fields:string[][]=[];
  for(const [key,value] of headers){
    if(!token.test(key)||!headerValue.test(value))throw Error('HTTP 响应头无效');
    const name=key.toLowerCase();
    if(name==='content-length')declared=value;
    if(!blocked.has(name)){
      fields.push([key,value]);
      wire+=key.replace(/(^|-)[a-z]/g,s=>s.toUpperCase())+': '+value+'\r\n';
    }
    if(wire.length>MAX_HEADERS)throw Error('HTTP 响应头超过上限');
  }
  const noBody=method==='HEAD'||result.status===204||result.status===304;
  const length=noBody&&/^\d+$/.test(declared)?declared:noBody?0:result.bytes.length;
  wire+='Content-Length: '+length+'\r\nConnection: close\r\n\r\n';
  if(wire.length>MAX_HEADERS)throw Error('HTTP 响应头超过上限');
  fields.push(['Content-Length',String(length)]);
  return {wire,noBody,fields};
}

export function httpWireResponse(result:HttpReply,method:string) {
  const {wire,noBody}=httpResponseHead(result,method);
  const out=new Uint8Array(wire.length+(noBody?0:result.bytes.length));
  for(let i=0;i<wire.length;i++)out[i]=wire.charCodeAt(i);
  if(!noBody)out.set(result.bytes,wire.length);
  return out;
}
