/// <reference lib="webworker" />
import {createTextCanvas,drawHandsetText,mrpFont} from '../handset/font.js';
import {decodeHandsetImage} from '../handset/image.js';
import {systemClock} from '../handset/clock';
import {createVibrationBridge} from '../handset/vibration';
import {getPackageInfo} from '../package-info';
import {loadArmWasm} from '../../platform/handset/arm-wasm';
import {bundledResources} from './resources.js';
import {MrpVM,MRP_VERSION} from './vm.js';
import {browserDatagram,browserHttp} from '../../platform/http.js';
const worker = self as unknown as DedicatedWorkerGlobalScope;
let vm: MrpVM,queue=Promise.resolve(),queued=0,tickQueued=false,timer: ReturnType<typeof setInterval>|undefined,failed=false;
let nextRequest=1,frame: {rgba?:Uint8ClampedArray<ArrayBuffer>} | null=null;const pending=new Map();
const send=(type: string,payload={})=>worker.postMessage({type,...payload});
const vibration=createVibrationBridge(send);
let reportProgress:(()=>void)|undefined;
function fail(error: Error){if(failed)return;failed=true;clearInterval(timer);reportProgress?.();vm?.stop();vibration.cancel();frame=null;send('error',{message:error.message||String(error),stack:error.stack});}
function flush(){
  if(!frame)return;
  const payload=frame;
  frame=null;
  worker.postMessage({type:'framebuffer',payload},payload.rgba?[payload.rgba.buffer]:[]);
}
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
function textRaster(text: string,size: number,language:string,advances?:Uint8Array){
  const measure=createTextCanvas(1,1,language).getContext('2d');if(!measure)throw new Error('无法初始化文字测量画布');measure.font=mrpFont(size);
  const measured=advances?advances.reduce((total,w)=>total+w,0):Math.ceil(measure.measureText(text).width);
  const width=Math.max(1,Math.min(2048,measured)),height=size+6;
  const ctx=createTextCanvas(width,height,language).getContext('2d');if(!ctx)throw new Error('无法初始化文字画布');ctx.font=mrpFont(size);ctx.fillStyle='white';
  drawHandsetText(ctx,text,0,0,'top',advances);
  return {width,height,ascent:ctx.measureText(text).actualBoundingBoxAscent,rgba:ctx.getImageData(0,0,width,height).data};
}
worker.onmessage=({data})=>{
  if(data.type==='vibrationResult'){vibration.acknowledge(data);return;}
  if(data.type==='pause'||(data.type==='vibrationSetting'&&!data.enabled))vibration.cancel();
  // Acknowledgements must bypass the serial application queue: native writes await them.
  if(data.type==='storeResult'){
    const p=pending.get(data.requestId);if(!p)return;pending.delete(data.requestId);clearTimeout(p.timeout);
    if(data.error!==undefined)p.reject(new Error(String(data.error)));else p.resolve();return;
  }
  if(data.type==='stop'){vm?.stop();vibration.cancel();clearInterval(timer);return;}
  enqueue(async()=>{
    if(data.type==='load'){
      if(vm)throw new Error('每个 MRP Worker 只允许加载一次');
      vm=await MrpVM.create(await loadArmWasm(),{
        resources:bundledResources,
        now:systemClock.monotonicMs,vibrate:vibration.vibrate,http:data.httpBridge?(request: any)=>browserHttp(request,data.httpBridge):undefined,
        datagram:browserDatagram(data.httpBridge),
        lcdPages:data.lcdPages===true,
        decodeImage:decodeHandsetImage,createCanvas:(w:number,h:number)=>new OffscreenCanvas(w,h),
        frame:(payload: any)=>{frame=payload;},edit:(editor: unknown)=>send('editor',{editor}),store,
        text:(text:string,size:number,advances?:Uint8Array)=>textRaster(text,size,data.language,advances),
        log:(message: string)=>send('log',{message}),audio:(audio: unknown)=>send('audio',{audio}),
        exited:(details: any)=>{clearInterval(timer);vibration.cancel();reportProgress?.();send('exited',details);},
      });
      if(data.reportProgress===true)reportProgress=()=>send('progress',{progress:{
        instructions:vm.cpu.instructions,appHeap:vm.heap?.usage,
      }});
      vm.setVibration(data.vibration===true);
      const app=await vm.load(data.bytes,data);
      if(vm.stopped)return;
      reportProgress?.();
      let nextReport=systemClock.monotonicMs()+1000;
      send('ready',{title:app.name||'MRP 软件',version:MRP_VERSION,
        ...data.includePackageInfo&&{packageInfo:getPackageInfo(app)}});
      timer=setInterval(()=>{
        if(failed||vm.stopped||vm.paused)return;
        if(reportProgress&&systemClock.monotonicMs()>=nextReport){
          nextReport=systemClock.monotonicMs()+1000;
          reportProgress();
        }
        if(tickQueued)return;tickQueued=true;enqueue(async()=>{try{await vm.tick();}finally{tickQueued=false;}});
      },16);
    }else if(!vm)return;
    else if(data.type==='vibrationSetting')vm.setVibration(data.enabled===true);
    else if(data.type==='editResult')await vm.editors.complete(data.result);
    else if(data.type==='input')await vm.key(data.key,data.pressed);
    else if(data.type==='pointer'){const event=({pointerPressed:2,pointerReleased:3,pointerDragged:12} as Record<string,number>)[data.name];if(event===undefined||!Number.isFinite(data.x)||!Number.isFinite(data.y))throw new Error('MRP 触屏事件无效');await vm.event(event,data.x,data.y);}
    else if(data.type==='pause'){await vm.pause();if(!vm.stopped)send('paused');}
    else if(data.type==='resume'){await vm.resume();if(!vm.stopped)send('resumed');}
    else if(data.type==='redraw')vm.redraw();
  });
};
