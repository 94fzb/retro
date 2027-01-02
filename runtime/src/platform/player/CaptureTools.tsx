import {useLayoutEffect,useRef,useState,type ReactNode,type RefObject} from 'react';
import {focusScreen} from '../handset/playerFocus';
import {capturePlayerPng,recordPlayerVideo,type PlayerCaptureLayers} from './capture';
import {downloadBlob} from './download';
import './capture.css';

export interface CaptureButtonProps {
  action:'screenshot'|'record'|'stop';
  children:ReactNode;
  title:string;
  onClick:()=>void;
  disabled?:boolean;
}

export interface CaptureToolsProps {
  canvas:RefObject<HTMLCanvasElement|null>;
  /** Optional per-frame layers for a custom host layout. Canvas retains focus. */
  layers?:()=>PlayerCaptureLayers|null;
  name:string;
  paused?:boolean;
  canCapture?:boolean;
  canRecord?:boolean;
  renderButton?:(props:CaptureButtonProps)=>ReactNode;
}

const unavailable='当前画面无法导出';
const clock=(n:number)=>String(n).padStart(2,'0');
const button=({action,...props}:CaptureButtonProps)=><button type="button" data-capture={action} {...props}/>;

export function CaptureTools({canvas,layers,name,paused=false,canCapture=true,canRecord=true,renderButton=button}:CaptureToolsProps){
  const recording=useRef<ReturnType<typeof recordPlayerVideo>|null>(null);
  const currentLayers=useRef(layers);
  useLayoutEffect(()=>{currentLayers.current=layers;},[layers]);
  const source=()=>layers?()=>currentLayers.current?.()??null:canvas.current;
  const [elapsed,setElapsed]=useState<number|null>(null);
  const [notice,setNotice]=useState('');
  const supported=typeof MediaRecorder!=='undefined'&&typeof HTMLCanvasElement!=='undefined'&&
    typeof HTMLCanvasElement.prototype.captureStream==='function';
  useLayoutEffect(()=>()=>{recording.current?.stop();},[]);
  useLayoutEffect(()=>{if(paused||!canRecord)recording.current?.stop();},[paused,canRecord]);
  function focus(){
    if(!paused)focusScreen(canvas.current);
  }
  function screenshot(){
    if(!canCapture)return;
    setNotice('');
    const frame=source();
    if(!frame){setNotice(unavailable);return;}
    void capturePlayerPng(frame).then(blob=>downloadBlob(blob,name,'png')).catch(()=>setNotice(unavailable));
    focus();
  }
  function toggle(){
    setNotice('');
    const frame=source();
    if(recording.current)recording.current.stop();
    else if(frame){
      try{
        const session=recording.current=recordPlayerVideo(frame,setElapsed);
        setElapsed(0);
        void session.done.then(({blob,extension,notice})=>{
          downloadBlob(blob,name,extension);
          setNotice(notice);
        }).catch(()=>setNotice('未录到画面，请重试')).finally(()=>{
          recording.current=null;
          setElapsed(null);
        });
      }catch(error){
        setNotice(error instanceof Error&&error.message===unavailable?unavailable:'当前浏览器无法录制');
      }
    }
    focus();
  }
  return <div className="capture-tools" role="group" aria-label="画面导出"
    onMouseDown={event=>{if(document.activeElement?.matches('.lcd-ime'))event.preventDefault();}}>
    {renderButton({action:'screenshot',onClick:screenshot,disabled:!canCapture,
      title:canCapture?'下载 PNG 截图':'应用显示画面后可截图',children:'截图'})}
    {canRecord&&(elapsed===null
      ? renderButton({action:'record',disabled:!supported||paused,onClick:toggle,
          title:supported?'录制无声画面，最多 3 分钟或 32 MiB':'当前浏览器无法录制',children:supported?'静音录制':'录制不可用'})
      : renderButton({action:'stop',onClick:toggle,title:'停止并下载',
          children:'停止 '+clock(Math.floor(elapsed/60))+':'+clock(elapsed%60)}))}
    {notice&&<span role="status">{notice}</span>}
  </div>;
}
