import type {PackageInfo} from '../core/package-info';
import type {SessionProgress} from './player/session-metrics';
import type {HttpBridgeOption} from './http-bridge';
import type {TextInputRequest} from './ui';
import type {LcdPage} from '../core/handset/lcd-ui.js';
import type {RuntimeCore} from './core';
import {AudioEngine} from './audio.js';
import {HandsetVibration} from './handset/vibration.js';
export type MrpDrawing={kind:'text'|'rect'|'bitmap';x:number;y:number;rect:number[];background:Uint8ClampedArray;mask?:Uint8Array;text?:string;advances?:Uint8Array;ascent?:number;font?:string;color?:string;width?:number;height?:number;rgba?:Uint8ClampedArray;transform?:number[]};
export type MrpFrame={width:number;height:number;drawings?:MrpDrawing[];texts?:MrpDrawing[]} & (
  {rgba:Uint8ClampedArray;system?:LcdPage} | {system:LcdPage;rgba?:undefined}
);
export type MrpMessage = { progress?:SessionProgress;packageInfo?:PackageInfo;type:string;editor?:TextInputRequest|null;title?:string;version?:string;stack?:string;message?:string;requestId?:number;ms?:number;expires?:number;stores?:Record<string,unknown>;payload?:MrpFrame;audio?:unknown};
export class MrpCore implements RuntimeCore {
  readonly id='mrp';
  readonly capabilities={persistentData:true,snapshots:false,pointer:true};
  private worker?:Worker;
  private vibration?:HandsetVibration;
  private cancelLoad?:()=>void;
  constructor(private receive:(message:MrpMessage)=>void,private audio:AudioEngine){}
  // Only opt into model-only system frames with a DOM-backed MrpRenderer.
  // Other hosts keep the original RGBA frame contract.
  load(bytes:Uint8Array,options:{reportProgress?:boolean;includePackageInfo?:boolean;language?:string;width:number;height:number;autoResolution?:boolean;vibration?:boolean;lcdPages?:boolean;stores?:Record<string,unknown>;entry?:string;httpBridge?:HttpBridgeOption}):Promise<void>{
    this.dispose();
    const worker=new Worker(new URL('../core/mrp/mrp-worker.ts',import.meta.url),{type:'module'});this.worker=worker;
    const vibration=this.vibration=new HandsetVibration();
    this.audio.beginSession((status:{error?:string})=>{
      if(this.worker===worker&&status.error)this.receive({type:'log',message:'MRP 声音播放失败：'+status.error});
    });
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{reject(new Error('MRP 内核启动超时'));this.dispose();},20000);
      const finish=(error?:Error)=>{clearTimeout(timeout);this.cancelLoad=undefined;error?reject(error):resolve();};
      this.cancelLoad=()=>finish(new DOMException('MRP 加载已取消','AbortError'));
      worker.onmessage=({data}:MessageEvent<MrpMessage>)=>{
        if(this.worker!==worker)return;
        if(data.type==='vibrate'){
          const accepted=typeof data.ms==='number'&&typeof data.expires==='number'&&Date.now()<=data.expires&&vibration.request(data.ms);
          worker.postMessage({type:'vibrationResult',requestId:data.requestId,accepted});
          return;
        }
        if(data.type==='audio'){this.audio.handle(data.audio);return;}
        if(data.type==='error'||data.type==='exited')vibration.enable(false);
        if(data.type==='ready')finish();
        if(data.type==='error'){finish(new Error(data.message||'MRP 执行失败'));this.audio.clear();}
        if(data.type==='exited'){finish(new Error('MRP 软件在启动期间退出'));this.audio.clear();}
        this.receive(data);
      };
      worker.onerror=event=>{if(this.worker!==worker)return;vibration.enable(false);const message=event.message||'MRP Worker 加载失败';finish(new Error(message));this.receive({type:'error',message});};
      worker.postMessage({type:'load',bytes,...options,vibration:vibration.enable(options.vibration===true),language:options.language||document.documentElement.lang||navigator.language});
    });
  }
  start(){this.resume();}
  input(key:number,pressed:boolean){this.worker?.postMessage({type:'input',key,pressed});}
  pointer(name:string,x:number,y:number){this.worker?.postMessage({type:'pointer',name,x,y});}
  editResult(id:number,accepted:boolean,value:string){this.worker?.postMessage({type:'editResult',result:{id,accepted,value}});}
  redraw(){this.worker?.postMessage({type:'redraw'});}
  setVibration(enabled:boolean){this.worker?.postMessage({type:'vibrationSetting',enabled:this.vibration?.enable(enabled)});}
  pause(){this.vibration?.pause(true);this.worker?.postMessage({type:'pause'});this.audio.pause();}
  resume(){this.vibration?.pause(false);this.worker?.postMessage({type:'resume'});this.audio.resume();}
  storeResult(requestId:number,error?:unknown){this.worker?.postMessage({type:'storeResult',requestId,...error!==undefined?{error:error instanceof Error?error.message:String(error)}:{}});}
  stop(){this.dispose();}
  dispose(){this.cancelLoad?.();this.cancelLoad=undefined;this.vibration?.enable(false);this.vibration=undefined;this.worker?.terminate();this.worker=undefined;this.audio.clear();}
}
