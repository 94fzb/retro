import {isRm303Standby, boardFor, loadFirmware, mapFlash, createRm303Machine} from 'retro-software-runtime/firmware';
import type {HandsetDevices,LcdFrame} from 'retro-software-runtime';

export interface FirmwareControls {
  key?(key:string,down:boolean):void;
  touch?(name:string,x:number,y:number):void;
}
export interface FirmwareNetwork {
  operator:string;
  registration:number|undefined;
  strength:number|undefined;
  standby:boolean;
}
interface FirmwareHost {
  network(state:FirmwareNetwork):void;
  signal:AbortSignal; devices:HandsetDevices;
  status(message:string):void; frame(frame:LcdFrame):void; controls(value:FirmwareControls):void;
  events(messages:string[]):void;
}
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
const softKeys:Record<string,string>={F1:'SoftLeft',F2:'SoftRight',F3:'Call',F4:'EndCall',MediaTrackPrevious:'Previous',MediaPlayPause:'PlayPause',MediaTrackNext:'Next',AudioVolumeUp:'VolumeUp',AudioVolumeDown:'VolumeDown'};

export async function runFirmware(files:File[],host:FirmwareHost) {
  const response=await fetch(boardFor('RM-303').wasm,{signal:host.signal});
  if(!response.ok)throw Error('无法加载 ARM 内核');
  const wasm=await response.arrayBuffer();
  const parts=await Promise.all(files.map(async file=>[file.name,new Uint8Array(await file.arrayBuffer())] as const));
  const image=loadFirmware(new Map(parts));
  const board=boardFor(image.model);
  host.signal.throwIfAborted();
  const machine=await createRm303Machine(mapFlash(image,board),wasm,{
    loader:true,unavailableBootQuery:true,mdiPeer:true,virtualPa:true,retainFlash:true,
    browserClock:true,devices:host.devices,storageWarning:message=>host.events([message]),
  });
  const flush=()=>machine.flushFlash();
  const edges:{key:string;down:boolean}[]=[];
  const pending=new Map<string,{scans:number|undefined;deadline:number}>();
  let lastRelease: {key:string;scans:number|undefined;deadline:number}|undefined;
  const held=(key:string,contact:{scans:number|undefined;deadline:number})=>machine.elapsedMs<contact.deadline &&
    (contact.scans===undefined || machine.keyScans(key)===contact.scans);
  function advanceKeys() {
    while(edges.length) {
      const {key,down}=edges[0], contact=pending.get(key);
      if(down && lastRelease && held(lastRelease.key,lastRelease)) break;
      if(!down && contact && held(key,contact)) break;
      edges.shift(); machine.setKey(key,down);
      const scans=machine.keyScans(key);
      if(down)pending.set(key,{scans,deadline:machine.elapsedMs+(scans===undefined?100:400)});
      else {pending.delete(key);lastRelease={key,scans,deadline:machine.elapsedMs+60};}
    }
  }
  try {
    host.controls({key:(key,down)=>edges.push({key:softKeys[key]??key,down})});
    window.addEventListener('pagehide',flush);
    let nextYield=0,lastPaint=0,lastSync=0,civilDay:number|undefined;
    let nextNetworkQuery=5000, standby=false, lastNetwork:FirmwareNetwork|undefined;
    let epoch=performance.now()-machine.elapsedMs, lastReport=0;
    while(!host.signal.aborted) {
      const now=performance.now();
      epoch=Math.max(epoch,now-machine.elapsedMs-16);
      const ahead=epoch+machine.elapsedMs-now;
      if(now>=nextYield||ahead>=8) {
        await sleep(Math.max(0,ahead));
        if(host.signal.aborted)break;
        nextYield=performance.now()+8;
        const wall=Date.now(),day=Math.floor((wall/60000-new Date(wall).getTimezoneOffset())/1440);
        if(machine.elapsedMs>=5500 && (civilDay===undefined || day<civilDay || day-civilDay>=256 ||
          (!machine.clockConfirmed && Math.abs(wall-lastSync)>=2000))) {
          if(machine.syncClock()){lastSync=wall;civilDay=day;}
        } else if(civilDay!==undefined)civilDay=day;
      }
      if(machine.elapsedMs>=nextNetworkQuery){
        machine.queryNetworkRegistration();
        nextNetworkQuery=machine.elapsedMs+5000;
      }
      advanceKeys();
      const state=await machine.runSlice(150000);
      const lcd=machine.display();
      if(lcd.written!==lastPaint){
        standby=isRm303Standby(lcd.rgba);
        host.frame({width:lcd.width,height:lcd.height,pixels:lcd.rgba});
        lastPaint=lcd.written;
      }
      const registration=machine.networkRegistration, strength=machine.signalStrengthPercent;
      if(!lastNetwork||lastNetwork.standby!==standby||lastNetwork.registration!==registration||lastNetwork.strength!==strength){
        lastNetwork={operator:host.devices.sim.operatorName,standby,registration,strength};
        host.network(lastNetwork);
      }
      if(now>=lastReport){
        host.status(image.model+' · '+image.version+' · '+(lastPaint?'LCD 已输出':'正在开机'));
        host.events(['已执行 '+state.fetched.toLocaleString()+' 条指令','原厂 LCD 写入 '+lastPaint.toLocaleString()+' 个像素']);
        lastReport=now+1000;
      }
      if(state.reason!=='budget'){host.status('固件停止 · '+state.reason);break;}
    }
  } finally {window.removeEventListener('pagehide',flush);machine.closeFlash();}
}
