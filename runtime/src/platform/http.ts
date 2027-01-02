// Shared bounded HTTP transport for J2ME, MRP and Symbian.
import type {HttpBridgeOption,HttpResult} from './http-bridge';
import {MAX_DATAGRAM,type DatagramTransport} from '../core/handset/datagram.js';

interface HttpRequest {
  url: string;
  method: string;
  headers?: Record<string, string>;
  body?: Uint8Array<ArrayBuffer>;
  signal?: AbortSignal;
}
const tokens=new Map<string, {token:string;datagrams:boolean}>();
const MAX_BODY=8*1024*1024;
// Transport rejection is distinct from a guest site's own HTTP status.
export class HttpBridgeError extends Error {
  constructor(readonly status:number,message:string,
    readonly kind:Extract<HttpResult,{error:string}>['error']=status===403?'blocked':'failed'){super(message);}
}
function base64(bytes: Uint8Array) {
  let binary='';for(let at=0;at<bytes.length;at+=8192)binary+=String.fromCharCode(...bytes.subarray(at,at+8192));
  return btoa(binary);
}
function decode(value: string) {return Uint8Array.from(atob(value),c=>c.charCodeAt(0));}
function headers(value: string) {
  if(typeof value!=='string'||value.length>16384)throw new Error('网络转发接口返回的响应头无效');
  return value.split('\n').filter(Boolean).map(line=>{const at=line.indexOf('\t');if(at<=0)throw new Error('网络转发接口返回的响应头无效');return [line.slice(0,at),line.slice(at+1)];});
}
export async function readHttpBody(response: Response,limit: number) {
  if(Number(response.headers.get('content-length'))>limit){await response.body?.cancel();throw new Error('网络转发响应超过大小限制');}
  if(!response.body)return new Uint8Array();
  const reader=response.body.getReader(),chunks=[];let size=0;
  try {
    for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw new Error('网络转发响应超过大小限制');chunks.push(value);}
  }catch(error){await reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
  const bytes=new Uint8Array(size);let offset=0;for(const chunk of chunks){bytes.set(chunk,offset);offset+=chunk.length;}return bytes;
}
async function json(response: Response,limit: number) {
  if(!response.ok)throw new HttpBridgeError(response.status,`HTTP 网络转发失败（${response.status}）`);
  try{return JSON.parse(new TextDecoder().decode(await readHttpBody(response,limit)));}
  catch(error){if(error instanceof SyntaxError)throw new Error('网络转发接口未就绪，请检查插件是否已更新');throw error;}
}
type PluginBridge=Extract<HttpBridgeOption,object>;
async function pluginRequest(payload:Record<string,unknown>,endpoint:PluginBridge,signal:AbortSignal,limit:number) {
  const url=endpoint.url;
  // A token readable only from the same origin prevents cross-site form submissions.
  // Retry only an explicit token rejection, which occurs before any upstream request.
  for(let attempt=0;attempt<2;attempt++) {
    signal.throwIfAborted();
    let session=tokens.get(url);
    if(!session){
      const config=await json(await fetch(url,{credentials:'omit',cache:'no-store',redirect:'error',signal}),4096);
      if(config.protocol!=='zrlog-json'||typeof config.token!=='string'||config.token.length!==43)throw new Error('网络转发接口未就绪，请检查插件是否已更新');
      session={token:config.token,datagrams:config.datagrams===true};tokens.set(url,session);
    }
    signal.throwIfAborted();
    if(payload.transport==='udp'&&!session.datagrams)throw new Error('本站未配置 UDP 应用服务');
    const result=await json(await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},credentials:'omit',cache:'no-store',redirect:'error',signal,
      body:JSON.stringify({token:session.token,...payload})}),limit);
    if(result.error===403&&attempt===0){if(tokens.get(url)===session)tokens.delete(url);continue;}
    if(result.error)throw new HttpBridgeError(Number(result.error),`网络转发失败（${result.error}）：${String(result.message||'未知错误').slice(0,300)}`);
    return result;
  }
  throw new Error('网络转发接口未就绪');
}
async function pluginHttp(request:HttpRequest, endpoint:PluginBridge, signal:AbortSignal) {
  const body=request.body??new Uint8Array();
  if(body.length>1024*1024)throw new Error('HTTP 请求超过 1 MB');
  const result=await pluginRequest({url:request.url,method:request.method,headers:request.headers??{},body:base64(body)},endpoint,signal,12*1024*1024);
  if(!Number.isInteger(result.status)||result.status<100||result.status>599||typeof result.statusText!=='string'||typeof result.body!=='string')throw new Error('网络转发接口返回的数据无效');
  if(result.body.length>Math.ceil(MAX_BODY/3)*4)throw new Error('响应超过 8 MB');
  const bytes=decode(result.body);if(bytes.length>MAX_BODY)throw new Error('响应超过 8 MB');
  return {status:result.status,statusText:result.statusText,headers:headers(result.headers),bytes};
}

// One bounded request and reply per datagram. The server selects allowed
// destinations. A legacy HTTP-only endpoint never receives a UDP payload.
export function browserDatagram(endpoint:HttpBridgeOption):DatagramTransport|undefined {
  if(!endpoint||typeof endpoint==='string'||endpoint.protocol!=='zrlog-json')return;
  return async({host,port,bytes,signal})=>{
    if(!host||host.length>253||!Number.isInteger(port)||port<1||port>65535||!bytes.length||bytes.length>MAX_DATAGRAM)
      throw new Error('UDP 目标或长度无效');
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),6000);
    const abort=()=>controller.abort();
    signal.addEventListener('abort',abort,{once:true});
    if(signal.aborted)abort();
    try{
      const result=await pluginRequest({transport:'udp',host,port,body:base64(bytes)},endpoint,controller.signal,8192);
      if(result.transport!=='udp'||typeof result.body!=='string'||result.body.length>Math.ceil(MAX_DATAGRAM/3)*4)
        throw new Error('UDP 应答格式无效');
      const reply=decode(result.body);
      if(!reply.length||reply.length>MAX_DATAGRAM)throw new Error('UDP 应答长度无效');
      return reply;
    }catch(error){
      if(controller.signal.aborted&&!signal.aborted)throw new Error('UDP 网络转发超时（6 秒）');
      throw error;
    }finally{clearTimeout(timer);signal.removeEventListener('abort',abort);}
  };
}
export async function browserHttp({url,method,headers:requestHeaders={},body,signal}: HttpRequest, endpoint: HttpBridgeOption = '/api/http') {
  if (!endpoint) throw new Error('本站未启用软件联网');
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),30000);
  const cancel=()=>controller.abort();signal?.addEventListener('abort',cancel,{once:true});if(signal?.aborted)cancel();
  try {
    if(typeof endpoint==='object') {
      if(endpoint.protocol!=='zrlog-json')throw new Error('不支持的网络转发协议');
      return await pluginHttp({url,method,headers:requestHeaders,body},endpoint,controller.signal);
    }
    const relayHeaders: Record<string,string>={'X-Retro-Bridge':'1','X-Retro-Method':method,'Content-Type':'application/octet-stream'};
    for(const [key,value]of Object.entries(requestHeaders))relayHeaders['X-Retro-Request-'+key]=value;
    const response=await fetch(endpoint+(endpoint.includes('?')?'&':'?')+'url='+encodeURIComponent(url),{
      method:'POST',headers:relayHeaders,body,credentials:'omit',redirect:'error',signal:controller.signal,
      mode:'same-origin',cache:'no-store',referrerPolicy:'origin',
    });
    if(!response.ok){
      if(response.status===502&&response.headers.get('X-Retro-Error')==='unreachable'){
        await response.body?.cancel();
        throw new HttpBridgeError(response.status,'目标地址不可达','unreachable');
      }
      throw new HttpBridgeError(response.status,`HTTP 网络转发失败（${response.status}）：${new TextDecoder().decode(await readHttpBody(response,16384)).slice(0,300)}`);
    }
    const status=Number(response.headers.get('X-Retro-Status'));
    if(!Number.isInteger(status)||status<100||status>599)throw new Error('网络转发接口未就绪，请检查转发服务');
    const bytes=await readHttpBody(response,MAX_BODY);
    const decoded=new TextDecoder().decode(decode(response.headers.get('X-Retro-Headers')||''));
    return {status,statusText:new TextDecoder().decode(decode(response.headers.get('X-Retro-Reason')||'')),headers:headers(decoded),bytes};
  } catch(error) {
    if(error instanceof Error && error.name==='AbortError'&&!signal?.aborted)throw new Error('HTTP 网络转发超时（30 秒）');
    if(error instanceof TypeError)throw new Error('无法连接本站网络转发接口，请确认插件服务正常');
    throw error;
  } finally {clearTimeout(timer);signal?.removeEventListener('abort',cancel);}
}
