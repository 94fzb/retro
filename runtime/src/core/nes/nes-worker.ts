/// <reference lib="webworker" />
import { NesMachine, NesRollbackError } from './machine.js';
import { NES_ENGINE } from './rom.js';
import {NesTileTrace} from './tiles';
const worker = self as unknown as DedicatedWorkerGlobalScope;
let machine: NesMachine, timer: ReturnType<typeof setInterval>|undefined, running=false, next=0;
let fastForward=false;
let trace: NesTileTrace | undefined;
function selectTiles(keys?: string[], layered?: boolean) {
  return keys?.length ? new NesTileTrace(keys, undefined, layered === true) : undefined;
}
function pause(){running=false;clearTimeout(timer);machine?.release();}
function fail(error: any,requestId?: number){pause();worker.postMessage({type:'error',message:error.message||String(error),requestId});}
function rejectRequest(requestId:number,error:unknown){
  worker.postMessage({type:'requestError',requestId,message:error instanceof Error?error.message:String(error)});
}
function tick(){
  if(!running)return;
  try{
    // Advance both emulated frames but send only the latest picture to the host.
    if(fastForward){
      const {battery}=machine.step();
      if(battery)worker.postMessage({type:'battery',battery});
    }
    const {rgba,samples,battery,tiles}=machine.step(trace);
    const transfer: Transferable[] = [rgba.buffer];
    const layers = tiles && trace?.layers?.data;
    if (layers) transfer.push(layers.buffer);
    if (tiles) transfer.push(tiles.buffer);
    if (!fastForward) transfer.push(samples.buffer);
    worker.postMessage({type:'frame',rgba,...(tiles && {tiles}),...(layers && {layers}),...(!fastForward && {samples})},transfer);
    if(battery)worker.postMessage({type:'battery',battery});
    next+=1000/60;
    if(performance.now()-next>100)next=performance.now();
    timer=setTimeout(tick,Math.max(0,next-performance.now()));
  }catch(error){fail(error);}
}
function resume(){if(!machine||running)return;running=true;next=performance.now();tick();}
worker.onmessage=({data})=>{
  try{
    switch(data.type){
      case 'load':
        pause();fastForward=false;
        trace=selectTiles(data.keys,data.layered);
        machine=new NesMachine(data.bytes,data.battery);
        worker.postMessage({type:'ready',info:machine.info,engine:NES_ENGINE});
        resume();break;
      case 'tiles':trace=selectTiles(data.keys,data.layered);break;
      case 'fastForward':fastForward=data.enabled===true;break;
      case 'pause':pause();break;
      case 'resume':resume();break;
      case 'input':if(!data.pressed||running)machine?.input(data.key,data.pressed);break;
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
