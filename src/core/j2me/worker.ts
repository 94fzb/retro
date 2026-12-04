import {workerFontFaces} from '../../platform/handset/font-faces';
import { parseManifest, readJar } from './jar.js';
import { VM } from './vm.js';
import { installLibrary } from './library.js';
import { installMIDP } from './midp.js';
import { browserHttp } from '../../platform/http.js';
import { RUNTIME_VERSION } from '../version.js';
import { createSaveBridge } from './save-bridge.js';

import type {RingtoneResource} from '../../platform/j2me';

function mountRingtones(resources: RingtoneResource[] = []) {
  return resources.map(({name, size, url}) => ({
    name, size, async load() {
      const response = await fetch(url);
      if (!response.ok) throw Error('无法读取铃声');
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (bytes.length !== size) throw Error('铃声文件不完整');
      return bytes;
    },
  }));
}

let vm: VM, timer: ReturnType<typeof setInterval>, persistence: ReturnType<typeof createSaveBridge>, filePersistence: ReturnType<typeof createSaveBridge>, pausedAt=0;
const send=(type: string,payload: object = {})=>postMessage({type,...payload});
function fail(error: any){clearInterval(timer);if(vm)vm.stopped=true;send('error',{message:error.message||String(error)});}
self.onmessage=async({data})=>{
  try{
    if(data.type==='load'){
      clearInterval(timer);
      await workerFontFaces((self as unknown as DedicatedWorkerGlobalScope).fonts,data.fontFaces);
      const jar=await readJar(data.bytes), measure=new OffscreenCanvas(1,1).getContext('2d')!;
      if(data.jad)Object.assign(jar.properties,parseManifest(data.jad));
      persistence=createSaveBridge((payload: any)=>send('store',payload));
      filePersistence=createSaveBridge(({requestId,stores}: {requestId: any; stores: any})=>send('files',{requestId,files:stores}));
      vm=new VM(jar,{
        sharedCard:data.sharedCardId?{
          open:async()=>(await import('../../platform/handset/java-card')).openJavaCard(data.sharedCardId),
          write:async(...args:Parameters<typeof import('../../platform/handset/java-card').persistJavaCard>)=>
            (await import('../../platform/handset/java-card')).persistJavaCard(...args),
        }:undefined,
        http:(request: any)=>browserHttp(request,data.httpBridge??null),
        viewport:(viewport: unknown)=>send('viewport',{viewport}),
        rendersLCDUI:true,
        ui:(ui: unknown)=>send('ui',{ui}),
        frame:(commands: any[])=>send('frame',{commands}),
        commands:(commands: any[])=>send('commands',{commands}),
        image:(id: number,payload: unknown)=>send('image',{id,payload}),
        audio:(payload: any)=>send('audio',{audio:payload}),
        createCanvas:(w: number,h: number)=>new OffscreenCanvas(w,h),
        decodeImage:(bytes: Uint8Array<ArrayBuffer>)=>createImageBitmap(new Blob([bytes])),
        store:(stores: any)=>persistence.write(stores),
        files:(files: any)=>filePersistence.write(files),
        log:(message: string)=>send('log',{message}),
        measureText:(font: any,text: string)=>{measure.font=font;return measure.measureText(text).width;},
        exited:(details: any)=>{clearInterval(timer);send('exited',details);}
      });
      installLibrary(vm);installMIDP(vm,{width:data.width,height:data.height,stores:data.stores||{},files:data.files||{},profile:data.profile,ringtones:mountRingtones(data.ringtones)});
      const entry=jar.midlets.find(m=>m.entry===data.midlet)||jar.midlets[0];
      vm.launch(entry.entry);
      send('ready',{title:jar.properties['nokia-midlet-'+(jar.midlets.indexOf(entry)+1)+'-zh-cn']||entry.name,midlets:jar.midlets,version:RUNTIME_VERSION});
      timer=setInterval(()=>{try{vm.tick(Date.now(),30000);vm.paint();}catch(e){fail(e);}},16);
    }else if(data.type==='storeResult')persistence?.acknowledge(data);
    else if(data.type==='filesResult')filePersistence?.acknowledge(data);
    else if(data.type==='audioStatus')vm?.audioStatus?.(data.status);
    else if(data.type==='uiInput')vm?.uiInput(data.input);
    else if(data.type==='input')vm?.input(data.key,data.pressed);
    else if(data.type==='command')vm?.command(data.index);
    else if(data.type==='pointer')vm?.pointer(data.name,data.x,data.y);
    else if(data.type==='pause'){if(vm&&!vm.paused){vm.paused=true;pausedAt=Date.now();vm.keys.clear();vm.keyLatch=0;}}
    else if(data.type==='resume'){if(vm?.paused){const delta=Date.now()-pausedAt;for(const t of vm.threads)if(t.wakeAt)t.wakeAt+=delta;for(const p of vm.mediaPlayers?.values()||[])p.startedAt+=delta;for(const timer of vm.timers||[])for(const task of timer.tasks)task.due+=delta;if(vm.screen?.dismissAt)vm.screen.dismissAt+=delta;vm.clock+=delta;vm.paused=false;}}
    else if(data.type==='stop'){clearInterval(timer);if(vm)vm.stopped=true;}
  }catch(e){fail(e);}
};
