import {NesRenderer, type NesDisplay} from './nes-renderer';
import type {DisplayPreferences} from './handset/settings';
import type { RuntimeCore } from './core';
import { NesAudio } from './nes-audio';
export type NesSnapshot = { engine:string; state:unknown };
export type NesMessage = {type:string;stack?:string;message?:string;engine?:string;rgba?:Uint8ClampedArray;tiles?:Uint32Array;producedAt?:number;samples?:Float32Array;battery?:number[];info?:{mapper:number;battery:boolean};requestId?:number;snapshot?:NesSnapshot};
export class NesCore implements RuntimeCore {
  readonly id='nes';
  readonly capabilities={persistentData:true,snapshots:true,pointer:false};
  private worker?:Worker;
  private renderer?:NesRenderer;
  private ready?:{resolve:()=>void;reject:(error:Error)=>void};
  private requests=new Map<number,{resolve:(value:NesSnapshot|undefined)=>void;reject:(error:Error)=>void;timer:ReturnType<typeof setTimeout>}>();
  private serial=0;
  private timer?:ReturnType<typeof setTimeout>;
  private paused=false;
  constructor(private receive:(message:NesMessage)=>void,private audio:NesAudio){}
  async load(bytes:Uint8Array,options:{width:number;height:number;battery?:number[];display?:NesDisplay}) {
    this.dispose();this.paused=false;
    // Resolve initial atlas decoding before the worker can emit video or PCM.
    // A later settings change still sends a live tiles message.
    let initial: {keys: string[]} | undefined;
    if (options.display) {
      const renderer = this.renderer = new NesRenderer(options.display, keys => {
        const selection = {keys};
        if (this.worker) this.worker.postMessage({type:'tiles', ...selection});
        else initial = selection;
      });
      if (renderer.prepared) {
        await renderer.prepared;
        if (this.renderer !== renderer) return;
      }
    }
    this.worker=new Worker(new URL('../core/nes/nes-worker.ts',import.meta.url),{type:'module'});
    this.worker.onmessage=({data}:MessageEvent<NesMessage>)=>{
      if(data.type==='error'){this.fail(new Error(data.message||'NES 内核运行失败'),data.stack);return;}
      if(data.type==='ready'){clearTimeout(this.timer);this.ready?.resolve();this.ready=undefined;}
      if((data.type==='result'||data.type==='requestError')&&data.requestId!==undefined){
        const request=this.requests.get(data.requestId);
        if(!request)return;
        clearTimeout(request.timer);
        this.requests.delete(data.requestId);
        if(data.type==='requestError')request.reject(new Error(data.message||'NES 存档操作失败'));
        else request.resolve(data.snapshot);
        return;
      }
      if(data.type==='frame'){if(this.paused)return;if(data.samples)this.audio.push(data.samples);}
      if (data.rgba) this.renderer?.frame(data.rgba, data.tiles, data.producedAt);
      this.receive(data);
    };
    this.worker.onerror=event=>this.fail(new Error(event.message||'NES 内核加载失败'));
    const ready=new Promise<void>((resolve,reject)=>{this.ready={resolve,reject};this.timer=setTimeout(()=>this.fail(new Error('NES 内核启动超时')),15000);});
    this.worker.postMessage({type:'load',bytes,battery:options.battery,...initial});
    return ready;
  }
  private fail(error:Error,stack=error.stack){this.dispose(error);this.receive({type:'error',message:error.message,stack});}
  private request(type:string,snapshot?:NesSnapshot){
    const worker=this.worker;
    if(!worker)return Promise.reject(new Error('游戏尚未运行'));
    const requestId=++this.serial;
    return new Promise<NesSnapshot|undefined>((resolve,reject)=>{
      const timer=setTimeout(()=>{this.requests.delete(requestId);reject(new Error('NES 存档操作超时'));},5000);
      this.requests.set(requestId,{resolve,reject,timer});
      try{worker.postMessage({type,requestId,snapshot});}
      catch(error){clearTimeout(timer);this.requests.delete(requestId);reject(error);}
    });
  }
  snapshot(){return this.request('snapshot') as Promise<NesSnapshot>;}
  async restore(snapshot:NesSnapshot){await this.request('restore',snapshot);this.audio.clear();}
  input(key:number,pressed:boolean){this.worker?.postMessage({type:'input',key,pressed});}
  setImageMode(mode:DisplayPreferences['imageMode']){this.renderer?.setImageMode(mode);}
  setFastForward(enabled:boolean){this.audio.clear();this.worker?.postMessage({type:'fastForward',enabled});}
  start(){this.resume();}
  pause(){this.paused=true;this.audio.clear();this.worker?.postMessage({type:'pause'});this.renderer?.flush();}
  resume(){this.paused=false;this.worker?.postMessage({type:'resume'});}
  stop(){this.dispose();}
  dispose(error=new Error('NES 运行已结束')){
    clearTimeout(this.timer);this.ready?.reject(error);this.ready=undefined;
    this.worker?.terminate();this.worker=undefined;this.audio.clear();
    this.renderer?.dispose();this.renderer=undefined;
    for(const request of this.requests.values()){clearTimeout(request.timer);request.reject(error);}this.requests.clear();
  }
}
