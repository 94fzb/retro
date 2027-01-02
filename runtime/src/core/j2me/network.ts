import {JavaThrow} from './vm.js';
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import { installMessaging } from './messaging.js';
import {installHttpSockets} from './http-socket.js';

export function installNetwork(vm: VM) {
  const U='javax/microedition/io/',N=(c: string, n: string, d: string, f: NativeMethod, s=false)=>vm.native(U+c,n,d,f,s),C=(c: string,p='java/lang/Object')=>vm.nativeClass(U+c,p),O=(c: string)=>vm.object(c);
  const str=(v: any)=>{vm.nonnull(v);return typeof v==='string'?v:v.value;};
  C('Connector');C('Connection');C('InputConnection',U+'Connection');C('OutputConnection',U+'Connection');C('StreamConnection',U+'InputConnection');C('ContentConnection',U+'StreamConnection');C('HttpConnection',U+'ContentConnection');C('HttpsConnection',U+'HttpConnection');C('SocketConnection',U+'StreamConnection');
  vm.getClass(U+'StreamConnection').interfaces.push(U+'OutputConnection');
  installMessaging(vm);
  const sockets=installHttpSockets(vm);
  const active=new Set<AbortController>();
  vm.closeNetwork=()=>{
    sockets.close();
    for(const controller of active)controller.abort();
    active.clear();
  };
  C('ConnectionNotFoundException','java/io/IOException');
  for(const desc of ['()V','(Ljava/lang/String;)V'])N('ConnectionNotFoundException','<init>',desc,(s,[v])=>{s.message=v==null?'':str(v);});
  const io=(message: string)=>vm.raise('java/io/IOException',message);
  const open=(name: string,mode=3)=>{
    name=str(name);if(![1,2,3].includes(mode))vm.raise('java/lang/IllegalArgumentException');
    if(/^file:/i.test(name)&&vm.openFile)return vm.openFile(name,mode);
    if(/^socket:/i.test(name))return sockets.open(name,mode);
    // WMA listeners such as sms://:9366 have no HTTP hostname.
    if(/^(sms|mms):/i.test(name))vm.raise(U+"ConnectionNotFoundException","Messaging transport unavailable");
    let url;try{url=new URL(name);}catch{vm.raise('java/lang/IllegalArgumentException','Invalid connection URL');}
    if(!['http:','https:'].includes(url.protocol))vm.raise(U+'ConnectionNotFoundException','暂不支持 '+url.protocol+' 连接');
    if(url.username||url.password)vm.raise('java/lang/IllegalArgumentException','URL credentials are unsupported');
    return {...O(U+(url.protocol==='https:'?'HttpsConnection':'HttpConnection')),url:url.href,mode,method:'GET',headers:Object.create(null),closed:false};
  };
  for(const desc of [`(Ljava/lang/String;)L${U}Connection;`,`(Ljava/lang/String;I)L${U}Connection;`,`(Ljava/lang/String;IZ)L${U}Connection;`])N('Connector','open',desc,(_,[url,mode])=>open(url,mode),true);
  for(const [name,type,mode]of [['openInputStream','InputStream',1],['openDataInputStream','DataInputStream',1],['openOutputStream','OutputStream',2],['openDataOutputStream','DataOutputStream',2]] as const)N('Connector',name,`(Ljava/lang/String;)Ljava/io/${type};`,async(_,[url])=>{
    const connection=await open(url,mode);
    try{
      if(connection.closeSocket)io("HTTP socket mode requires an explicit SocketConnection");
      if(mode===2&&connection.url)io("HTTP output requires HttpConnection with an explicit POST request");
      return await vm.findMethod(vm.nameOf(connection),name,`()Ljava/io/${type};`).fn(connection,[]);}
    finally{await vm.findMethod(vm.nameOf(connection),'close','()V').fn(connection,[]);}
  },true);
  const check=(s: any)=>{if(s.closed)io('Connection is closed');};
  const pending=(s: any)=>{check(s);if(s.responsePromise)io('Request already sent');};
  const response=async (s: any)=>{
    check(s);
    if(!s.responsePromise)s.responsePromise=(async()=>{
      try{
        if(!vm.host.http)throw new Error('此运行环境未启用 HTTP');
        const body=s.output?vm.outputBytes(s.output):undefined;
        if(body?.length&&s.method!=='POST')throw new Error('GET/HEAD requests cannot contain a body');
        s.controller=new AbortController();
        active.add(s.controller);
        const url=new URL(s.url);url.hash='';
        const result=await vm.host.http({url:url.href,method:s.method,headers:s.headers,body:body?new Uint8Array(body):undefined,signal:s.controller.signal});
        check(s);if(s.controller.signal.aborted)io('Connection is closed');
        if(result.bytes.length>8*1024*1024)throw new Error('HTTP response exceeds 8 MB');
        vm.allocate(result.bytes.length);return result;
      }catch(e){if(e instanceof JavaThrow)throw e;const message=(e instanceof Error ? e.message : String(e));if(!s.controller?.signal.aborted)vm.host.log?.('联网失败 ['+new URL(s.url).hostname+']：'+message);io(message);}
      finally{active.delete(s.controller);}
    })();
    return s.responsePromise;
  };
  N('Connection','close','()V',s=>{if(s.closeSocket)return s.closeSocket();s.closed=true;s.controller?.abort();});
  for(const [name,property]of [['getURL','href'],['getProtocol','protocol'],['getHost','hostname'],['getFile','pathname'],['getRef','hash'],['getQuery','search']] as const)N('HttpConnection',name,'()Ljava/lang/String;',s=>{check(s);const value=new URL(s.url)[property];return property==='protocol'?value.slice(0,-1):['hash','search'].includes(property)?value.slice(1)||null:value;});
  N('HttpConnection','getPort','()I',s=>{check(s);const url=new URL(s.url);return Number(url.port)||(url.protocol==='https:'?443:80);});
  N('HttpConnection','getRequestMethod','()Ljava/lang/String;',s=>{check(s);return s.method;});
  N('HttpConnection','getRequestProperty','(Ljava/lang/String;)Ljava/lang/String;',(s,[name])=>{check(s);return Object.entries(s.headers).find(([k])=>k.toLowerCase()===str(name).toLowerCase())?.[1]??null;});
  N('HttpConnection','setRequestMethod','(Ljava/lang/String;)V',(s,[v])=>{pending(s);v=str(v);if(!['GET','HEAD','POST'].includes(v))io('Unsupported request method');s.method=v;});
  N('HttpConnection','setRequestProperty','(Ljava/lang/String;Ljava/lang/String;)V',(s,[key,value])=>{pending(s);key=str(key);value=str(value);if(!/^[!#$%&'*+.^_`|~\w-]+$/.test(key)||/[\r\n]/.test(value))vm.raise('java/lang/IllegalArgumentException');const existing=Object.keys(s.headers).find(k=>k.toLowerCase()===key.toLowerCase());s.headers[existing??key]=value;});
  const output=(s: any)=>{if(s.openOutput)return s.openOutput();pending(s);if(s.mode===1)io('Read-only connection');if(s.output)io('Output stream already opened');s.output=O('java/io/ByteArrayOutputStream');vm.findMethod('java/io/ByteArrayOutputStream','<init>','()V').fn(s.output,[]);s.output.limit=1024*1024;return s.output;};
  for(const c of ['HttpConnection','StreamConnection','OutputConnection'])N(c,'openOutputStream','()Ljava/io/OutputStream;',s=>output(s));
  for(const c of ['HttpConnection','StreamConnection','OutputConnection'])N(c,'openDataOutputStream','()Ljava/io/DataOutputStream;',s=>({...O('java/io/DataOutputStream'),stream:output(s)}));
  const input=async (s: any)=>{if(s.openInput)return s.openInput();if(s.mode===2)io('Write-only connection');if(s.input)io('Input stream already opened');s.input=true;const r=await response(s);return {...O('java/io/ByteArrayInputStream'),data:Array.from(r.bytes),pos:0};};
  for(const c of ['HttpConnection','StreamConnection','InputConnection']){
    N(c,'openInputStream','()Ljava/io/InputStream;',s=>input(s));
    N(c,'openDataInputStream','()Ljava/io/DataInputStream;',async s=>({...O('java/io/DataInputStream'),stream:await input(s)}));
  }
  N('HttpConnection','getResponseCode','()I',async s=>(await response(s)).status);
  N('HttpConnection','getResponseMessage','()Ljava/lang/String;',async s=>(await response(s)).statusText||'');
  const headers=async (s: any)=>(await response(s)).headers;
  const header=async(s: any,name: string)=>(await headers(s)).find(([key]: any[])=>key.toLowerCase()===name.toLowerCase())?.[1];
  N('HttpConnection','getHeaderFieldInt','(Ljava/lang/String;I)I',async(s,[name,fallback])=>{const value=await header(s,str(name));if(!/^[+-]?\d+$/.test(value||''))return fallback;const n=Number(value);return n>=-2147483648&&n<=2147483647?n:fallback;});
  const date=async(s: any,name: string,fallback: any)=>{const value=Date.parse(await header(s,name));return Number.isFinite(value)?BigInt(value):fallback;};
  N('HttpConnection','getHeaderFieldDate','(Ljava/lang/String;J)J',(s,[name,fallback])=>date(s,str(name),fallback));
  for(const [name,key]of [['getDate','date'],['getExpiration','expires'],['getLastModified','last-modified']] as const)N('HttpConnection',name,'()J',s=>date(s,key,0n));
  N('HttpConnection','getHeaderField','(Ljava/lang/String;)Ljava/lang/String;',async(s,[name])=>(await headers(s)).find(([k]: any[])=>k.toLowerCase()===str(name).toLowerCase())?.[1]??null);
  N('HttpConnection','getHeaderField','(I)Ljava/lang/String;',async(s,[i])=>i===0?`HTTP/1.1 ${(await response(s)).status} ${(await response(s)).statusText||''}`:(await headers(s))[i-1]?.[1]??null);
  N('HttpConnection','getHeaderFieldKey','(I)Ljava/lang/String;',async(s,[i])=>i===0?null:(await headers(s))[i-1]?.[0]??null);
  N('ContentConnection','getLength','()J',async s=>{const value=(await headers(s)).find(([k]: any[])=>k.toLowerCase()==='content-length')?.[1];return value&&/^\d+$/.test(value)?BigInt(value):-1n;});
  N('ContentConnection','getType','()Ljava/lang/String;',async s=>(await headers(s)).find(([k]: any[])=>k.toLowerCase()==='content-type')?.[1]??null);
  N('ContentConnection','getEncoding','()Ljava/lang/String;',async s=>(await headers(s)).find(([k]: any[])=>k.toLowerCase()==='content-encoding')?.[1]??null);
}
