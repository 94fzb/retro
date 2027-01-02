import {useEffect,useState,type RefObject} from 'react';
import type {runSymbianOnCanvas,LaunchReport} from '../../symbian';
import type {SymbianPackage,SymbianSession} from './SymbianPackage';
import type {useSymbianInput} from '../handset/useSymbianInput';
import {focusScreen} from '../handset/playerFocus';
import {usePlayerSession} from './PlayerSession';

interface PlaybackOptions {
  canvas:RefObject<HTMLCanvasElement|null>;
  app:SymbianSession;
  input:ReturnType<typeof useSymbianInput>;
  runSymbianOnCanvas:typeof runSymbianOnCanvas;
  load?:(signal:AbortSignal)=>Promise<SymbianPackage>;
  initialId?:string;
}

/** One instance per installer. The host may load a verified demo or supply
 * an inspected package. Editing, permissions and cancellation are identical. */
export function useSymbianPlayback({canvas,app,input,runSymbianOnCanvas,load,initialId}:PlaybackOptions){
  const run=usePlayerSession();
  const [softwareId,setSoftwareId]=useState<string|undefined>(initialId);
  const [status,setStatus]=useState('等待启动');
  const [error,setError]=useState('');
  const [errorStack,setErrorStack]=useState<string>();
  const [phase,setPhase]=useState<'idle'|'loading'|'startup'|'running'>('idle');
  const active=phase==='running',loading=phase==='loading'||phase==='startup',playing=active||loading;
  const lit=active||phase==='startup';
  const state=app.inspecting?'正在读取安装包…':!active?status:input.paused?'已暂停':app.networkStatus.summary;
  function stop(text:string,result?:LaunchReport){
    run.stop();
    app.finish(result);
    setPhase('idle');
    setStatus(text);
  }

  async function start(){
    if(loading||app.inspecting||!app.pkg?.exe&&!load)return;
    if(run.active)stop('正在重启…');
    setError('');setErrorStack(undefined);
    setStatus('正在加载安装包…');
    setPhase('loading');
    const {signal,metrics}=run.start();
    const access=app.beginRun(signal,metrics);
    try{
      const pkg=app.pkg??await load!(signal);
      if(signal.aborted)return;
      if(!app.pkg)app.setPkg(pkg);
      setStatus('正在启动…');
      metrics.loaded();
      const result=await runSymbianOnCanvas(pkg.file,pkg.exe,signal,canvas.current!,{
        binding:input.binding,selectedOptions:app.options,...access,metrics,
        onStage:setPhase,
        onStartupProgress(instructions){
          const {activeMs,loadedMs}=metrics.getSnapshot();
          if(!signal.aborted&&activeMs-(loadedMs??0)>=4000)
            setStatus('正在启动 · 已执行 '+Math.floor(instructions/10000)+' 万条指令');
        },
        onSoftwareId:setSoftwareId,
        onMemory:memory=>{if(!signal.aborted)app.setMemory(memory);},
      });
      if(signal.aborted)return;
      const success=result.exitCode===0;
      stop(success?(result.savedFiles===undefined?'已退出':'已退出 · 已保存到本机'):'运行中断',
        result);
      if(!success)setError(result.reason??'程序未正常退出，可在调试窗口查看记录。');
    }catch(e){
      if(signal.aborted)return;
      metrics.finish('failed');
      stop('运行失败');
      if(e instanceof Error)setErrorStack(e.stack);
      setError(e instanceof Error?e.message:String(e));
    }
  }

  useEffect(()=>{
    if(active)focusScreen(canvas.current);
  },[active]);

  return {softwareId,status,error,errorStack,setError,phase,active,loading,playing,lit,state,start,stop,started:()=>run.active};
}
