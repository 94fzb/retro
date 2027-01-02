// SPDX-License-Identifier: MIT
import {handsetMemory} from '../../core/handset/memory';
import {handsetAppAccess,type HandsetAppPolicy,type RuntimePreferences} from '../handset/settings';
import {flushSoftwareSaves,openSoftware,type Player,type SoftwareDiagnostics,type SoftwareHost,type SoftwarePlatform,type SoftwareSource} from '../software-session';
import {createNesSlotController,type NesSlotController} from './nes-slots';
import {createSessionController,type SessionMetrics} from './session-metrics';

export interface SoftwarePlaybackState {
  readonly active:boolean;
  readonly loading:boolean;
  readonly paused:boolean;
  readonly fast:boolean;
  /** A live NES save or restore owns the session until it settles. */
  readonly busy:boolean;
  readonly title?:string;
  readonly softwareId?:string;
  readonly size?:readonly [number,number];
  readonly status:string;
  readonly errorStack?:string;
  readonly artStatus:string;
  readonly metrics?:SessionMetrics;
  readonly diagnostics?:SoftwareDiagnostics;
}

export interface SoftwarePlaybackHost extends Omit<SoftwareHost,
  'signal'|'metrics'|'resize'|'ready'|'end'|'note'|'artStatus'> {
  /** Clear any controls or editor belonging to the preceding guest. */
  reset?():void;
}

export interface SoftwareController {
  /** Stable live input target, including across restarts. */
  readonly player:{readonly current:Player|null};
  readonly slots:NesSlotController;
  getSnapshot():SoftwarePlaybackState;
  subscribe(listener:()=>void):()=>void;
  start(platform:SoftwarePlatform,source:SoftwareSource,host:SoftwarePlaybackHost):Promise<void>;
  restart():Promise<void>;
  setPaused(paused:boolean):void;
  setFastForward(enabled:boolean):void;
  /** Wait for already queued Java and MRP writes, even after stop(). */
  flushSaves():Promise<void>;
  /** Abort even pending loads or saves on host teardown. */
  stop(message?:string):void;
}

const idle:SoftwarePlaybackState={
  active:false,loading:false,paused:false,fast:false,busy:false,status:'等待启动',artStatus:'',
};

/** High-level Java ME, MRP and NES playback. openSoftware remains available for
 * hosts that already own a session. No React, DOM events or routing required. */
export function createSoftwareController():SoftwareController {
  const sessions=createSessionController();
  const slots=createNesSlotController();
  const listeners=new Set<()=>void>();
  let player:Player|null=null;
  let state=idle;
  let launch:{platform:SoftwarePlatform;source:SoftwareSource;host:SoftwarePlaybackHost}|undefined;
  let detachSlots:(()=>void)|undefined;
  function update(patch:Partial<SoftwarePlaybackState>){
    state={...state,...patch};
    for(const listener of listeners){
      try{listener();}catch(error){globalThis.reportError?.(error);}
    }
  }
  slots.subscribe(()=>{
    const busy=!!slots.getSnapshot().pending;
    if(player&&busy!==state.busy)update({busy});
  });
  function release(){
    player=null;
    sessions.stop();
    detachSlots?.();
    detachSlots=undefined;
    const previous=launch;
    launch=undefined;
    previous?.host.reset?.();
  }
  function stop(message='已退出',errorStack?:string){
    if(!launch)return;
    release();
    // Keep the last diagnosis, including a failed or cancelled startup.
    update({...idle,status:message,errorStack});
  }
  async function start(platform:SoftwarePlatform,source:SoftwareSource,host:SoftwarePlaybackHost){
    if(state.loading||state.busy)return;
    release();
    launch={platform,source,host};
    const {signal,metrics}=sessions.start();
    update({...idle,errorStack:undefined,loading:true,status:'正在加载…',title:source.name,metrics,diagnostics:undefined,softwareId:undefined});
    try{
      const current=await openSoftware(platform,source,{
        ...host,signal,metrics,
        resize(width,height){if(!signal.aborted)update({size:[width,height]});},
        ready(title,softwareId,diagnostics){if(!signal.aborted)update({title,softwareId,diagnostics});},
        end(text,stack){if(!signal.aborted)stop(text,stack);},
        note(status){if(!signal.aborted)update({status});},
        artStatus(artStatus){if(!signal.aborted)update({artStatus});},
      });
      if(signal.aborted)return;
      player=current;
      if(platform==='nes')detachSlots=slots.connect(current);
      update({active:true,loading:false,status:'运行中'});
    }catch(error){
      if(signal.aborted)return;
      metrics.finish('failed');
      stop(error instanceof Error?error.message:String(error),error instanceof Error?error.stack:undefined);
    }
  }
  return {
    player:{get current(){return player;}},
    slots,
    getSnapshot:()=>state,
    subscribe(listener){
      listeners.add(listener);
      return ()=>{listeners.delete(listener);};
    },
    start,flushSaves:flushSoftwareSaves,
    async restart(){
      if(launch&&state.active)await start(launch.platform,launch.source,launch.host);
    },
    setPaused(paused){
      if(!player||state.busy||paused===state.paused)return;
      if(paused)player.pause();else player.resume();
      update({paused,status:paused?'已暂停':'运行中'});
    },
    setFastForward(fast){
      if(!player?.setFastForward||state.busy||fast===state.fast)return;
      player.setFastForward(fast);
      update({fast});
    },
    stop,
  };
}

/** Fields shared by the default debug report and standalone hosts. */
export function softwareDebugFields(platform:SoftwarePlatform,state:SoftwarePlaybackState,options:{
  preferences:RuntimePreferences; policy?:HandsetAppPolicy; image:string; screenVisible?:boolean;
}){
  const {active,fast,diagnostics}=state;
  const {preferences,policy,image,screenVisible}=options;
  const {http:network,audio}=handsetAppAccess(platform,preferences,policy,{fastForward:fast});
  const fields:[string,string][]=[
    ['格式',platform==='java'?'JAR':platform.toUpperCase()],['画面',image],
    ['声音',!audio.allowed?'静音':audio.available?audio.volume+'%':'不可用'],
  ];
  if(diagnostics?.engine)fields.push(['内核版本',diagnostics.engine]);
  if(network.available)fields.push(['联网设置',network.enabled?'允许使用 HTTP 代理':'离线']);
  const pkg=diagnostics?.packageInfo;
  if(pkg?.name)fields.push(['安装包',pkg.name]);
  if(pkg?.version)fields.push(['软件版本',pkg.version]);
  if(pkg?.vendor)fields.push(['发布者',pkg.vendor]);
  if(pkg?.mainEntry)fields.push(['启动入口',pkg.mainEntry]);
  if(platform==='java'){
    fields.push(['累计分配预算',handsetMemory.javaAllocationBudget/1048576+' MiB']);
    if(diagnostics?.midlets)fields.push(['MIDlet 数量',String(diagnostics.midlets)]);
    if(active&&screenVisible!==undefined)fields.push(['界面',screenVisible?'LCDUI':'Canvas']);
  }else if(platform==='mrp'){
    fields.push(['主内存',handsetMemory.mrpMainRam/1048576+' MiB'],['附加内存',handsetMemory.mrpExtraRam/1048576+' MiB']);
  }else{
    fields.push(['运行速度',fast?'2×':'1×']);
    if(diagnostics?.cartridge){
      const {mapper,battery}=diagnostics.cartridge;
      fields.push(['Mapper',String(mapper)],['电池存档',battery?'支持':'无']);
    }
  }
  return fields;
}
