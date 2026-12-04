import { upscalePixels } from './pixel-scaler.js';

function browserProcessor(){
  const worker=new Worker(new URL('./image-filter-worker.ts',import.meta.url),{type:'module'});
  let pending: any;
  worker.onmessage=({data})=>{const request=pending;pending=null;if(data.error)request?.reject(new Error(data.error));else request?.resolve(data);};
  worker.onerror=event=>{const request=pending;pending=null;request?.reject(new Error(event.message||'图片增强内核无法启动'));};
  return {
    process(data: any){return new Promise((resolve,reject)=>{pending={resolve,reject};worker.postMessage(data,[data.rgba.buffer]);});},
    dispose(){worker.terminate();pending?.reject(new Error('图片增强已关闭'));pending=null;},
  };
}

/** Non-blocking, bounded cache of individually cropped, immutable sprites. */
export class ImageEnhancer {
  declare createCanvas: any;
  declare createProcessor: any;
  declare onReady: any;
  declare onError: any;
  declare maxBytes: any;
  declare maxEntries: any;
  declare maxPending: any;
  declare entries: Map<any, any>;
  declare queue: any[];
  declare generation: number;
  declare bytes: number;
  declare running: boolean;
  declare failed: boolean;
  declare disposed: boolean;
  declare waiters: any[];
  declare hits: number;
  declare processed: number;
  declare processor: any;

  constructor({createCanvas,createProcessor=browserProcessor,onReady=()=>{},onError=()=>{},maxBytes=32*1024*1024,maxEntries=128,maxPending=24}: {createCanvas: any; createProcessor?: any; onReady?: any; onError?: any; maxBytes?: any; maxEntries?: any; maxPending?: any}){
    Object.assign(this,{createCanvas,createProcessor,onReady,onError,maxBytes,maxEntries,maxPending});
    this.entries=new Map();this.queue=[];this.generation=0;this.bytes=0;this.running=false;this.failed=false;this.disposed=false;this.waiters=[];
    this.hits=0;this.processed=0;
  }
  get(source: any,id: number,region: any,factor: number,mode='xbr'){
    if(this.disposed||this.failed)return null;
    const [x,y,width,height]=region;
    if(width<2||height<2||width>2048||height>2048||width*height>256*1024)return null;
    const key=[id,...region,factor,mode].join(':');let entry=this.entries.get(key);
    if(entry){
      this.entries.delete(key);this.entries.set(key,entry);
      if(entry.result)this.hits++;
      return entry.result||null;
    }
    const bytes=width*height*factor*factor*4;
    if(bytes>this.maxBytes)return null;
    // Small glyphs are cheap and often drawn into a buffer only once. Complete
    // them synchronously so that buffer doesn't retain the pre-filter bitmap.
    if(mode==='pixel'){
      if(width>24||height>24)return null;
      const crop=this.createCanvas(width,height),ctx=crop.getContext('2d');
      ctx.drawImage(source,x,y,width,height,0,0,width,height);
      const data=upscalePixels({rgba:ctx.getImageData(0,0,width,height).data,width,height,factor});
      const canvas=this.createCanvas(data.width,data.height),context=canvas.getContext('2d'),image=context.createImageData(data.width,data.height);
      image.data.set(data.rgba);context.putImageData(image,0,0);
      entry={id,key,bytes,result:{source:canvas,factor}};this.entries.set(key,entry);this.bytes+=bytes;this.processed++;this.trim();return entry.result;
    }
    if(this.queue.length+Number(this.running)>=this.maxPending)return null;
    entry={id,key,source,region,factor,bytes,result:null};this.entries.set(key,entry);this.queue.push(entry);
    void this.drain();return null;
  }
  async drain(){
    if(this.running||this.disposed||this.failed)return;
    const entry=this.queue.shift();if(!entry){this.settle();return;}
    const generation=this.generation;this.running=true;
    try{
      this.processor??=this.createProcessor();
      const [x,y,width,height]=entry.region,crop=this.createCanvas(width,height),ctx=crop.getContext('2d');
      // Crop before scaling: adjacent sprites in an atlas must never enter the kernel.
      ctx.drawImage(entry.source,x,y,width,height,0,0,width,height);
      const rgba=ctx.getImageData(0,0,width,height).data;
      const data=await this.processor.process({rgba,width,height,factor:entry.factor});
      if(generation!==this.generation||this.disposed)return;
      if(this.entries.get(entry.key)===entry){
        const canvas=this.createCanvas(data.width,data.height),context=canvas.getContext('2d'),image=context.createImageData(data.width,data.height);
        image.data.set(data.rgba);context.putImageData(image,0,0);entry.result={source:canvas,factor:entry.factor};entry.source=null;
        this.bytes+=entry.bytes;this.processed++;this.trim();this.onReady();
      }
    }catch(error){
      if(generation===this.generation&&!this.disposed){this.clear();this.failed=true;this.onError((error instanceof Error ? error.message : String(error)));}
    }finally{
      if(generation===this.generation){this.running=false;void this.drain();}
    }
  }
  trim(){
    for(const [key,entry] of this.entries){
      if(this.bytes<=this.maxBytes&&this.entries.size<=this.maxEntries)break;
      if(entry.result){this.entries.delete(key);this.bytes-=entry.bytes;}
    }
  }
  invalidate(id: number){
    for(const [key,entry] of this.entries)if(entry.id===id){this.entries.delete(key);if(entry.result)this.bytes-=entry.bytes;}
    this.queue=this.queue.filter((entry)=>entry.id!==id);
  }
  idle(){return this.running||this.queue.length?new Promise(resolve=>this.waiters.push(resolve)):Promise.resolve();}
  settle(){for(const resolve of this.waiters.splice(0))resolve();}
  clear(){
    this.generation++;this.processor?.dispose();this.processor=null;this.queue=[];this.entries.clear();this.bytes=0;this.running=false;this.failed=false;this.settle();
  }
  dispose(){this.clear();this.disposed=true;}
}
