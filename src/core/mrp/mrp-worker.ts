/// <reference lib="webworker" />
import {mrpFont} from '../handset/font.js';
import {workerFontFaces} from '../../platform/handset/font-faces';
import wasmUrl from './arm.wasm?url';
import {MrpVM,MRP_VERSION} from './vm.js';
import {browserHttp} from '../../platform/http.js';
const worker = self as unknown as DedicatedWorkerGlobalScope;
let vm: MrpVM,queue=Promise.resolve(),queued=0,tickQueued=false,timer: ReturnType<typeof setInterval>|undefined,failed=false,last=performance.now(),clock=0;
let nextRequest=1,frame: {rgba:Uint8ClampedArray<ArrayBuffer>} | null=null;const pending=new Map();
const send=(type: string,payload={})=>worker.postMessage({type,...payload});
function fail(error: Error){if(failed)return;failed=true;clearInterval(timer);vm?.stop();frame=null;send('error',{message:error.message||String(error)});}
function flush(){if(frame){const payload=frame;frame=null;worker.postMessage({type:'framebuffer',payload},[payload.rgba.buffer]);}}
function enqueue(task: () => any){
  if(failed)return;
  if(queued>=256){fail(new Error('MRP 输入队列超过上限'));return;}
  queued++;queue=queue.then(async()=>{if(!failed){await task();flush();}}).catch(fail).finally(()=>queued--);
}
function store(stores: unknown){
  const requestId=nextRequest++;
  return new Promise((resolve,reject)=>{
    const timeout=setTimeout(()=>{pending.delete(requestId);reject(new Error('MRP 存档确认超时'));},10000);
    pending.set(requestId,{resolve,reject,timeout});send('store',{requestId,stores});
  });
}
function textRaster(text: string,size: number){
  const measure=new OffscreenCanvas(1,1).getContext('2d');if(!measure)throw new Error('无法初始化文字测量画布');measure.font=mrpFont(size);
  const width=Math.max(1,Math.min(2048,Math.ceil(measure.measureText(text).width))),height=size+6;
  const ctx=new OffscreenCanvas(width,height).getContext('2d');if(!ctx)throw new Error('无法初始化文字画布');ctx.font=mrpFont(size);ctx.fillStyle='white';ctx.textBaseline='top';ctx.fillText(text,0,0);
  return {width,height,ascent:ctx.measureText(text).actualBoundingBoxAscent,rgba:ctx.getImageData(0,0,width,height).data};
}
worker.onmessage=({data})=>{
  // Acknowledgements must bypass the serial application queue: native writes await them.
  if(data.type==='storeResult'){
    const p=pending.get(data.requestId);if(!p)return;pending.delete(data.requestId);clearTimeout(p.timeout);
    if(data.error!==undefined)p.reject(new Error(String(data.error)));else p.resolve();return;
  }
  if(data.type==='stop'){vm?.stop();clearInterval(timer);return;}
  enqueue(async()=>{
    if(data.type==='load'){
      if(vm)throw new Error('每个 MRP Worker 只允许加载一次');
      // Vite library builds inline Wasm. Decode locally so a self-only
      // connect-src policy does not block fetch(data:application/wasm,...).
      let wasm;
      if(wasmUrl.startsWith('data:application/wasm;base64,'))wasm=Uint8Array.from(atob(wasmUrl.slice(wasmUrl.indexOf(',')+1)),c=>c.charCodeAt(0));
      else{const response=await fetch(wasmUrl);if(!response.ok)throw new Error('MRP ARM 内核下载失败：'+response.status);wasm=await response.arrayBuffer();}
      await workerFontFaces(worker.fonts,data.fontFaces);
      vm=await MrpVM.create(wasm,{http:data.httpBridge?(request: any)=>browserHttp(request,data.httpBridge):undefined,frame:(payload: any)=>{frame=payload;},edit:(editor: unknown)=>send('editor',{editor}),store,text:textRaster,log:(message: string)=>send('log',{message}),audio:(audio: unknown)=>send('audio',{audio}),exited:(details: any)=>{clearInterval(timer);send('exited',details);}});
      const app=await vm.load(data.bytes,data);
      if(vm.stopped)return;
      send('ready',{title:app.name||'MRP 软件',version:MRP_VERSION});last=performance.now();
      timer=setInterval(()=>{
        const now=performance.now(),delta=now-last;last=now;
        if(failed||vm.stopped||vm.paused)return;
        clock+=delta;
        if(tickQueued)return;tickQueued=true;enqueue(async()=>{try{await vm.tick(Math.floor(clock));}finally{tickQueued=false;}});
      },16);
    }else if(!vm)return;
    else if(data.type==='editResult')await vm.editors.complete(data.result);
    else if(data.type==='input')await vm.event(data.pressed?0:1,data.key,0);
    else if(data.type==='pointer'){const event=({pointerPressed:2,pointerReleased:3,pointerDragged:12} as Record<string,number>)[data.name];if(event===undefined||!Number.isFinite(data.x)||!Number.isFinite(data.y))throw new Error('MRP 触屏事件无效');await vm.event(event,data.x,data.y);}
    else if(data.type==='pause'){await vm.pause();send('paused');}
    else if(data.type==='resume'){last=performance.now();await vm.resume();send('resumed');}
    else if(data.type==='redraw')vm.redraw();
  });
};
