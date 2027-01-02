import type {PackageInfo} from '../core/package-info';
import type {BatteryState} from '../core/handset/devices';
import type {SessionProgress} from './player/session-metrics';
import type {HttpBridgeOption} from './http-bridge';
import type { RuntimeCore } from './core';
import type { UIScreen, UIInput } from './ui';
import { AudioEngine } from './audio.js';
import {HandsetVibration} from './handset/vibration';
export interface RingtoneResource {name: string; size: number; url: string}
export type Midlet = { name: string; entry: string; icon: string };
export type PhoneFile = {directory:boolean;hidden:boolean;readable:boolean;writable:boolean;modified:number;data?:Uint8Array};
export type PhoneFiles = Record<string,PhoneFile>;
export type MidpViewport = {height:number;title:string};
export type RuntimeMessage = { progress?:SessionProgress; packageInfo?:PackageInfo; type: string; viewport?:MidpViewport|null; ui?: UIScreen|null; version?: string; title?: string; stack?:string;message?: string; status?: number; reason?: string; commands?: unknown[]; stores?: Record<string, unknown>; files?: PhoneFiles; requestId?: number; id?: number; payload?: {width:number;height:number;bytes?:Uint8Array;rgba?:Uint8ClampedArray}; midlets?: Midlet[] };

export class J2meCore implements RuntimeCore {
  readonly id = 'j2me';
  readonly capabilities = { persistentData: true, snapshots: false, pointer: true };
  private worker?: Worker;
  private vibration?:HandsetVibration;
  private m3gHD = false;
  setM3gHD(enabled: boolean, textures?:import('../core/j2me/m3g-texture').M3gTextures) {
    if(this.m3gHD===enabled)return;
    this.m3gHD=enabled;
    this.worker?.postMessage({type:'m3gHD',enabled,textures});
  }
  constructor(private receive: (message: RuntimeMessage) => void, private audio: AudioEngine) {}
  async load(bytes: Uint8Array, options: { autoResolution?:boolean; reportProgress?:boolean; battery?:BatteryState; includePackageInfo?:boolean; language?:string; m3gHD?:boolean; m3gTextures?:import('../core/j2me/m3g-texture').M3gTextures; width: number; height: number; midlet?: string; jad?:string; stores?: Record<string, unknown>; files?:PhoneFiles; sharedCardId?:string; profile?: string; httpBridge?: HttpBridgeOption; vibration?:boolean; ringtones?: RingtoneResource[] }) {
    this.dispose();this.m3gHD=options.m3gHD===true;
    this.worker = new Worker(new URL('../core/j2me/worker.ts', import.meta.url), { type: 'module' });
    this.audio.beginSession((status: unknown) => this.worker?.postMessage({ type: 'audioStatus', status }));
    const worker=this.worker;
    const motor=this.vibration=options.vibration===true&&typeof globalThis.navigator?.vibrate==='function'
      ?new HandsetVibration():undefined;
    this.worker.onmessage = event => {
      if(this.worker!==worker)return;
      if(event.data.type==='vibrate'){
        const {requestId,ms,expires}=event.data;
        const accepted=typeof expires==='number'&&Date.now()<=expires&&motor?.request(ms)===true;
        worker.postMessage({type:'vibrationResult',requestId,accepted});
        return;
      }
      if(event.data.type==='frame')for(const command of event.data.commands){
        if(command.op==='video')command.report=(status:unknown)=>{
          if(this.worker===worker)worker.postMessage({type:'audioStatus',status});
        };
      }
      if(event.data.type === 'audio') { this.audio.handle(event.data.audio); return; }
      if(event.data.type === 'error' || event.data.type === 'exited'){
        motor?.enable(false);
        this.audio.clear();
      }
      this.receive(event.data);
    };
    this.worker.onerror = event => {
      if(this.worker!==worker)return;
      motor?.enable(false);
      this.receive({ type: 'error', message: event.message || '运行内核加载失败' });
    };
    this.worker.postMessage({type:'load',bytes,...options,vibration:motor?.enable(true)??false,language:options.language||document.documentElement.lang||navigator.language});
  }
  start() { this.resume(); }
  setBattery(battery:BatteryState){this.worker?.postMessage({type:'battery',battery});}
  pause() { this.vibration?.pause(true);this.audio.pause(); this.worker?.postMessage({ type: 'pause' }); }
  resume() { this.vibration?.pause(false);this.worker?.postMessage({ type: 'resume' }); this.audio.resume(); }
  input(key: number, pressed: boolean) { this.worker?.postMessage({ type: 'input', key, pressed }); }
  uiInput(input: UIInput) { this.worker?.postMessage({ type:'uiInput', input }); }
  command(index: number) { this.worker?.postMessage({ type: 'command', index }); }
  pointer(name: string, x: number, y: number) { this.worker?.postMessage({ type: 'pointer', name, x, y }); }
  storeResult(requestId:number,error?:unknown,kind='storeResult') {
    this.worker?.postMessage({type:kind,requestId,...error!==undefined?{error:error instanceof Error?(error.message||String(error)):String(error),errorName:error instanceof Error?error.name:'Error'}:{}});
  }
  stop() { this.dispose(); }
  dispose() { this.vibration?.enable(false);this.vibration=undefined;this.worker?.terminate(); this.worker = undefined; this.audio.clear(); }
}
