const limit=32*1024*1024;
const maxSeconds=180;
const unavailable='当前画面无法导出';
export const MAX_EDGE=8192,MAX_PIXELS=16*1024*1024;

/** Explicit host layers can be detached and use independent render scales. */
export interface PlayerCaptureLayers {
  screen:HTMLCanvasElement;
  /** A complete form or already masked editor. Suppresses all other layers. */
  replacement?:HTMLCanvasElement;
  /** Reserve this many screen bitmap pixels at the bottom for softkeys. */
  softkeys?:{canvas:HTMLCanvasElement;height:number};
}

/** Pass a function to select layers on each frame. Null ends a recording. */
export type PlayerCaptureSource=HTMLCanvasElement|PlayerCaptureLayers|(()=>PlayerCaptureLayers|null);

// Backwards compatibility for the default LCDUI layout and canvas-only hosts.
function lcdLayers(screen:HTMLCanvasElement):PlayerCaptureLayers|null{
  const device=screen.parentElement;
  if(!device)return null;
  const editor=device.querySelector<HTMLCanvasElement>('.lcd-editor canvas.lcd-display:not([hidden])');
  const lcd=editor??device.querySelector<HTMLCanvasElement>('canvas.lcd-display:not([hidden])');
  if(screen.hidden||editor)return lcd?.getClientRects().length?{screen,replacement:lcd}:null;
  if(!screen.getClientRects().length)return null;
  if(!lcd?.getClientRects().length||lcd===screen)return {screen};
  const split=(lcd.getBoundingClientRect().top-screen.getBoundingClientRect().top)/device.getBoundingClientRect().height;
  return {screen,softkeys:{canvas:lcd,height:(1-split)*screen.height}};
}

function paint(source:PlayerCaptureSource,output:HTMLCanvasElement,video=false){
  const layers=typeof source==='function'?source():'screen' in source?source:lcdLayers(source);
  if(!layers)return false;
  const base=layers.replacement??layers.screen;
  const bar=layers.replacement?undefined:layers.softkeys;
  if(!base.width||!base.height)return false;
  if(bar&&(!bar.canvas.width||!bar.canvas.height||!(bar.height>0&&bar.height<base.height)))return false;
  if(!output.width){
    const scale=video?Math.min(1,1280/Math.max(base.width,base.height)):1;
    const size=(value:number)=>video?Math.max(2,Math.round(value*scale/2)*2):value;
    output.width=size(base.width);
    output.height=size(base.height);
  }
  const ctx=output.getContext('2d',{alpha:false});
  if(!ctx)return false;
  const {width,height}=output;
  const split=bar?Math.round(height*(1-bar.height/base.height)):height;
  // A transparent replacement must never expose pixels from an earlier frame.
  ctx.clearRect(0,0,width,height);
  ctx.drawImage(base,0,0,width,split);
  if(bar)ctx.drawImage(bar.canvas,0,split,width,height-split);
  return true;
}

function firstFrame(source:PlayerCaptureSource,video=false){
  const output=document.createElement('canvas');
  output.width=0;
  if(!paint(source,output,video))throw Error(unavailable);
  return output;
}

/** Export the visible LCD, including a form, softkey bar or masked editor. */
export async function capturePlayerPng(source:PlayerCaptureSource):Promise<Blob>{
  return (await encodeCanvasPng(firstFrame(source))).blob;
}

/** Encode an already composed frame without cloning its pixel buffer again. */
export function encodeCanvasPng(frame:HTMLCanvasElement):Promise<{blob:Blob;width:number;height:number}>{
  const {width,height}=frame;
  return new Promise((resolve,reject)=>{
    frame.toBlob(blob=>blob?resolve({blob,width,height}):reject(Error(unavailable)),'image/png');
  });
}

type VideoResult={blob:Blob;extension:'mp4'|'webm';notice:string};

/** A silent 30 fps canvas stream. Stop to save, or cancel to discard (AbortError). */
export function recordPlayerVideo(source:PlayerCaptureSource,update?:(seconds:number)=>void){
  const output=firstFrame(source,true);
  const stream=output.captureStream(30);
  const release=()=>stream.getTracks().forEach(track=>track.stop());
  const parts:Blob[]=[];
  let size=0,reason='',timer:number,stopping=false,cancelled=false;
  try{
    const mimeType=['video/webm;codecs=vp8','video/webm','video/mp4'].find(type=>MediaRecorder.isTypeSupported?.(type));
    const recorder=new MediaRecorder(stream,{mimeType,videoBitsPerSecond:1500000});
    const started=performance.now();
    function cleanup(){
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange',visibility);
      window.removeEventListener('pagehide',stop);
      release();
    }
    function stop(){
      if(stopping)return;
      stopping=true;
      try{if(recorder.state!=='inactive')recorder.stop();}
      finally{cleanup();}
    }
    function visibility(){if(document.hidden)stop();}
    function cancel(){
      cancelled=true;
      parts.length=0;
      stop();
    }
    recorder.ondataavailable=({data})=>{
      if(cancelled||!data.size)return;
      size+=data.size;
      if(size<=limit)parts.push(data);
      if(size>=limit-1024*1024){reason='录制达到大小上限';stop();}
    };
    recorder.onerror=()=>{reason='浏览器中断了录制';stop();};
    const done=new Promise<VideoResult>((resolve,reject)=>{
      recorder.onstop=()=>{
        if(!stopping)cleanup();
        if(cancelled){reject(new DOMException('已取消录制','AbortError'));return;}
        if(!parts.length){reject(Error('未录到画面，请重试'));return;}
        const type=recorder.mimeType||parts[0].type;
        resolve({blob:new Blob(parts,{type}),extension:type.includes('mp4')?'mp4':'webm',notice:reason});
      };
    });
    recorder.start(500);
    document.addEventListener('visibilitychange',visibility);
    window.addEventListener('pagehide',stop);
    let elapsed=0;
    timer=window.setInterval(()=>{
      const seconds=Math.floor((performance.now()-started)/1000);
      if(seconds>=maxSeconds){reason='已录满 3 分钟';stop();return;}
      if(elapsed!==seconds){elapsed=seconds;update?.(seconds);}
      try{if(paint(source,output,true))return;}catch{ /* The LCD may have closed. */ }
      reason=unavailable;
      stop();
    },1000/30);
    return {stop,cancel,done};
  }catch(error){release();throw error;}
}
