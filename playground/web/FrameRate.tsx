import {useEffect,useState,type RefObject} from 'react';

export function FrameRate({listener,paused}:{listener:RefObject<(() => void) | null>;paused:boolean}) {
  const [fps,setFps]=useState<number|null>(null);
  useEffect(()=>{
    setFps(null);
    if(paused)return;
    let started=performance.now(), frames=0, pending=0;
    function reset(){
      cancelAnimationFrame(pending);
      pending=0;
      frames=0;
      started=performance.now();
      setFps(null);
    }
    // Several canvas updates before the same display refresh count as one frame.
    listener.current=()=>{
      if(!pending&&!document.hidden){
        pending=requestAnimationFrame(()=>{pending=0;frames++;});
      }
    };
    const timer=window.setInterval(()=>{
      if(document.hidden)return;
      const now=performance.now();
      setFps(Math.round(frames*1000/(now-started)));
      frames=0;
      started=now;
    },1000);
    document.addEventListener('visibilitychange',reset);
    return ()=>{
      listener.current=null;
      window.clearInterval(timer);
      cancelAnimationFrame(pending);
      document.removeEventListener('visibilitychange',reset);
    };
  },[listener,paused]);
  return <small className="game-fps" title="每秒有游戏画布重绘的显示帧数">{paused?0:fps??'—'} FPS</small>;
}
