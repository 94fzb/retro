/// <reference lib="webworker" />
import { NesMachine, NesRollbackError } from './machine.js';
import { NES_ENGINE } from './rom.js';
import {NesTileTrace} from './tiles';
const worker = self as unknown as DedicatedWorkerGlobalScope;
const period = 1000 / 60;
const maxLead = 12;
let machine: NesMachine, timer: ReturnType<typeof setTimeout>|undefined, running=false;
let deadline=0, scheduled=0, lastStart=0;
let pressPending=false;
let fastForward=false;
let trace: NesTileTrace | undefined;
function selectTiles(keys?: string[]) {
  return keys?.length ? new NesTileTrace(keys) : undefined;
}
function pause(){running=false;pressPending=false;clearTimeout(timer);machine?.release();}
function fail(error: any,requestId?: number){pause();worker.postMessage({type:'error',message:error.message||String(error),stack:error.stack,requestId});}
function rejectRequest(requestId:number,error:unknown){
  worker.postMessage({type:'requestError',requestId,message:error instanceof Error?error.message:String(error)});
}
function schedule(time:number){
  scheduled=time;
  timer=setTimeout(tick,Math.max(0,time-performance.now()));
}
function expeditePress(){
  // Move the pending tick, never add a tick per input. Keep a fixed 60 Hz
  // deadline and leave time for simultaneous buttons to arrive together.
  pressPending=true;
  const early=Math.max(lastStart+period/2,deadline-maxLead);
  if(early>=scheduled-1 || performance.now()>=scheduled-1)return;
  clearTimeout(timer);
  schedule(early);
}
function tick(){
  if(!running)return;
  lastStart=performance.now();
  try{
    // Advance both emulated frames but send only the latest picture to the host.
    if(fastForward){
      const {battery}=machine.step();
      if(battery)worker.postMessage({type:'battery',battery});
    }
    const {rgba,samples,battery,tiles}=machine.step(trace);
    const transfer: Transferable[] = [rgba.buffer];
    if (tiles) transfer.push(tiles.buffer);
    if (!fastForward) transfer.push(samples.buffer);
    worker.postMessage({type:'frame',rgba,...(tiles && {tiles,producedAt:performance.timeOrigin+performance.now()}),...(!fastForward && {samples})},transfer);
    if(battery)worker.postMessage({type:'battery',battery});
    deadline+=period;
    const now=performance.now();
    if(now-deadline>period)deadline=now;
    // Games often read input during VBlank and show it one frame later.
    // Share the same lead budget with that frame, then repay it gradually.
    const interval=pressPending ? period*0.75 : period+1.5;
    pressPending=false;
    schedule(Math.max(deadline-maxLead,Math.min(deadline,lastStart+interval)));
  }catch(error){fail(error);}
}
function resume(){if(!machine||running)return;running=true;deadline=performance.now();tick();}
worker.onmessage=({data})=>{
  try{
    switch(data.type){
      case 'load':
        pause();fastForward=false;
        trace=selectTiles(data.keys);
        machine=new NesMachine(data.bytes,data.battery);
        worker.postMessage({type:'ready',info:machine.info,engine:NES_ENGINE});
        resume();break;
      case 'tiles':trace=selectTiles(data.keys);break;
      case 'fastForward':fastForward=data.enabled===true;break;
      case 'pause':pause();break;
      case 'resume':resume();break;
      case 'input':
        if(running){
          machine.input(data.key,data.pressed);
          if(data.pressed&&!fastForward)expeditePress();
        }
        break;
      case 'snapshot':{
        // Restore releases controller inputs. Capturing a save need not interrupt a held key.
        try{worker.postMessage({type:'result',requestId:data.requestId,snapshot:machine.snapshot()});}
        catch(error){rejectRequest(data.requestId,error);}
        break;
      }
      case 'restore':{
        try{machine.restore(data.snapshot);}
        catch(error){
          if(error instanceof NesRollbackError)throw error;
          rejectRequest(data.requestId,error);
          break;
        }
        const rgba=machine.frame();worker.postMessage({type:'restoredFrame',rgba},[rgba.buffer]);
        const battery=machine.batteryChange();if(battery)worker.postMessage({type:'battery',battery});
        worker.postMessage({type:'result',requestId:data.requestId});break;
      }
    }
  }catch(error){fail(error,data.requestId);}
};
