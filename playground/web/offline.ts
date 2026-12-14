import {useSyncExternalStore} from 'react';
import counterUrl from '../samples/counter/counter.jar?url&no-inline';

export async function offlineCounter():Promise<File>{
  const response=await fetch(counterUrl,{mode:'same-origin'});
  if(!response.ok)throw Error('离线 Java 示例暂不可用');
  return new File([await response.blob()],'口袋计数器.jar',{type:'application/java-archive'});
}

const listeners=new Set<()=>void>();
let ready=false;
function subscribe(listener:()=>void){
  listeners.add(listener);
  return ()=>{listeners.delete(listener);};
}
function update(value:boolean){
  if(ready===value)return;
  ready=value;
  for(const listener of listeners)listener();
}
export function useOfflineReady(){
  return useSyncExternalStore(subscribe,()=>ready);
}

export function registerOffline(){
  if(!import.meta.env.PROD||!window.isSecureContext||!('serviceWorker' in navigator))return;
  const version=document.querySelector<HTMLMetaElement>('meta[name=retro-build]')?.content;
  if(!version)return;
  const service=navigator.serviceWorker;
  const check=()=>service.controller?.postMessage('retro:check');
  service.addEventListener('message',event=>{
    if(event.source===service.controller&&event.data?.type==='retro:ready')update(event.data.version===version);
  });
  service.addEventListener('controllerchange',()=>{update(false);check();});
  window.addEventListener('pageshow',check);
  check();
  // Browser policy may disable service workers. Online play stays available.
  void service.register('./offline-worker.js',{updateViaCache:'none'}).catch(()=>{});
}
