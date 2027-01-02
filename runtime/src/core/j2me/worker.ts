import {systemClock} from '../handset/clock';
import {simulatedBattery,type BatteryState} from '../handset/devices';
import {createVibrationBridge} from '../handset/vibration';
import {getPackageInfo} from '../package-info';
import {turnDelay} from './turn-delay.js';
import {createTextCanvas} from '../handset/font';
import {decodeHandsetImage} from '../handset/image.js';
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

let runTurn: (() => void) | undefined;
let vm: VM, timer: ReturnType<typeof setTimeout>, persistence: ReturnType<typeof createSaveBridge>, filePersistence: ReturnType<typeof createSaveBridge>, pausedAt=0;
const send=(type: string,payload: object = {})=>postMessage({type,...payload});
const vibration=createVibrationBridge(send);
let battery:BatteryState=simulatedBattery;
let reportProgress:(()=>void)|undefined;
// Only interrupt an idle poll. Do not reschedule animation frames, VM
// timeslices, sleeps, or timers. The next tick still reads wall time.
let idleInput=false;
function wakeOnInput(){
  if(!idleInput||!runTurn||!vm||vm.paused||vm.stopped||!vm.events.length)return;
  idleInput=false;
  clearTimeout(timer);
  timer=setTimeout(runTurn,0);
}
function stop(){idleInput=false;clearTimeout(timer);vibration.cancel();reportProgress?.();reportProgress=undefined;if(vm){vm.stopped=true;vm.closeNetwork?.();}}
function fail(error: any){stop();send('error',{message:error.message||String(error),stack:error.stack});}
self.onmessage=async({data})=>{
  try{
    if(data.type==='load'){
      stop();
      battery=data.battery??simulatedBattery;
      const http=data.httpBridge?(request:Parameters<typeof browserHttp>[0])=>browserHttp(request,data.httpBridge):undefined;
      const jar=await readJar(data.bytes), measure=createTextCanvas(1,1,data.language).getContext('2d')!;
      if(data.jad)Object.assign(jar.properties,parseManifest(data.jad));
      persistence=createSaveBridge((payload: any)=>send('store',payload));
      filePersistence=createSaveBridge(({requestId,stores}: {requestId: any; stores: any})=>send('files',{requestId,files:stores}));
      vm=new VM(jar,{
        battery:{read:()=>battery},
        vibrate:data.vibration===true?vibration.vibrate:undefined,
        m3gHD:data.m3gHD,m3gTextures:data.m3gTextures,
        sharedCard:data.sharedCardId?{
          open:async()=>{
            const card=await (await import('../../platform/handset/java-card')).openJavaCard(data.sharedCardId);
            if(data.reportProgress)send('progress',{progress:{cardMountBytes:card.allocatedBytes}});
            return card;
          },
          write:async(...args:Parameters<typeof import('../../platform/handset/java-card').persistJavaCard>)=>
            (await import('../../platform/handset/java-card')).persistJavaCard(...args),
        }:undefined,
        http,httpSocket:http,
        viewport:(viewport: unknown)=>send('viewport',{viewport}),
        rendersLCDUI:true,
        ui:(ui: unknown)=>send('ui',{ui}),
        frame:(commands: any[])=>{
          // Only transfer private MIDP snapshots. 3D surfaces may be reused.
          const transfer:ArrayBuffer[]=[];
          for(const c of commands){
            if(c.midpSnapshot)transfer.push(c.args[0].buffer);
          }
          postMessage({type:'frame',commands},transfer);
        },
        commands:(commands: any[])=>send('commands',{commands}),
        image:(id: number,payload: unknown)=>send('image',{id,payload}),
        audio:(payload: any)=>send('audio',{audio:payload}),
        createCanvas:(w: number,h: number)=>createTextCanvas(w,h,data.language),
        decodeImage:decodeHandsetImage,
        store:(stores: any)=>persistence.write(stores),
        files:(files: any)=>filePersistence.write(files),
        log:(message: string)=>send('log',{message}),
        measureText:(font: any,text: string)=>{measure.font=font;return measure.measureText(text).width;},
        exited:(details: any)=>{stop();send('exited',details);}
      });
      if(data.reportProgress===true)reportProgress=()=>send('progress',{progress:{
        instructions:vm.instructions,allocatedBytes:vm.allocated,
      }});
      installLibrary(vm);installMIDP(vm,{autoResolution:data.autoResolution===true,width:data.width,height:data.height,stores:data.stores||{},files:data.files||{},profile:data.profile,ringtones:mountRingtones(data.ringtones)});
      const entry=jar.midlets.find(m=>m.entry===data.midlet)||jar.midlets[0];
      vm.launch(entry.entry);
      send('ready',{title:jar.properties['nokia-midlet-'+(jar.midlets.indexOf(entry)+1)+'-zh-cn']||entry.name,
        midlets:jar.midlets,version:RUNTIME_VERSION,...data.includePackageInfo&&{packageInfo:getPackageInfo(jar)}});
      // Leave time between turns for input, image decoding and other Worker messages.
      const targetMs = 6;
      let budget = 30_000;
      let nextReport=0;
      runTurn = () => {
        if (vm.paused || vm.stopped) return;
        try {
          idleInput=false;
          const start = systemClock.monotonicMs();
          const sliceExhausted = vm.tick(systemClock.wallMs(), budget);
          vm.paint();
          const elapsed = systemClock.monotonicMs() - start;
          if(reportProgress&&start>=nextReport){
            nextReport=start+1000;
            reportProgress();
          }
          if (elapsed > targetMs) {
            budget = Math.max(4_000, Math.floor(budget * targetMs / elapsed));
          } else if (sliceExhausted && elapsed < targetMs * .75) {
            budget = Math.min(240_000, Math.ceil(budget * 1.5));
          }
          if (vm.stopped) return;
          // Poll idle VMs for native completions. Wake sooner for pending paint,
          // unfinished bytecode or a Java thread whose sleep expires first.
          const now = systemClock.wallMs();
          const delay=turnDelay(vm,now,sliceExhausted);
          idleInput=delay===16 && elapsed<16 && !vm.eventThread && !vm.repaintRequested &&
            vm.threads.every(t=>t.nativeWait || t.waiting || t.wakeAt>now);
          timer = setTimeout(runTurn!, Math.max(1, Math.ceil(elapsed), delay));
        } catch (error) { fail(error); }
      };
      timer = setTimeout(runTurn, 0);
    }else if(data.type==='storeResult')persistence?.acknowledge(data);
    else if(data.type==='battery')battery=data.battery;
    else if(data.type==='vibrationResult')vibration.acknowledge(data);
    else if(data.type==='filesResult')filePersistence?.acknowledge(data);
    else if(data.type==='audioStatus')vm?.audioStatus?.(data.status);
    else if(data.type==='uiInput'){vm?.uiInput(data.input);wakeOnInput();}
    else if(data.type==='input'){vm?.input(data.key,data.pressed);wakeOnInput();}
    else if(data.type==='command'){vm?.command(data.index);wakeOnInput();}
    else if(data.type==='pointer'){vm?.pointer(data.name,data.x,data.y);wakeOnInput();}
    else if(data.type==='pause'){vibration.cancel();if(vm&&!vm.paused){clearTimeout(timer);vm.paused=true;pausedAt=systemClock.wallMs();vm.keys.clear();vm.keyLatch=0;}}
    else if(data.type==='resume'){if(vm?.paused){const delta=systemClock.wallMs()-pausedAt;for(const t of vm.threads)if(t.wakeAt)t.wakeAt+=delta;for(const p of vm.mediaPlayers?.values()||[])p.startedAt+=delta;for(const timer of vm.timers||[])for(const task of timer.tasks)task.due+=delta;if(vm.screen?.dismissAt)vm.screen.dismissAt+=delta;vm.clock+=delta;vm.paused=false;if(runTurn)timer=setTimeout(runTurn,0);}}
    else if(data.type==='m3gHD' && vm){vm.host.m3gHD=data.enabled;vm.host.m3gTextures=data.textures;}
    else if(data.type==='stop')stop();
  }catch(e){fail(e);}
};
