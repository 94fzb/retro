// Browser entry for diagnostics. Closing the dialog terminates a busy guest
// without waiting for guest code, decompression or a native callback to yield.
import type {LaunchReport,SymbianMemory} from './core/symbian/process';
import type {SymbianKey,HostInput} from './core/symbian/input';
import {AudioEngine} from './platform/audio';
import {liveSymbianLcd} from './platform/symbian-lcd';
import type {SessionMetrics} from './platform/player/session-metrics';
import {FrameSession} from './platform/handset/frame-session';
import {WorkerWatchdog} from './platform/handset/worker-watchdog';
import {openBrowserBattery} from './platform/handset/battery';
import {deleteSave} from './platform/storage';
export {SIS_INPUT_LIMIT} from './core/symbian/sis';
import {HandsetVibration} from './platform/handset/vibration';
import {systemClock} from './core/handset/clock';
import type {SaveTransfer} from './platform/symbian-save';
import type {S60Audit} from './core/symbian/coverage';
import type {TextInputRequest} from './core/handset/text-input';
import type {SymbianInfo} from './core/symbian/package-info';
export type {SymbianInfo};
import {resolveNetwork,type SymbianNetwork} from './platform/symbian-network';
export type {SymbianNetwork,NetworkEvent} from './platform/symbian-network';
export type {LaunchReport,SymbianMemory,SymbianKey,S60Audit,TextInputRequest};
export {isSymbianKey} from './core/symbian/input';
export interface SymbianDisplayOptions {
  /** One monitor for this launch, including any host-side package loading. */
  metrics?:SessionMetrics;
  /** Guest instructions completed before the first scheduler tick. */
  onStartupProgress?:(instructions:number)=>void;
  /** One application-drawn startup image, before the interactive frame loop. */
  onStartupFrame?:FrameHandler;
  /** Digest already computed by the Worker for the package's save key. */
  onSoftwareId?:(sha256:string)=>void;
  /** Guest RAM and main heap in bytes, sampled at most twice per active second. */
  onMemory?:(stats:SymbianMemory)=>void;
  /** Mount the Playground card only with an explicit per-session opt-in. */
  sharedCard?:boolean;
  browserBattery?:boolean;
  browserAudio?:boolean;
  vibration?:boolean;
  volume?:number;
  muted?:boolean;
  imageMode?:'original'|'hd';
  /** Same-origin base directory containing <SIS SHA-256>.bin. */
  hdLibrary?:string;
  onHdStatus?:(message:string)=>void;
}

function resolveLibrary(base?:string){
  if(!base)return;
  const url=new URL(base,document.baseURI);
  if(!/^https?:$/.test(url.protocol)||url.origin!==location.origin||url.username||url.password||
     url.search||url.hash||!url.pathname.endsWith('/'))throw Error('高清素材库必须使用本站目录');
  return url.href;
}
/** Return false when deliberately skipping a frame to exclude it from display metrics. */
type FrameHandler=(frame:NonNullable<LaunchReport['frame']>)=>unknown;
export type SymbianEditor=(request:TextInputRequest,submit:(accepted:boolean,value:string)=>void)=>void;
interface Live extends SymbianDisplayOptions {
  scale:number;
  sharp:boolean;
  onFrame:FrameHandler;
  onEditor?:SymbianEditor;
  session:FrameSession<SymbianKey>;
  audio:AudioEngine;
  battery:ReturnType<typeof openBrowserBattery>;
  haptics?:HandsetVibration;
  edit?:HostInput['edit'];
  editing?:boolean;
}
async function request<T>(file:File,signal:AbortSignal,exe?:string,
                          selectedOptions?:readonly number[],
                          options:{live?:Live;audit?:boolean;network?:SymbianNetwork;sharedCard?:boolean;transfer?:SaveTransfer}={}):Promise<T>{
  signal.throwIfAborted();
  const {live,audit,network,sharedCard,transfer}=options;
  const policy=network&&resolveNetwork(network);
  const hdLibrary=resolveLibrary(live?.hdLibrary);
  const worker=new Worker(new URL('./core/symbian/symbian-worker.ts',import.meta.url),{type:'module'});
  let watchdog:WorkerWatchdog|undefined;
  let cancel:(()=>void)|undefined;
  let pending=0;
  try{
    return await new Promise<T>((resolve,reject)=>{
      cancel=()=>reject(signal.reason);
      signal.addEventListener('abort',cancel,{once:true});
      let starting=exe!==undefined&&!audit&&!transfer;
      let instructions=0,shown=false,interactive=false;
      let stage=exe===undefined?'读取安装包':audit?'检查依赖':transfer?'处理存档':'启动应用';
      const watch=watchdog=new WorkerWatchdog(policy?40000:20000,atLimit=>{
        const count=starting&&instructions?'，已执行 '+Math.floor(instructions/10000)+' 万条指令':'';
        const reason=atLimit?'前台启动已达 120 秒':stage+'无响应';
        reject(Error('S60 内核运行超时（'+reason+count+'）'));
      });
      watch.start(starting?120000:undefined);
      worker.onmessage=({data})=>{
        if(signal.aborted)return;
        if(data.error)return reject(Object.assign(Error(data.error),{stack:data.stack}));
        if('startupInstructions' in data){
          const n=data.startupInstructions;
          if(starting&&Number.isSafeInteger(n)&&n>instructions){
            instructions=n;
            stage='执行启动代码';
            watch.progress();
            try{
              live?.metrics?.progress({instructions:n});
              live?.onStartupProgress?.(n);
            }catch(error){reject(error);}
          }
          return;
        }
        if(data.startupFrame){
          if(!starting||shown)return;
          shown=true;
          stage='执行启动代码';
          watch.progress();
          try{
            if(live?.onStartupFrame&&live.onStartupFrame(data.startupFrame)!==false)
              live.metrics?.paint();
          }catch(error){reject(error);}
          return;
        }
        if(data.softwareId){
          try{live?.onSoftwareId?.(data.softwareId);}catch(error){reject(error);}
          return;
        }
        if(data.audio){if(live&&live.browserAudio!==false)live.audio.handle(data.audio);return;}
        if(data.vibrate){
          if(data.vibrate.expires>=systemClock.wallMs())live?.haptics?.request(data.vibrate.ms);
          return;
        }
        if(typeof data.hdStatus==='string'){
          if(live?.imageMode==='hd')live.onHdStatus?.(data.hdStatus);
          return;
        }
        if(data.network){
          try{network?.onResult?.(data.network);}catch(error){reject(error);}
          return;
        }
        if(data.cardMountBytes!==undefined){
          live?.metrics?.progress({cardMountBytes:data.cardMountBytes});
          return;
        }
        if(data.memory){
          try{
            live?.metrics?.progress(data.memory);
            live?.onMemory?.(data.memory);
          }catch(error){reject(error);}
          return;
        }
        if(!live||!data.tick)return resolve(data.result);
        // A splash image during ConstructL does not imply the scheduler is
        // accepting input. The first tick can itself be a blank transition.
        if(starting)live.metrics?.ready();
        starting=false;
        stage='运行应用';
        watch.stop();
        live.session.waiting(()=>worker.postMessage({suspend:true}));
        const reply=(payload:HostInput)=>{
          if(signal.aborted)return;
          watch.start();
          worker.postMessage({...payload,scale:live.scale,sharp:live.sharp,imageMode:live.imageMode,battery:live.battery.read()});
        };
        // One in-flight frame. Background tabs pause with the display and
        // the timeout measures guest execution, not time spent off screen.
        pending=requestAnimationFrame(()=>{
          if(signal.aborted)return;
          try{
            if(data.editor){
              // No guest watchdog while the user is composing text.
              live.editing=true;
              live.session.release();
              live.audio.pause();
              live.haptics?.pause(true);
              live.edit=undefined;
              let settled=false;
              const submit=(accepted:boolean,value:string)=>{
                if(settled||signal.aborted)return;
                settled=true;
                live.editing=false;
                if(live.onEditor)live.metrics?.waiting(false);
                live.session.reply(()=>{
                  live.audio.resume();
                  live.haptics?.pause(false);
                  reply({inputs:[],reply:{id:data.editor.id,accepted,value:accepted?value:''}});
                });
              };
              if(live.onEditor){
                live.metrics?.waiting(true);
                live.onEditor(data.editor,submit);
              }
              else submit(false,'');
              return;
            }
            const painted=data.frame&&live.onFrame(data.frame)!==false;
            live.session.reply(()=>{
              if(painted)live.metrics?.paint();
              if(painted&&!interactive){
                interactive=true;
                live.metrics?.interactive();
              }
              // Flush prior keystrokes before asking for the current text.
              const inputs=live.session.take();
              reply({inputs,edit:inputs.length?undefined:live.edit});
              if(!inputs.length)live.edit=undefined;
            });
          }catch(error){reject(error);}
        });
      };
      worker.onerror=event=>reject(Error(event.message||'无法加载 S60 测试内核'));
      worker.onmessageerror=()=>reject(Error('无法读取 S60 测试结果'));
      worker.postMessage({file,exe,selectedOptions,live:!!live,audit,policy,hdLibrary,imageMode:live?.imageMode,sharedCard,transfer,battery:live?.battery.read(),
        startupFrame:!!live?.onStartupFrame,monitorMemory:!!(live?.onMemory||live?.metrics),vibration:live?.haptics?live.vibration===true:undefined});
    });
  }finally{
    watchdog?.close();
    if(pending)cancelAnimationFrame(pending);
    if(cancel)signal.removeEventListener('abort',cancel);
    worker.terminate();
  }
}

export function inspectSymbian(file:File,signal:AbortSignal,selectedOptions?:readonly number[]){
  return request<SymbianInfo>(file,signal,undefined,selectedOptions);
}

/** Preserve the user's EXE choice only if it still exists after changing SIS options. */
export function selectSymbianEntry(info:SymbianInfo,previous?:string):string{
  if(previous&&info.executables.includes(previous))return previous;
  return info.mainEntry??(info.executables.length===1?info.executables[0]:'');
}

export function auditSymbian(file:File,exe:string,signal:AbortSignal,selectedOptions?:readonly number[]){
  return request<S60Audit>(file,signal,exe,selectedOptions,{audit:true});
}

export function exportSymbianSave(file:File,exe:string,signal:AbortSignal,selectedOptions?:readonly number[]){
  return request<Blob>(file,signal,exe,selectedOptions,{transfer:{action:'export'}});
}

export function importSymbianSave(file:File,exe:string,backup:File,signal:AbortSignal,selectedOptions?:readonly number[]){
  return request<void>(file,signal,exe,selectedOptions,{transfer:{action:'import',backup}});
}

/** Uninstall all private executable volumes and optional-component variants
 * for this exact installer. The shared card belongs to the user. */
export async function deleteSymbianSaves(hash:string){
  if(!/^[0-9a-f]{64}$/.test(hash))throw Error('S60 安装包摘要无效');
  const prefix='symbian:'+hash+':';
  await deleteSave(IDBKeyRange.bound(prefix,prefix+'\uffff'));
}

export function testSymbian(file:File,exe:string,signal:AbortSignal,selectedOptions?:readonly number[],network?:SymbianNetwork,sharedCard=false){
  return request<LaunchReport>(file,signal,exe,selectedOptions,{network,sharedCard});
}

export function runSymbian(file:File,exe:string,signal:AbortSignal,onFrame:FrameHandler,
                           selectedOptions?:readonly number[],onEditor?:SymbianEditor,network?:SymbianNetwork,
                           display?:SymbianDisplayOptions){
  const session=new FrameSession<SymbianKey>();
  const audio=new AudioEngine({onState(){
    display?.metrics?.progress({audioOutput:display.browserAudio===false?'unavailable':audio.outputState});
  }});
  const battery=openBrowserBattery(state=>display?.metrics?.progress({batterySource:state.source}),
    display?.browserBattery===false?{}:undefined);
  display?.metrics?.progress({batterySource:battery.read().source,cardAccess:display.sharedCard?'shared':'private'});
  const haptics=typeof globalThis.navigator?.vibrate==='function'?new HandsetVibration():undefined;
  const live:Live={...display,onFrame,session,onEditor,scale:1,sharp:false,audio,battery,haptics};
  haptics?.enable(display?.vibration===true);
  function setVolume(value:number){if(Number.isFinite(value))audio.setVolume(value);}
  function setMuted(value:boolean){audio.setMuted(live.browserAudio===false||value);}
  function unlockAudio(){
    if(live.browserAudio!==false&&!signal.aborted&&!session.paused&&audio.context?.state!=='running')void audio.unlock();
  }
  function pause(){
    session.pause();
    live.metrics?.pause(true);
    live.edit=undefined;
    audio.pause();
    haptics?.pause(true);
  }
  function resume(){
    if(!session.paused)return;
    live.metrics?.pause(false);
    if(!live.editing){audio.resume();haptics?.pause(false);}
    session.resume();
  }
  setVolume(display?.volume??70);
  setMuted(display?.muted??false);
  unlockAudio();
  const done=request<LaunchReport>(file,signal,exe,selectedOptions,{live,network,sharedCard:display?.sharedCard})
    .finally(()=>{session.close();audio.dispose();battery.close();haptics?.enable(false);})
    .then(result=>{
      if(!signal.aborted&&live.metrics){
        live.metrics.progress({instructions:result.instructions,...result.memory});
        live.metrics.finish(result.exitCode===0?'exited':'failed');
      }
      return result;
    },error=>{
      if(!signal.aborted)live.metrics?.finish('failed');
      throw error;
    });
  function edit(point?:{x:number;y:number}){
    if(onEditor&&!session.paused&&!live.editing&&!signal.aborted)live.edit={point};
  }
  function key(key:SymbianKey,down:boolean){
    if(signal.aborted||live.editing)return;
    // A navigation key after a tap cancels any unprocessed field request.
    if(down)live.edit=undefined;
    session.key(key,down);
  }
  // At native size callers can opt in to antialiased monochrome glyphs.
  function setScale(scale:number,sharp=false){
    live.scale=Number.isFinite(scale)?Math.max(1,Math.min(8,Math.round(scale))):1;
    live.sharp=sharp;
  }
  function setImageMode(mode:'original'|'hd'){
    live.imageMode=mode;
  }
  return {key,edit,setScale,setImageMode,unlockAudio,setVolume,setMuted,pause,resume,done};
}

export {createSymbianLcd,liveSymbianLcd} from './platform/symbian-lcd';

export interface SymbianBinding {
  display(signal:AbortSignal):SymbianDisplayOptions;
  onEditor:SymbianEditor;
  attach(session:ReturnType<typeof runSymbian>):void;
  detach(session:ReturnType<typeof runSymbian>):void;
}

export interface SymbianCanvasOptions extends Omit<SymbianDisplayOptions,'onStartupFrame'> {
  binding?:SymbianBinding;
  selectedOptions?:readonly number[];
  network?:SymbianNetwork;
  onStage?:(phase:'startup'|'running')=>void;
  showBlank?:boolean;
}

/** Browser adapter for the frame-based API. No dependency on a UI framework.
 * A binding receives the same session for input, IME and deterministic cleanup. */
export async function runSymbianOnCanvas(file:File,exe:string,signal:AbortSignal,canvas:HTMLCanvasElement,
    {binding,selectedOptions,network,onStage,showBlank,...options}:SymbianCanvasOptions={}){
  signal.throwIfAborted();
  const controller=new AbortController();
  const lifetime=controller.signal;
  signal.addEventListener('abort',()=>controller.abort(signal.reason),{once:true,signal:lifetime});
  let metrics=options.metrics,attached=false;
  try{
    const lcd=liveSymbianLcd(canvas,lifetime,onStage??(()=>{}),showBlank);
    const display=binding?.display(lifetime);
    metrics??=display?.metrics;
    lifetime.throwIfAborted();
    const session=runSymbian(file,exe,lifetime,lcd.onFrame,selectedOptions,binding?.onEditor,network,{
      ...display,...options,metrics,onStartupFrame:lcd.onStartupFrame,
    });
    if(binding){
      // A restart may attach a replacement session in the same JS turn.
      lifetime.addEventListener('abort',()=>binding.detach(session),{once:true});
      try{binding.attach(session);}
      catch(error){
        controller.abort(error);
        await session.done.catch(()=>{});
        throw error;
      }
    }
    attached=true;
    const result=await session.done;
    return {...result,frame:result.frame??lcd.last};
  }catch(error){
    // Failures before a successful attach do not reach the regular
    // completion handler (the private lifetime may already be aborted).
    if(!attached&&!signal.aborted)metrics?.finish('failed');
    throw error;
  }finally{
    controller.abort();
  }
}
