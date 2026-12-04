import {documentFontFaces} from './handset/font-faces';
import type {HttpBridgeOption} from './http-bridge';
import type {TextInputRequest} from './ui';
import type {RuntimeCore} from './core';
import {AudioEngine} from './audio.js';
export type MrpDrawing={kind:'text'|'rect'|'bitmap';x:number;y:number;rect:number[];background:Uint8ClampedArray;mask?:Uint8Array;text?:string;font?:string;color?:string;width?:number;height?:number;rgba?:Uint8ClampedArray;transform?:number[]};
export type MrpMessage={type:string;editor?:TextInputRequest|null;title?:string;version?:string;message?:string;requestId?:number;stores?:Record<string,unknown>;payload?:{width:number;height:number;rgba:Uint8ClampedArray;drawings?:MrpDrawing[];texts?:MrpDrawing[]};audio?:unknown};
export class MrpCore implements RuntimeCore {
  readonly id='mrp';
  readonly capabilities={persistentData:true,snapshots:false,pointer:true};
  private worker?:Worker;
  private cancelLoad?:()=>void;
  constructor(private receive:(message:MrpMessage)=>void,private audio:AudioEngine){}
  load(bytes:Uint8Array,options:{width:number;height:number;stores?:Record<string,unknown>;entry?:string;httpBridge?:HttpBridgeOption}):Promise<void>{
    this.dispose();
    const worker=new Worker(new URL('../core/mrp/mrp-worker.ts',import.meta.url),{type:'module'});this.worker=worker;
    this.audio.beginSession((status:{error?:string})=>{
      if(this.worker===worker&&status.error)this.receive({type:'log',message:'MRP 声音播放失败：'+status.error});
    });
    return new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>{reject(new Error('MRP 内核启动超时'));this.dispose();},20000);
      const finish=(error?:Error)=>{clearTimeout(timeout);this.cancelLoad=undefined;error?reject(error):resolve();};
      this.cancelLoad=()=>finish(new DOMException('MRP 加载已取消','AbortError'));
      worker.onmessage=({data}:MessageEvent<MrpMessage>)=>{
        if(this.worker!==worker)return;
        if(data.type==='audio'){this.audio.handle(data.audio);return;}
        if(data.type==='ready')finish();
        if(data.type==='error'){finish(new Error(data.message||'MRP 执行失败'));this.audio.clear();}
        if(data.type==='exited'){finish(new Error('MRP 软件在启动期间退出'));this.audio.clear();}
        this.receive(data);
      };
      worker.onerror=event=>{if(this.worker!==worker)return;const message=event.message||'MRP Worker 加载失败';finish(new Error(message));this.receive({type:'error',message});};
      void documentFontFaces().then(fontFaces=>{
        if(this.worker===worker)worker.postMessage({type:'load',bytes,...options,fontFaces});
      }).catch(error=>{if(this.worker===worker)finish(error);});
    });
  }
  start(){this.resume();}
  input(key:number,pressed:boolean){this.worker?.postMessage({type:'input',key,pressed});}
  pointer(name:string,x:number,y:number){this.worker?.postMessage({type:'pointer',name,x,y});}
  editResult(id:number,accepted:boolean,value:string){this.worker?.postMessage({type:'editResult',result:{id,accepted,value}});}
  redraw(){this.worker?.postMessage({type:'redraw'});}
  pause(){this.worker?.postMessage({type:'pause'});this.audio.pause();}
  resume(){this.worker?.postMessage({type:'resume'});this.audio.resume();}
  storeResult(requestId:number,error?:unknown){this.worker?.postMessage({type:'storeResult',requestId,...error!==undefined?{error:error instanceof Error?error.message:String(error)}:{}});}
  stop(){this.dispose();}
  dispose(){this.cancelLoad?.();this.cancelLoad=undefined;this.worker?.terminate();this.worker=undefined;this.audio.clear();}
}
