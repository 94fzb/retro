import {sha256Hex} from '../core/sha256';
import {getPackageInfo,type PackageInfo} from '../core/package-info';
import {validateMrpSave} from '../core/mrp/files';
import {AudioEngine} from './audio';
import {openBrowserBattery} from './handset/battery';
import {simulatedBattery} from '../core/handset/devices';
import {J2meCore,type PhoneFiles,type MidpViewport,type Midlet} from './j2me';
import {validateFiles} from '../core/j2me/virtual-files';
import {MrpCore} from './mrp';
import {MrpRenderer} from './mrp-renderer';
import {NesCore,type NesMessage} from './nes';
import {NesAudio} from './nes-audio';
import {JavaFrameProbe,type JavaDraw} from './handset/java-frame';
import {Renderer} from './renderer';
import {RemoteHdImagePack} from './remote-hd-image-pack';
import {effectiveImageMode,handsetAppAccess,type HandsetAppPolicy,type RuntimeSettingsStore} from './handset/settings';
import {measureLcdScale,observeLcdSize} from './handset/lcd-scale';
import {resolveHandsetScreen,validateMrpFrame,type HandsetScreen} from './handset/resolution';
import {resolveHttpBridge} from './http-bridge';
import {loadSave,saveData,loadPhoneFiles,savePhoneFiles} from './storage';
import {loadNesData,saveNesData,loadNesState,saveNesState,type NesSaveSlot} from './nes-storage';
import {saveKey,saveBackups} from './save-backup';
import type {LcdCommand} from './lcdui-canvas';
import type {TextInputRequest,UIInput,UIScreen} from './ui';
import type {SessionMetrics} from './player/session-metrics';

export type SoftwarePlatform='java'|'mrp'|'nes';
// A loader runs after audio unlock in the same gesture. Hosts own the
// transport, package policy and optional digest check, not the save key.
export type SoftwareSource=File|{
  name:string;
  bytes:Uint8Array|((signal:AbortSignal)=>Promise<Uint8Array|ArrayBuffer>);
  verify?(sha256:string):void|Promise<void>;
};

export interface SoftwareDiagnostics {
  packageInfo?:PackageInfo;
  engine?:string;
  midlets?:number;
  entries?:Midlet[];
  cartridge?:NesMessage['info'];
}
export interface SoftwareHost extends HandsetAppPolicy {
  metrics?:SessionMetrics;
  language?:string;
  mrpEntry?:string;
  /** Existing toolbox installations keep their own per-package phone files.
   * Shared-card hosts retain lazy JSR-75 access. */
  java?:{
    midlet?:string;
    profile?:'auto'|'generic'|'nokia';
    descriptor?(hash:string):string|undefined;
    privateFiles?:boolean;
    onFiles?(files:PhoneFiles):void;
    onViewport?(viewport:MidpViewport|null):void;
    onFilterError?(message:string):void;
  };
  fallbackResolution?:string;
  /** A host with a device skin may choose an integer supersampling scale. */
  renderScale?(physical:number,mode:'original'|'xbr'|'hd',sharp:boolean):number;
  onScreenResolved?(hash:string,screen:HandsetScreen):void;
  log?(message:string):void;
  onExit?():void;
  /** Return the metadata already parsed by the guest worker with ready(). */
  includePackageInfo?:boolean;
  /** Supply a library only for platforms with configured artwork. */
  hdLibrary?:URL;
  /** A host can supply its own pack relay and report preload progress to the launcher. */
  createImagePack?(hash:string,signal:AbortSignal,report:(text:string)=>void):{
    imagePack:RemoteHdImagePack;
    prepare?(mode:'original'|'xbr'|'hd'):Promise<boolean>;
  };
  /** With a library attached, require a file-specific choice for local MRP artwork. */
  mrpArtwork?:{allows(file:File):boolean};
  settings:RuntimeSettingsStore;
  resize(width:number,height:number):void;
  canvas: HTMLCanvasElement; signal: AbortSignal;
  ready(title:string,hash:string,diagnostics:SoftwareDiagnostics):void;
  note(text:string):void; end(text:string,stack?:string):void;
  artStatus(text:string):void;
  audioStatus?(text:string):void;
  screenPainted?():void;
  screen(value: UIScreen | null): void; commands(value: LcdCommand[]): void;
  editor(value: TextInputRequest | null): void;
}
export interface Player {
  setFastForward?(enabled:boolean):void;
  unlockAudio?():Promise<void>;
  input(key:number,down:boolean):void; pause():void; resume():void;
  pointer?(name:string,x:number,y:number):void;
  command?(index:number):void; uiInput?(input:UIInput):void;
  image?(id:number): Promise<HTMLCanvasElement|ImageBitmap|undefined>;
  withFrame?<T>(read:()=>Promise<T>):Promise<T>;
  edit?(accepted:boolean,text:string,id:number):void;
  slotInfo?(slot:NesSaveSlot):Promise<{savedAt:number|null}|undefined>;
  state?(save:boolean,slot?:NesSaveSlot):Promise<{savedAt:number|null}>;
  exportNesState?():Promise<Blob>;
  importNesState?(file:File):Promise<void>;
}
let writes = Promise.resolve();
export function flushSoftwareSaves(){return writes;}
function persist(write:()=>Promise<void>, ack:(error?:unknown)=>void) {
  writes = writes.then(write).then(()=>ack(),error=>ack(error));
}

/** Resolves when the guest has acknowledged startup and can receive input.
 * Abort the host signal to close it. The first paint is an independent event. */
export async function openSoftware(platform:SoftwarePlatform,source:SoftwareSource,host:SoftwareHost):Promise<Player>{
  host.signal.throwIfAborted();
  const session=new AbortController();
  const {signal}=session;
  host.signal.addEventListener('abort',()=>session.abort(host.signal.reason),{once:true,signal});
  try{
    const player=await startSoftware(platform,source,host,session);
    signal.throwIfAborted();
    const {metrics}=host;
    if(metrics){
      const pause=player.pause.bind(player),resume=player.resume.bind(player);
      player.pause=()=>{pause();metrics.pause(true);};
      player.resume=()=>{resume();metrics.pause(false);};
      metrics.interactive();
    }
    return player;
  }catch(error){
    if(!signal.aborted)host.metrics?.finish('failed');
    session.abort();
    throw error;
  }
}

async function startSoftware(platform:SoftwarePlatform,source:SoftwareSource,host:SoftwareHost,session:AbortController):Promise<Player>{
  const {canvas,metrics}=host;
  const {signal}=session;
  function ready(title:string,details:SoftwareDiagnostics){
    metrics?.ready();
    host.ready(title,hash,details);
  }
  function end(text:string,exited=false,stack?:string){
    if(signal.aborted)return;
    metrics?.finish(exited?'exited':'failed');
    session.abort();
    host.end(text,stack);
    if(exited)host.onExit?.();
  }
  const policy={privateFiles:host.java?.privateFiles,fastForward:false};
  const access=handsetAppAccess(platform,host.settings.getSnapshot(),host,policy);
  const httpBridge=resolveHttpBridge(access.httpBridge);
  const note=(text:string)=>{if(!signal.aborted)host.note(text);};
  const artStatus=(text:string)=>{if(!signal.aborted)host.artStatus(text);};
  function audioStatus(text:string){
    if(signal.aborted)return;
    metrics?.progress({audioOutput:access.audio.available?audio.outputState:'unavailable'});
    (host.audioStatus??(platform==='nes'?note:undefined))?.(access.audio.available?text:'声音不可用');
  }
  const audio = platform === 'nes' ? new NesAudio(audioStatus) : new AudioEngine({onState:audioStatus});
  if(platform!=='nes')metrics?.progress({cardAccess:access.sharedCard.enabled?'on-demand':'private'});
  const unlockAudio=async()=>{
    if(access.audio.available&&!signal.aborted&&(!(audio instanceof AudioEngine)||audio.context?.state!=='running'))await audio.unlock();
  };
  signal.addEventListener('abort',()=>audio.dispose(),{once:true});
  const applyAudio=()=>{
    const {volume,muted}=handsetAppAccess(platform,host.settings.getSnapshot(),host,policy).audio;
    if(audio instanceof NesAudio){
      audio.volume(volume);
      audio.mute(muted);
      metrics?.progress({audioOutput:access.audio.available?audio.outputState:'unavailable'});
    }
    else{audio.setVolume(volume);audio.setMuted(muted);}
  };
  applyAudio();
  signal.addEventListener('abort',host.settings.subscribe(applyAudio),{once:true});
  void unlockAudio();
  // Start in parallel with the package read. An unanswered device promise
  // must never delay the guest, nor reach the next session.
  let java:J2meCore|undefined;
  const battery=access.battery.enabled?openBrowserBattery(state=>{
    java?.setBattery(state);
    metrics?.progress({batterySource:state.source});
  }):undefined;
  if(battery)signal.addEventListener('abort',battery.close,{once:true});
  if(platform==='java')metrics?.progress({batterySource:'simulated'});
  const {name}=source;
  // Snapshot caller-owned bytes once so the digest and executed file agree.
  const bytes='arrayBuffer' in source ? new Uint8Array(await source.arrayBuffer())
    : new Uint8Array(typeof source.bytes==='function'?await source.bytes(signal):source.bytes);
  signal.throwIfAborted();
  const hash=await sha256Hex(bytes);
  signal.throwIfAborted();
  if('verify' in source)await source.verify?.(hash);
  signal.throwIfAborted();
  metrics?.loaded();
  await writes;
  signal.throwIfAborted();
  const opts=platform==='java'?host.java:undefined;
  const jad=opts?.descriptor?.(hash);
  const launch=platform==='nes'?null:await resolveHandsetScreen(
    platform==='java'?'j2me':'mrp',bytes,host.settings.getSnapshot(),{fallback:host.fallbackResolution,jad});
  signal.throwIfAborted();
  if(launch)host.onScreenResolved?.(hash,launch);
  signal.throwIfAborted();
  const width=launch?.width??256,height=launch?.height??240;
  let logicalWidth=width,logicalHeight=height;
  canvas.width=width;
  canvas.height=height;
  host.resize(width,height);
  signal.throwIfAborted();
  const custom=host.createImagePack?.(hash,signal,artStatus);
  const imagePack=custom?.imagePack??(host.hdLibrary?new RemoteHdImagePack(hash,host.hdLibrary,platform==='nes'?undefined:artStatus):undefined);
  // Until a renderer owns the pack, an interrupted preload or save lookup must dispose it.
  const discard=()=>imagePack?.dispose();
  function claimImagePack(){
    signal.removeEventListener('abort',discard);
    return imagePack;
  }
  if(imagePack){
    if(signal.aborted){discard();signal.throwIfAborted();}
    signal.addEventListener('abort',discard,{once:true});
    if(custom?.prepare){
      const mode=effectiveImageMode(platform,host.settings.getSnapshot().display,
        !host.mrpArtwork||!('arrayBuffer' in source)||host.mrpArtwork.allows(source));
      const prepared=await custom.prepare(mode);
      signal.throwIfAborted();
      if(!prepared)throw new DOMException('已取消加载','AbortError');
    }
  }
  if (audio instanceof NesAudio) {
    const {battery} = await loadNesData('battery',hash) as {battery?: number[]};
    signal.throwIfAborted();
    const core = new NesCore(data=>{
      if (signal.aborted) return;
      if (data.type === 'ready') ready(name,{engine:data.engine,cartridge:data.info,
        ...host.includePackageInfo&&data.info&&{packageInfo:getPackageInfo(data.info)}});
      if (data.battery) void saveNesData('battery',hash,{battery:data.battery}).catch(error=>note(String(error)));
      if (data.type === 'error') end(data.message || 'NES 执行失败',false,data.stack);
    },audio);
    signal.addEventListener('abort',()=>core.dispose(),{once:true});
    const mode = () => effectiveImageMode('nes',host.settings.getSnapshot().display);
    signal.addEventListener('abort',host.settings.subscribe(()=>core.setImageMode(mode())),{once:true});
    const onPaint=()=>{if(!signal.aborted){metrics?.paint();host.screenPainted?.();}};
    await core.load(bytes,{width,height,battery,display:{canvas,imagePack:claimImagePack(),imageMode:mode(),onStatus:artStatus,onPaint}});
    const fastForward=core.setFastForward.bind(core);
    return Object.assign(core,{
      unlockAudio,
      setFastForward(enabled:boolean){
        if(signal.aborted||policy.fastForward===enabled)return;
        policy.fastForward=enabled;
        applyAudio();
        fastForward(enabled);
      },
      async exportNesState(){
        const snapshot=await core.snapshot();
        signal.throwIfAborted();
        return new Blob([JSON.stringify(saveBackups.nes.create(hash,name,snapshot))],{type:'application/json'});
      },
      async importNesState(file:File){
        if(file.size>16*1024*1024)throw Error('即时存档文件超过 16 MB');
        const text=await file.text();
        signal.throwIfAborted();
        await core.restore(saveBackups.nes.read(hash,JSON.parse(text)));
      },
      async slotInfo(slot:NesSaveSlot){
        const saved=await loadNesState(hash,slot);
        return saved&&{savedAt:saved.savedAt};
      },
      async state(save:boolean,slot:NesSaveSlot=1){
        if(save){
          const snapshot=await core.snapshot();
          signal.throwIfAborted();
          const info=await saveNesState(hash,name,snapshot,slot);
          note('即时存档已保存');
          return info;
        }
        const saved=await loadNesState(hash,slot);
        signal.throwIfAborted();
        if(!saved)throw Error('此槽位还没有即时存档');
        await core.restore(saved.snapshot);
        note('即时存档已读取');
        return {savedAt:saved.savedAt};
      },
    });
  }
  let failedMode:string|undefined;
  function configure(renderer:Renderer|MrpRenderer){
    const resize=()=>{
      const display=host.settings.getSnapshot().display;
      const {sharp,protectSmall}=display;
      const mrpHd=!!imagePack&&(!host.mrpArtwork||!('arrayBuffer' in source)||host.mrpArtwork.allows(source));
      if(failedMode!==display.imageMode)failedMode=undefined;
      const imageMode=failedMode?'original':effectiveImageMode(platform,display,mrpHd);
      // The Java canvas is hidden while a Form covers it. Its LCD still determines the scale.
      const scale=measureLcdScale(canvas,logicalWidth,{roundPixels:true,fallbackToParent:true});
      renderer.setImageMode(imageMode,protectSmall);
      const minimum=imageMode==='hd'?2:1;
      const requested=host.renderScale?.(scale,imageMode,sharp);
      const fallback=sharp?Math.max(minimum,Math.ceil(scale)):1;
      renderer.resize(requested!==undefined&&Number.isFinite(requested)&&requested>0?requested:fallback,sharp);
    };
    const stop=observeLcdSize(canvas,resize,true);
    const unsubscribe=host.settings.subscribe(resize);
    signal.addEventListener('abort',()=>{stop();unsubscribe();},{once:true});
    return resize;
  }
  if (platform === 'mrp') {
    const id = saveKey('mrp',hash), stores = validateMrpSave(await loadSave(id));
    signal.throwIfAborted();
    const renderer = new MrpRenderer(canvas,{imagePack:claimImagePack(),
      onError:(reason:string)=>{if(!signal.aborted)host.log?.('图片增强不可用：'+reason);}});
    const resize=configure(renderer);
    const core = new MrpCore(data=>{
      if (signal.aborted) return;
      switch (data.type) {
        case 'progress': if(data.progress)metrics?.progress(data.progress); break;
        case 'ready': ready(data.title || name,{engine:data.version,packageInfo:data.packageInfo}); break;
        case 'framebuffer': {
          const frame=data.payload;
          if(!frame)break;
          try{
            validateMrpFrame(launch!,frame);
            if(logicalWidth!==frame.width||logicalHeight!==frame.height){
              logicalWidth=frame.width;
              logicalHeight=frame.height;
              host.resize(logicalWidth,logicalHeight);
              resize();
            }
            renderer.frame(frame);
            metrics?.paint();
            host.screenPainted?.();
          }catch(error){end(String(error));}
          break;
        }
        case 'editor': metrics?.waiting(!!data.editor);host.editor(data.editor ?? null); break;
        case 'store': persist(()=>saveData(id,validateMrpSave(data.stores)),error=>{
          core.storeResult(data.requestId!,error);
          if(error!==undefined&&!signal.aborted)host.log?.('MRP 存档写入失败：'+String(error));
        }); break;
        case 'log':
          if(data.message)host.log?.(data.message);
          if(data.message?.includes('失败'))host.note(data.message);
          break;
        case 'error': case 'exited': end(data.message || '软件已退出',data.type==='exited',data.stack); break;
      }
    },audio);
    signal.addEventListener('abort',()=>{core.dispose(); renderer.dispose();},{once:true});
    await core.load(bytes,{width,height,stores,httpBridge,language:host.language,entry:host.mrpEntry,
      vibration:access.vibration.enabled,lcdPages:true,autoResolution:launch!.allowResize,
      includePackageInfo:host.includePackageInfo,reportProgress:!!metrics});
    return Object.assign(core,{unlockAudio,edit:(accepted:boolean,value:string,id:number)=>core.editResult(id,accepted,value)});
  }
  const id=saveKey('j2me',hash);
  const [stores,files]=await Promise.all([loadSave(id),access.sharedCard.enabled?undefined:loadPhoneFiles(id).then(validateFiles)]);
  signal.throwIfAborted();
  if(files)opts?.onFiles?.(files);
  signal.throwIfAborted();
  const renderer = new Renderer(canvas,{imagePack:claimImagePack(),onFilterError:(reason:string)=>{
    if(signal.aborted)return;
    failedMode=host.settings.getSnapshot().display.imageMode;
    resize();
    opts?.onFilterError?.(reason);
  }});
  const resize=configure(renderer);
  const probe=launch!.allowResize?new JavaFrameProbe(width,height):undefined;
  let fitEpoch=0;
  function fit(size:{width:number;height:number}|undefined){
    if(!size||signal.aborted)return;
    logicalWidth=size.width;logicalHeight=size.height;
    renderer.setFrameSize(logicalWidth,logicalHeight);
    const resolution=logicalWidth+'x'+logicalHeight;
    host.onScreenResolved?.(hash,resolution===launch!.resolution?launch!:
      {...launch!,...size,resolution,detected:resolution,source:'画布'});
    host.resize(logicalWidth,logicalHeight);
    resize();
  }
  let formVisible=false;
  const screenPainted = () => {
    if(signal.aborted)return;
    if(!formVisible)metrics?.paint();
    if (!canvas.hidden) host.screenPainted?.();
  };
  // The low-level J2meCore.load() must keep its postMessage semantics for
  // existing hosts. Only the high-level session waits for the worker reply.
  let acknowledge!:()=>void;
  const started=new Promise<void>(resolve=>{acknowledge=resolve;});
  let paint = Promise.resolve();
  function withFrame<T>(read:()=>Promise<T>){
    const next=paint.then(()=>{signal.throwIfAborted();return read();});
    paint=next.then(()=>{},()=>{});
    return next;
  }
  const core = new J2meCore(data=>{
    if (signal.aborted) return;
    switch (data.type) {
      case 'progress': if(data.progress)metrics?.progress(data.progress); break;
      case 'ready':
        ready(data.title || name,{engine:data.version,midlets:data.midlets?.length,entries:data.midlets,packageInfo:data.packageInfo});
        acknowledge();
        break;
      case 'image': renderer.image(data.id,data.payload); break;
      case 'frame': {
        const commands=data.commands||[];
        const epoch=fitEpoch;
        const size=probe?.frame(commands as JavaDraw[],renderer.mutableImages);
        paint=paint.then(()=>{
          if(signal.aborted)return;
          if(epoch===fitEpoch)fit(size);
          return renderer.frame(commands,screenPainted);
        }).catch(e=>end(String(e)));
        break;
      }
      case 'ui': formVisible=!!data.ui;
        if(formVisible){fitEpoch++;fit(probe?.showForm());}
        host.screen(data.ui ?? null); break;
      case 'viewport': if(data.viewport){fitEpoch++;fit(probe?.stop());}opts?.onViewport?.(data.viewport??null);break;
      case 'log': if(data.message)host.log?.(data.message);break;
      case 'files':
        persist(async()=>{
          if(access.sharedCard.enabled)throw Error('未启用独立手机文件');
          const next=validateFiles(data.files);
          await savePhoneFiles(id,next);
          if(!signal.aborted)opts?.onFiles?.(next);
        },error=>core.storeResult(data.requestId!,error,'filesResult'));
        break;
      case 'commands': host.commands(data.commands as LcdCommand[]); break;
      case 'store': persist(()=>saveData(id,data.stores),error=>{
        if(error&&!signal.aborted)host.log?.('存档写入失败：'+String(error));
        core.storeResult(data.requestId!,error);
      }); break;
      case 'error': case 'exited': end(data.message || '软件已退出',data.type==='exited',data.stack); break;
    }
  },audio);
  signal.addEventListener('abort',()=>{core.dispose();renderer.dispose();},{once:true});
  signal.addEventListener('abort',acknowledge,{once:true});
  if (renderer.imageMode==='hd'&&!custom?.prepare) await imagePack?.preload();
  const initialHD=renderer.imageMode==='hd'&&imagePack?.m3gHD===true;
  const m3gTextures=initialHD?await imagePack?.m3gTextures().catch(()=>undefined):undefined;
  signal.throwIfAborted();
  if(probe){
    const pointer=core.pointer.bind(core);
    core.pointer=(name,x,y)=>pointer(name,x+probe.offsetX,y+probe.offsetY);
  }
  java=core;
  await core.load(bytes,{width,height,autoResolution:launch!.allowResize,stores,battery:battery?.read()??simulatedBattery,files,sharedCardId:access.sharedCard.enabled?hash:undefined,
    midlet:opts?.midlet,profile:opts?.profile??host.settings.getSnapshot().j2me.profile,jad,language:host.language,
    m3gHD:initialHD,m3gTextures,
    httpBridge,vibration:access.vibration.enabled,includePackageInfo:host.includePackageInfo,reportProgress:!!metrics});
  await started;
  signal.removeEventListener('abort',acknowledge);
  signal.throwIfAborted();
  if(imagePack){
    let requested=initialHD,version=0;
    const updateTextures=()=>{
      const enabled=renderer.imageMode==='hd';
      if(enabled===requested)return;
      requested=enabled;
      const ticket=++version;
      if(!enabled){core.setM3gHD(false);return;}
      void imagePack.preload().then(async ready=>{
        if(!ready||signal.aborted||ticket!==version||!imagePack.m3gHD)return;
        const textures=await imagePack.m3gTextures();
        if(!signal.aborted&&ticket===version)core.setM3gHD(true,textures);
      }).catch(()=>{if(!signal.aborted&&ticket===version)host.log?.('高清纹理不可用');});
    };
    signal.addEventListener('abort',host.settings.subscribe(updateTextures),{once:true});
    updateTextures();
  }
  return Object.assign(core,{unlockAudio,withFrame,image:(id:number)=>renderer.images.get(id)});
}
