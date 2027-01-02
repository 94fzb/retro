import {browserHttp,HttpBridgeError} from './http';
import {resolveHttpBridge,type HttpBridgeOption,type HttpResult} from './http-bridge';
import type {SocketNetwork} from '../core/symbian/offline-sockets';

// Resolve the host's same-origin bridge on the page. The guest can select
// a destination through ESock but never the browser's fetch endpoint.
export type NetworkPolicy={httpBridge:NonNullable<HttpBridgeOption>};
export type NetworkEvent=HttpResult;
export type SymbianNetwork=NetworkPolicy&{onResult?:(event:NetworkEvent)=>void};

export function resolveNetwork(option:SymbianNetwork):NetworkPolicy{
  const httpBridge=resolveHttpBridge(option.httpBridge);
  if(!httpBridge)throw Error('未配置 S60 HTTP 转发接口');
  return {httpBridge};
}

export function symbianHttp(policy:NetworkPolicy,notify:(event:NetworkEvent)=>void):SocketNetwork['http']{
  return async request=>{
    request.signal.throwIfAborted();
    try{
      // The wire parser has already resolved the Host and CMWAP hint.
      // Keep credentials out of both binary and plugin envelopes.
      const headers=Object.fromEntries(Object.entries(request.headers).filter(([name])=>
        !/^(authorization|proxy-authorization|cookie2?|host|x-online-host|referer|origin)$/i.test(name)));
      const reply=await browserHttp({...request,headers},policy.httpBridge);
      request.signal.throwIfAborted();
      notify({status:reply.status,bytes:reply.bytes.length});
      return reply;
    }catch(error){
      if(!request.signal.aborted)notify({error:error instanceof HttpBridgeError?error.kind:'failed'});
      throw error;
    }
  };
}
