import type {LaunchReport} from '../core/symbian/process';
import {createCanvasLcd} from './handset/lcd';

type Frame=NonNullable<LaunchReport['frame']>;

export function createSymbianLcd(canvas:HTMLCanvasElement){
  const present=createCanvasLcd(canvas);
  return ({width,height,rgba}:Frame)=>{
    const pixels=rgba.buffer instanceof ArrayBuffer
      ?new Uint8ClampedArray(rgba.buffer,rgba.byteOffset,rgba.byteLength)
      :new Uint8ClampedArray(rgba);
    present({width,height,pixels});
  };
}

// DrawNow can publish a real startup picture before the application starts
// processing input. Keep it on the LCD while Avkon clears its backing window.
export function liveSymbianLcd(canvas:HTMLCanvasElement,signal:AbortSignal,
                               stage:(phase:'startup'|'running')=>void,showBlank=false){
  const present=createSymbianLcd(canvas);
  let last:Frame|undefined;
  return {
    get last(){return last;},
    onStartupFrame(frame:Frame){
      if(signal.aborted||last)return false;
      showBlank=false;
      present(frame);
      stage('startup');
      return true;
    },
    onFrame(frame:Frame){
      if(signal.aborted||!last&&!showBlank&&frame.rgba.every(value=>value===255))return false;
      present(frame);
      if(!last)stage('running');
      last=frame;
      return true;
    },
  };
}
