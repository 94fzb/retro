/// <reference lib="webworker" />
export {};

declare const revision:string;
declare const assets:Record<string,string>;
const worker=self as unknown as ServiceWorkerGlobalScope;
const scope=worker.registration.scope;
const prefix='retro-playground:'+scope+':';
const cacheName=prefix+revision;
const url=(file:string)=>new URL(file,scope).href;
const paths=new Set(Object.keys(assets).map(url));

worker.addEventListener('install',event=>{
  event.waitUntil((async()=>{
    // addAll commits the complete, integrity-checked set or nothing.
    const cache=await caches.open(cacheName);
    await cache.addAll(Object.entries(assets).map(([file,integrity])=>new Request(url(file),{
      mode:'same-origin',redirect:'error',cache:'reload',integrity,
    })));
    await worker.skipWaiting();
  })());
});

worker.addEventListener('activate',event=>{
  event.waitUntil((async()=>{
    const stale=(await caches.keys()).filter(key=>key.startsWith(prefix)&&key!==cacheName);
    await Promise.all(stale.map(key=>caches.delete(key)));
    await worker.clients.claim();
  })());
});

worker.addEventListener('message',event=>{
  if(event.data!=='retro:check')return;
  event.waitUntil((async()=>{
    const cache=await caches.open(cacheName);
    const stored=new Set((await cache.keys()).map(request=>request.url));
    const complete=Array.from(paths).every(path=>stored.has(path));
    event.source?.postMessage({type:'retro:ready',version:complete?revision:null});
  })());
});

worker.addEventListener('fetch',event=>{
  const request=event.request;
  if(request.method!=='GET'||request.headers.has('range'))return;
  const target=request.url===scope?url('index.html'):request.url;
  if(!paths.has(target))return;
  event.respondWith((async()=>{
    // The HTML and unversioned runtime entry can change between releases.
    if(!target.startsWith(url('assets/'))){
      try{
        const response=await fetch(request,{cache:'no-cache'});
        if(response.ok)return response;
      }catch{/* Try the verified copy from this release. */}
    }
    return await caches.match(target,{cacheName})??fetch(request);
  })());
});
