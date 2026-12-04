/// <reference lib="webworker" />
import { NesMachine } from './machine.js';
import { NES_ENGINE } from './rom.js';
const worker = self as unknown as DedicatedWorkerGlobalScope;
let machine: NesMachine, timer: ReturnType<typeof setInterval>|undefined, running=false, next=0;
function pause(){running=false;clearTimeout(timer);machine?.release();}
function fail(error: any,requestId?: number){pause();worker.postMessage({type:'error',message:error.message||String(error),requestId});}
function tick(){
  if(!running)return;
  try{
    const {rgba,samples,battery}=machine.step();
    worker.postMessage({type:'frame',rgba,samples},[rgba.buffer,samples.buffer]);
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
      case 'load':pause();machine=new NesMachine(data.bytes,data.battery);worker.postMessage({type:'ready',info:machine.info,engine:NES_ENGINE});resume();break;
      case 'pause':pause();break;
      case 'resume':resume();break;
      case 'input':if(!data.pressed||running)machine?.input(data.key,data.pressed);break;
      case 'snapshot':machine.release();worker.postMessage({type:'result',requestId:data.requestId,snapshot:machine.snapshot()});break;
      case 'restore':{
        machine.restore(data.snapshot);
        const rgba=machine.frame(machine.nes.ppu.buffer);worker.postMessage({type:'restoredFrame',rgba},[rgba.buffer]);
        const battery=machine.batteryChange();if(battery)worker.postMessage({type:'battery',battery});
        worker.postMessage({type:'result',requestId:data.requestId});break;
      }
    }
  }catch(error){fail(error,data.requestId);}
};
