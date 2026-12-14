import {useLayoutEffect,useRef,useState,type RefObject} from 'react';
import {Button} from 'antd';
import {CameraOutlined,VideoCameraOutlined,StopOutlined} from '@ant-design/icons';
import './capture.css';

const limit=32*1024*1024;
const maxSeconds=180;
const unavailable='当前画面无法导出';

function save(blob:Blob,name:string,extension:string){
  const link=document.createElement('a');
  const title=name.replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').trim().slice(0,60)||'Retro';
  link.download=title+'-'+new Date().toISOString().replaceAll(':','-')+'.'+extension;
  link.href=URL.createObjectURL(blob);
  link.click();
  window.setTimeout(()=>URL.revokeObjectURL(link.href),10000);
}

// LCDUI replaces the game canvas for a form or adds a softkey bar beside it.
function paint(source:HTMLCanvasElement|null,output:HTMLCanvasElement,video=false){
  const device=source?.parentElement;
  if(!source||!device||device.querySelector('form'))return false;
  const lcd=device.querySelector<HTMLCanvasElement>('canvas.lcd-display:not([hidden])');
  const base=source.hidden?lcd:source;
  if(!base?.width||!base.height||!base.getClientRects().length)return false;
  const bar=lcd!==base&&lcd?.getClientRects().length?lcd:null;
  if(!output.width){
    const scale=video?Math.min(1,1280/Math.max(base.width,base.height)):1;
    const size=(value:number)=>video?Math.max(2,Math.round(value*scale/2)*2):value;
    output.width=size(base.width);
    output.height=size(base.height);
  }
  const ctx=output.getContext('2d',{alpha:false});
  if(!ctx)return false;
  const {width,height}=output;
  const split=bar?Math.min(height,Math.max(0,Math.round((bar.getBoundingClientRect().top-base.getBoundingClientRect().top)*height/device.getBoundingClientRect().height))):height;
  ctx.drawImage(base,0,0,width,split);
  if(bar)ctx.drawImage(bar,0,split,width,height-split);
  return true;
}

function record(source:HTMLCanvasElement,name:string,update:(seconds:number)=>void,done:(message:string)=>void){
  const output=document.createElement('canvas');
  output.width=0;
  if(!paint(source,output,true))throw Error(unavailable);
  const stream=output.captureStream(30);
  const release=()=>stream.getTracks().forEach(track=>track.stop());
  const parts:Blob[]=[];
  let size=0,reason='',timer:number;
  try{
    const mimeType=['video/webm;codecs=vp8','video/webm','video/mp4'].find(type=>MediaRecorder.isTypeSupported?.(type));
    const recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:1500000});
    const started=performance.now();
    function cleanup(){
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',finish);
    }
    function finish(){
      cleanup();
      if(recorder.state!=='inactive')recorder.stop();
      release();
    }
    function visibility(){if(document.hidden)finish();}
    recorder.ondataavailable=({data})=>{
      if(!data.size)return;
      size+=data.size;
      if(size<=limit)parts.push(data);
      if(size>=limit-1024*1024){reason='录制达到大小上限';finish();}
    };
    recorder.onerror=()=>{reason='浏览器中断了录制';finish();};
    recorder.onstop=()=>{
      cleanup();
      release();
      if(!parts.length){done('未录到画面，请重试');return;}
      const type=recorder.mimeType||parts[0].type;
      save(new Blob(parts,{type}),name,type.includes('mp4')?'mp4':'webm');
      done(reason);
    };
    recorder.start(500);
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',finish);
    let elapsed=0;
    timer=window.setInterval(()=>{
      const seconds=Math.floor((performance.now()-started)/1000);
      if(seconds>=maxSeconds){reason='已录满 3 分钟';finish();return;}
      if(elapsed!==seconds){elapsed=seconds;update(seconds);}
      if(!paint(source,output,true)){reason=unavailable;finish();}
    },1000/30);
    return finish;
  }catch(error){release();throw error;}
}

interface Props {
  canvas:RefObject<HTMLCanvasElement|null>;
  name:string;
  paused?:boolean;
}

export function CaptureTools({canvas,name,paused=false}:Props){
  const stop=useRef<(()=>void)|null>(null);
  const [elapsed,setElapsed]=useState<number|null>(null);
  const [notice,setNotice]=useState('');
  const supported=typeof MediaRecorder!=='undefined'&&typeof HTMLCanvasElement.prototype.captureStream==='function';
  const clock=(n:number)=>String(n).padStart(2,'0');
  useLayoutEffect(()=>()=>{stop.current?.();},[]);
  useLayoutEffect(()=>{if(paused)stop.current?.();},[paused]);
  function focus(){
    const node=canvas.current;
    if(!paused&&node)(node.hidden?node.closest<HTMLElement>('.retro-player'):node)?.focus({preventScroll:true});
  }
  function screenshot(){
    setNotice('');
    try{
      const output=document.createElement('canvas');
      output.width=0;
      if(!paint(canvas.current,output)){setNotice(unavailable);return;}
      output.toBlob(blob=>blob?save(blob,name,'png'):setNotice(unavailable),'image/png');
    }catch{setNotice(unavailable);}
    focus();
  }
  function toggle(){
    setNotice('');
    if(stop.current)stop.current();
    else if(canvas.current){
      try{
        stop.current=record(canvas.current,name,setElapsed,message=>{
          stop.current=null;
          setElapsed(null);
          setNotice(message);
        });
        setElapsed(0);
      }catch(error){
        setNotice(error instanceof Error&&error.message===unavailable?unavailable:'当前浏览器无法录制');
      }
    }
    focus();
  }
  return <div className="capture-tools" role="group" aria-label="画面导出">
    <Button type="text" icon={<CameraOutlined/>} onClick={screenshot} title="下载 PNG 截图">截图</Button>
    {elapsed===null
      ? <Button type="text" icon={<VideoCameraOutlined/>} disabled={!supported||paused} onClick={toggle}
          title={supported?'录制无声画面，最多 3 分钟或 32 MiB':'当前浏览器无法录制'}>{supported?'静音录制':'录制不可用'}</Button>
      : <Button type="text" danger icon={<StopOutlined/>} onClick={toggle} title="停止并下载">
          停止 {clock(Math.floor(elapsed/60))}:{clock(elapsed%60)}
        </Button>}
    {notice&&<span role="status">{notice}</span>}
  </div>;
}
