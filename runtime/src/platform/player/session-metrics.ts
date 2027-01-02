// SPDX-License-Identifier: MIT
import {systemClock,type HandsetClock} from '../../core/handset/clock';
import type {MemoryUsage} from '../../core/handset/memory';
import type {BatteryState} from '../../core/handset/devices';
import {observePageVisibility} from '../handset/visibility';

export type SessionOutcome='cancelled'|'stopped'|'exited'|'failed';
export interface SessionProgress {
  /** Last reported count, not an estimate of current throughput. */
  instructions?:number;
  /** Java ME cumulative allocation charge. Freed objects do not refund the budget. */
  allocatedBytes?:number;
  /** MRP allocator reservations, excluding code, stack and extended RAM. */
  appHeap?:MemoryUsage;
  ram?:MemoryUsage;
  heap?:MemoryUsage;
  /** Source only. Do not include a user's charge level in a copied report. */
  batterySource?:BatteryState['source'];
  /** Configured access, independent of whether an application has opened a file. */
  cardAccess?:'private'|'shared'|'on-demand';
  /** FAT snapshot block bytes at mount. Excludes the filesystem, guest RAM,
   * pending writes and browser overhead. Never report file names or paths. */
  cardMountBytes?:number;
  /** Web Audio graph status. Even a running context can be silent. */
  audioOutput?:'unavailable'|'muted'|'waiting'|'running'|'paused';
}

/** Milestones are independent offsets from launch in active foreground ms.
 * A splash may precede ready. A missing milestone never implies success. */
export interface SessionSnapshot extends SessionProgress {
  loadedMs?:number;
  readyMs?:number;
  firstFrameMs?:number;
  interactiveMs?:number;
  activeMs:number;
  inactiveMs:number;
  paused:boolean;
  hidden:boolean;
  waiting:boolean;
  frames:number;
  fps?:number;
  outcome?:SessionOutcome;
}

export interface SessionMetrics {
  getSnapshot():Readonly<SessionSnapshot>;
  subscribe(listener:()=>void):()=>void;
  loaded():void;
  ready():void;
  interactive():void;
  paint():void;
  pause(value:boolean):void;
  waiting(value:boolean):void;
  progress(sample:SessionProgress):void;
  finish(outcome:SessionOutcome):void;
}

/** One observer per launch. Never drives guest scheduling, storage or timeouts.
 * Snapshots change only on transitions and at most once per second for counters. */
export function createSessionMetrics(signal:AbortSignal,clock:HandsetClock=systemClock):SessionMetrics {
  const state:SessionSnapshot={activeMs:0,inactiveMs:0,frames:0,hidden:false,waiting:false,paused:false};
  const listeners=new Set<()=>void>();
  let snapshot:Readonly<SessionSnapshot>={...state};
  let last=clock.monotonicMs(),sampleAt=last,sampleFrames=0;
  let timer:ReturnType<typeof setInterval>|undefined,pending:number|undefined;
  let detach:(()=>void)|undefined;
  const suspended=()=>state.hidden||state.paused||state.waiting;
  function update(){
    const now=clock.monotonicMs();
    const delta=now-last;
    if(suspended())state.inactiveMs+=delta;
    else state.activeMs+=delta;
    last=now;
  }
  function publish(){
    snapshot={...state};
    for(const listener of listeners){
      try{listener();}catch(error){globalThis.reportError?.(error);}
    }
  }
  function mark(key:'loadedMs'|'readyMs'|'firstFrameMs'|'interactiveMs'){
    if(state.outcome||state[key]!==undefined)return;
    update();
    state[key]=state.activeMs;
    publish();
  }
  function sample(){
    if(state.outcome||suspended())return;
    update();
    const elapsed=last-sampleAt;
    if(elapsed>0&&state.firstFrameMs!==undefined)state.fps=Math.round(1000*sampleFrames/elapsed);
    sampleAt=last;
    sampleFrames=0;
    publish();
  }
  function resetSampling(){
    clearInterval(timer);
    if(pending!==undefined)cancelAnimationFrame(pending);
    pending=undefined;
    sampleFrames=0;
    sampleAt=last;
    if(!state.outcome&&!suspended())timer=setInterval(sample,1000);
  }
  function set(key:'paused'|'waiting'|'hidden',value:boolean){
    if(state.outcome||state[key]===value)return;
    update();
    state[key]=value;
    state.fps=suspended()?0:undefined;
    resetSampling();
    publish();
  }
  function finish(outcome:SessionOutcome){
    if(state.outcome)return;
    update();
    state.outcome=outcome;
    resetSampling();
    detach?.();
    signal.removeEventListener('abort',abort);
    publish();
    listeners.clear();
  }
  const abort=()=>finish(state.interactiveMs===undefined?'cancelled':'stopped');
  if(signal.aborted)abort();
  else{
    signal.addEventListener('abort',abort,{once:true});
    if(typeof document!=='undefined')detach=observePageVisibility(value=>set('hidden',value));
    resetSampling();
  }
  return {
    getSnapshot:()=>snapshot,
    subscribe(listener){
      if(!state.outcome)listeners.add(listener);
      return ()=>{listeners.delete(listener);};
    },
    loaded:()=>mark('loadedMs'),
    ready:()=>mark('readyMs'),
    interactive:()=>mark('interactiveMs'),
    pause:value=>set('paused',value),
    waiting:value=>set('waiting',value),
    progress({instructions,allocatedBytes,appHeap,ram,heap,batterySource,cardAccess,cardMountBytes,audioOutput}){
      if(state.outcome)return;
      if(instructions!==undefined)state.instructions=instructions;
      if(allocatedBytes!==undefined)state.allocatedBytes=allocatedBytes;
      if(appHeap)state.appHeap=appHeap;
      if(ram)state.ram=ram;
      if(heap)state.heap=heap;
      if(batterySource)state.batterySource=batterySource;
      if(cardAccess)state.cardAccess=cardAccess;
      if(cardMountBytes!==undefined)state.cardMountBytes=cardMountBytes;
      if(audioOutput)state.audioOutput=audioOutput;
    },
    paint(){
      if(state.outcome||suspended())return;
      mark('firstFrameMs');
      // Multiple canvas writes within one browser refresh count only once.
      if(state.outcome||suspended()||pending!==undefined)return;
      if(typeof requestAnimationFrame!=='function'){
        state.frames++;
        sampleFrames++;
        return;
      }
      pending=requestAnimationFrame(()=>{
        pending=undefined;
        state.frames++;
        sampleFrames++;
      });
    },
    finish,
  };
}

/** One active launch per player. Stopping keeps the final diagnostic snapshot
 * available while every later launch gets a fresh signal and observer. */
export function createSessionController(){
  let current:AbortController|undefined;
  function stop(){
    const previous=current;
    current=undefined;
    previous?.abort();
  }
  return {
    get active(){return !!current;},
    start(){
      stop();
      current=new AbortController();
      const {signal}=current;
      return {signal,metrics:createSessionMetrics(signal)};
    },
    stop,
  };
}
