import {systemClock} from '../core/handset/clock';
import type {HandsetDevices,LcdFrame} from '../core/handset/devices';
import {createMachine} from '../core/rm303/machine';
import {boardFor} from '../core/s40/boards';
import {loadFirmware,mapFlash} from '../core/s40/firmware';
import type {SessionMetrics} from './player/session-metrics';

export interface FirmwareControls {
  key?(key:string,down:boolean):void;
  touch?(name:string,x:number,y:number):void;
}
export interface FirmwareNetwork {
  operator:string;
  registration:number|undefined;
  strength:number|undefined;
}
export interface FirmwareHost {
  signal:AbortSignal;
  devices:HandsetDevices;
  metrics?:SessionMetrics;
  network(state:FirmwareNetwork):void;
  status(message:string):void;
  frame(frame:LcdFrame):void;
  controls(value:FirmwareControls):void;
  events(messages:string[]):void;
}

/** Run an RM-303 image until it stops or the caller aborts. The session owns
 * its Flash connection. The caller retains ownership of the supplied devices. */
export async function runFirmware(files:readonly File[],host:FirmwareHost):Promise<void>{
  const {signal}=host;
  try{
    signal.throwIfAborted();
    const response=await fetch(boardFor('RM-303').wasm,{signal});
    if(!response.ok)throw Error('无法加载 ARM 内核');
    const wasm=await response.arrayBuffer();
    signal.throwIfAborted();
    const parts=await Promise.all(files.map(async file=>[file.name,new Uint8Array(await file.arrayBuffer())] as const));
    signal.throwIfAborted();
    const image=loadFirmware(new Map(parts));
    const board=boardFor(image.model);
    const machine=await createMachine(mapFlash(image,board),wasm,{
      loader:true,unavailableBootQuery:true,mdiPeer:true,virtualPa:true,retainFlash:true,
      browserClock:true,devices:host.devices,storageWarning:message=>{if(!signal.aborted)host.events([message]);},
    });
    await driveFirmware(machine,image.model+' · '+image.version,host);
  }catch(error){
    if(!signal.aborted)host.metrics?.finish('failed');
    throw error;
  }
}

type Machine=Awaited<ReturnType<typeof createMachine>>;
type Contact={scans:number|undefined;deadline:number};

// Keep a contact until the keypad column has been scanned. Dedicated keys
// have no scan counter and use a short hold in emulated time instead.
function firmwareInput(){
  const edges:{key:string;down:boolean}[]=[];
  const pending=new Map<string,Contact>();
  let lastRelease:(Contact & {key:string})|undefined;
  let closed=false;
  return {
    key(key:string,down:boolean){if(!closed)edges.push({key,down});},
    close(){closed=true;edges.length=0;pending.clear();},
    advance(machine:Machine){
      const held=(key:string,contact:Contact)=>machine.elapsedMs<contact.deadline &&
        (contact.scans===undefined||machine.keyScans(key)===contact.scans);
      while(edges.length){
        const {key,down}=edges[0],contact=pending.get(key);
        if(down&&lastRelease&&held(lastRelease.key,lastRelease))break;
        if(!down&&contact&&held(key,contact))break;
        edges.shift();
        machine.setKey(key,down);
        const scans=machine.keyScans(key);
        if(down)pending.set(key,{scans,deadline:machine.elapsedMs+(scans===undefined?100:400)});
        else {pending.delete(key);lastRelease={key,scans,deadline:machine.elapsedMs+60};}
      }
    },
  };
}

/** @internal */
export async function driveFirmware(machine:Machine,release:string,host:FirmwareHost){
  const {signal,metrics}=host;
  const flush=()=>machine.flushFlash();
  const input=firmwareInput();
  let channel:MessageChannel|undefined,timer:ReturnType<typeof setTimeout>|undefined;
  let resume:(()=>void)|undefined;
  let outcome:'exited'|'failed'|undefined;
  const wake=()=>{resume?.();resume=undefined;};
  try{
    // Machine creation can finish after the user has already left the page.
    if(signal.aborted)return;
    channel=new MessageChannel();
    const {port1,port2}=channel;
    port1.onmessage=wake;
    signal.addEventListener('abort',wake,{once:true});
    window.addEventListener('pagehide',flush);
    host.controls({key:input.key});
    if(signal.aborted)return;
    metrics?.ready();
    let nextYield=0,lastPaint=0,lastSync=0,civilDay:number|undefined;
    let nextNetworkQuery=5000,lastNetwork:FirmwareNetwork|undefined;
    let lastReport=0;
    while(!signal.aborted){
      const now=systemClock.monotonicMs();
      const ahead=machine.clockLeadMs;
      if(now>=nextYield||ahead>=4){
        // Yield to input and paint without nested timer delays. Cancellation
        // also wakes this wait while background timers are being throttled.
        await new Promise<void>(resolve=>{
          resume=resolve;
          if(ahead>=4||document.hidden)timer=setTimeout(wake,ahead);
          else port2.postMessage(0);
        });
        if(signal.aborted)break;
        nextYield=systemClock.monotonicMs()+8;
        const wall=systemClock.wallMs(),day=Math.floor((wall/60000-new Date(wall).getTimezoneOffset())/1440);
        if(machine.elapsedMs>=5500&&(civilDay===undefined||day<civilDay||day-civilDay>=256||
          (!machine.clockConfirmed&&Math.abs(wall-lastSync)>=2000))){
          if(machine.syncClock()){lastSync=wall;civilDay=day;}
        }else if(civilDay!==undefined)civilDay=day;
      }
      if(machine.elapsedMs>=nextNetworkQuery){
        machine.queryNetworkRegistration();
        nextNetworkQuery=machine.elapsedMs+5000;
      }
      input.advance(machine);
      const state=await machine.runSlice(150000);
      if(signal.aborted)break;
      const lcd=machine.display();
      if(lcd.written!==lastPaint){
        host.frame({width:lcd.width,height:lcd.height,pixels:lcd.rgba});
        if(signal.aborted)break;
        metrics?.paint();
        if(!lastPaint)metrics?.interactive();
        lastPaint=lcd.written;
      }
      const registration=machine.networkRegistration,strength=machine.signalStrengthPercent;
      if(!lastNetwork||lastNetwork.registration!==registration||lastNetwork.strength!==strength){
        lastNetwork={operator:host.devices.sim.operatorName,registration,strength};
        host.network(lastNetwork);
        if(signal.aborted)break;
      }
      if(now>=lastReport||state.reason!=='budget')metrics?.progress({instructions:state.fetched,batterySource:host.devices.battery?.read().source});
      if(now>=lastReport){
        host.status(release+' · '+(lastPaint?'LCD 已输出':'正在开机'));
        if(signal.aborted)break;
        host.events(['已执行 '+state.fetched.toLocaleString()+' 条指令','原厂 LCD 写入 '+lastPaint.toLocaleString()+' 个像素']);
        lastReport=now+1000;
      }
      if(state.reason!=='budget'){
        if(!signal.aborted)host.status('固件停止 · '+state.reason);
        outcome=state.reason==='power-off'?'exited':'failed';
        break;
      }
    }
  }finally{
    input.close();
    clearTimeout(timer);
    signal.removeEventListener('abort',wake);
    channel?.port1.close();
    channel?.port2.close();
    window.removeEventListener('pagehide',flush);
    machine.closeFlash();
  }
  if(outcome&&!signal.aborted)metrics?.finish(outcome);
}
