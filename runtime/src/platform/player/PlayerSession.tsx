import {useEffect,useState,useSyncExternalStore} from 'react';
import {createSessionController,type SessionMetrics} from './session-metrics';
import {createSoftwareController} from './software-controller';

export function useSoftwarePlayback(){
  const [controller]=useState(createSoftwareController);
  const state=useSyncExternalStore(controller.subscribe,controller.getSnapshot,controller.getSnapshot);
  useEffect(()=>()=>controller.stop(),[controller]);
  return {controller,state};
}

export function usePlayerSession(){
  const [controller]=useState(createSessionController);
  const [metrics,setMetrics]=useState<SessionMetrics>();
  useEffect(()=>controller.stop,[controller]);
  function start(){
    const run=controller.start();
    setMetrics(run.metrics);
    return run;
  }
  return {start,stop:controller.stop,get active(){return controller.active;},metrics};
}

export function FrameRate({metrics}:{metrics:SessionMetrics}){
  const {fps}=useSyncExternalStore(metrics.subscribe,metrics.getSnapshot,metrics.getSnapshot);
  return <small className="game-fps" title="每秒有画面更新的显示帧数，静止画面可为 0">{fps??'—'} FPS</small>;
}
