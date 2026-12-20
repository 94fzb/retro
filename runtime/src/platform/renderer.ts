import {VideoLayer} from './video.js';
import { paintCommand } from './drawing.js';
import { ImageEnhancer } from './image-enhancer.js';
import { visibleImageRegion } from './image-region.js';
import { identifyRgba, type HdTexturePack, type HdImagePack } from './hd-image-pack.js';
import {normalizeImageMode} from './handset/settings.js';
export class Renderer {
  private video?:VideoLayer;
  declare canvas: HTMLCanvasElement;
  declare ctx: CanvasRenderingContext2D;
  declare width: number;
  declare height: number;
  declare scale: number;
  declare images: Map<any, any>;
  declare mutableImages: Set<any>;
  declare createCanvas: (w: number, h: number) => HTMLCanvasElement;
  declare decodeImage: (bytes: Uint8Array<ArrayBuffer>) => Promise<ImageBitmap>;
  declare disposed: boolean;
  declare imageMode: string;
  declare protectSmall: boolean;
  declare enhancer: ImageEnhancer;
  declare displayBuffers: Map<any, any>;
  declare bufferBytes: number;
  declare maxBufferBytes: number;
  declare imagePack: any;
  declare imageKeys: Map<any, any>;
  declare imageTokens: Map<any, any>;

  constructor(canvas: HTMLCanvasElement,{
    createCanvas=(w: number,h: number)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c;},
    decodeImage=(bytes: Uint8Array<ArrayBuffer>)=>createImageBitmap(new Blob([bytes])),
    createProcessor=undefined,onEnhanced=()=>{},onFilterError=(message: string)=>{},maxBufferBytes=32*1024*1024,imagePack=null as (HdTexturePack & Pick<HdImagePack,'beginFrame'|'getFill'|'fillSourceHashes'>)|null,
  }={}){
    this.canvas=canvas;this.ctx=canvas.getContext('2d')!;this.width=canvas.width;this.height=canvas.height;this.scale=1;this.images=new Map();this.mutableImages=new Set();this.createCanvas=createCanvas;this.decodeImage=decodeImage;this.disposed=false;this.imageMode='original';this.protectSmall=true;
    this.enhancer=new ImageEnhancer({createCanvas,createProcessor,onReady:onEnhanced,onError:onFilterError});
    this.displayBuffers=new Map();this.bufferBytes=0;this.maxBufferBytes=maxBufferBytes;
    this.imagePack=imagePack;this.imageKeys=new Map();this.imageTokens=new Map();
  }
  setImageMode(mode: string,protectSmall=true){
    mode=normalizeImageMode(mode);
    if(this.imageMode!==mode||this.protectSmall!==protectSmall){this.imageMode=mode;this.protectSmall=protectSmall;this.enhancer.clear();this.clearBuffers();}
  }
  resize(scale: number){
    scale=Math.max(1,Math.min(8,Math.round(scale)));if(this.disposed||scale===this.scale)return;
    this.enhancer.clear();
    const previous=this.createCanvas(this.canvas.width,this.canvas.height);previous.getContext('2d')!.drawImage(this.canvas,0,0);
    this.scale=scale;this.canvas.width=this.width*scale;this.canvas.height=this.height*scale;
    if(scale===1)this.clearBuffers();
    this.ctx=this.canvas.getContext('2d')!;this.ctx.imageSmoothingEnabled=false;
    this.ctx.drawImage(previous,0,0,this.canvas.width,this.canvas.height);
    this.ctx.setTransform(scale,0,0,scale,0,0);
  }
  image(id: number|undefined,payload: any){
    if(id===undefined)return;
    this.enhancer.invalidate(id);this.mutableImages.delete(id);
    this.imageKeys.delete(id);const token={};this.imageTokens.set(id,token);
    this.dropBuffer(id);
    const previous=this.images.get(id);previous?.then((image: any)=>image.close?.(),()=>{});
    if(payload.release){this.images.delete(id);this.imageTokens.delete(id);return;}
    if(!payload.bytes&&!payload.rgba)this.mutableImages.add(id);
    const task=(async()=>{
      if(payload.bytes){
        const image=await this.decodeImage(payload.bytes);
        const key=await this.imagePack?.identify(payload.bytes,image.width,image.height);
        if(!this.disposed&&this.imageTokens.get(id)===token&&key)this.imageKeys.set(id,key);
        if(this.disposed)image.close?.();return image;
      }
      const canvas=this.createCanvas(payload.width,payload.height),ctx=canvas.getContext('2d')!;
      if(payload.rgba){
        const data=ctx.createImageData(payload.width,payload.height);data.data.set(payload.rgba);ctx.putImageData(data,0,0);
        // createRGBImage can publish a palette-swapped immutable source. Its
        // exact native RGBA fingerprint is distinct from encoded PNG identity.
        const key=this.imagePack ? await identifyRgba(this.imagePack,payload.rgba,payload.width,payload.height) : null;
        if(!this.disposed&&this.imageTokens.get(id)===token&&key)this.imageKeys.set(id,key);
      }
      else{ctx.fillStyle='#ffffff';ctx.fillRect(0,0,payload.width,payload.height);}
      return canvas;
    })();
    task.catch(()=>{});this.images.set(id,task);
  }
  dropBuffer(id: number){const entry=this.displayBuffers.get(id);if(entry){this.bufferBytes-=entry.bytes;this.displayBuffers.delete(id);}}
  clearBuffers(){this.displayBuffers.clear();this.bufferBytes=0;}
  buffer(id: number,source: any,create=false){
    if(this.scale===1)return null;
    let entry=this.displayBuffers.get(id);const factor=Math.min(4,this.scale);
    if(entry?.factor===factor){this.displayBuffers.delete(id);this.displayBuffers.set(id,entry);return entry;}
    if(!entry&&!create)return null;
    const bytes=source.width*source.height*factor*factor*4;
    if(bytes>this.maxBufferBytes){this.dropBuffer(id);return null;}
    const previous=entry?.source||source;this.dropBuffer(id);
    while(this.displayBuffers.size&&(this.bufferBytes+bytes>this.maxBufferBytes||this.displayBuffers.size>=128))this.dropBuffer(this.displayBuffers.keys().next().value);
    const canvas=this.createCanvas(source.width*factor,source.height*factor),ctx=canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled=false;ctx.drawImage(previous,0,0,canvas.width,canvas.height);ctx.setTransform(factor,0,0,factor,0,0);
    entry={source:canvas,factor,bytes};this.displayBuffers.set(id,entry);this.bufferBytes+=bytes;return entry;
  }
  displayImage(command: any,source: any,scale: number,width: number,height: number){
    let drawing=command,imageScale=1;
    if(!source)return {drawing,source,imageScale};
    const buffer=this.buffer(command.args[0],source);
    if(buffer)return {drawing,source:buffer.source,imageScale:buffer.factor};
    if(this.imageMode!=='original'&&scale>1&&!this.mutableImages.has(command.args[0])){
      const a=command.args;
      let region=command.op==='drawImage'?[0,0,a[1],a[2]]:a.slice(1,5),mode='xbr';
      // Reviewed HD sprites include small icons/glyphs. The size heuristic
      // protects only images that would otherwise use approximate filtering.
      const prepared=this.imageMode==='hd'?this.imagePack?.get(this.imageKeys.get(a[0]),region):null;
      if(!prepared&&this.protectSmall){
        const visible=visibleImageRegion(command,width,height);
        if(!visible)return {drawing,source,imageScale};
        // This is deliberately a size heuristic, not OCR or font recognition.
        if(visible.region[2]<=24&&visible.region[3]<=24){region=visible.region;drawing=visible.command;mode='pixel';}
      }
      const enhanced=prepared||this.enhancer.get(source,a[0],region,Math.min(4,scale),mode);
      if(enhanced){source=enhanced.source;imageScale=enhanced.factor;if(drawing.op==='drawRegion'&&!enhanced.atlas)drawing={...drawing,args:[a[0],0,0,...drawing.args.slice(3)]};}
    }
    return {drawing,source,imageScale};
  }
  async frame(commands: any, onScreenPaint?: () => void){
    let screenPainted = false;
    if(this.imageMode==='hd'&&this.scale>1&&this.imagePack){
      const ids=[...new Set(commands.filter((c: any)=>c.op==='drawImage'||c.op==='drawRegion').map((c: any)=>c.args[0]))];
      await Promise.all(ids.map(id=>this.images.get(id)));
      await this.imagePack.preload();
      const hashes=new Set(ids.map(id=>this.imageKeys.get(id)).filter(Boolean));
      for(const hash of this.imagePack.fillSourceHashes?.(commands)||[])hashes.add(hash);
      await this.imagePack.load(hashes);
      this.imagePack.beginFrame?.(commands);
    }
    for(const command of commands){
      if(command.op==='video'&&!this.disposed){(this.video??=new VideoLayer(this.canvas,()=>this.scale)).command(command);continue;}
      if(this.disposed)return;
      let source=['drawImage','drawRegion'].includes(command.op)?await this.images.get(command.args[0]):null;
      const target=command.target?await this.images.get(command.target):this.canvas;
      if(!target)throw new Error('图片缓冲不存在：'+command.target);
      if(['drawImage','drawRegion'].includes(command.op)&&!source)throw new Error('图片资源不存在：'+command.args[0]);
      if(this.disposed)return;
      if(command.target&&!this.mutableImages.has(command.target)){this.mutableImages.add(command.target);this.enhancer.invalidate(command.target);this.imageKeys.delete(command.target);}
      // Keep the Java-visible image at its original size. A separate bounded
      // display buffer preserves text/vector detail through double buffering.
      const buffer=command.target?this.buffer(command.target,target,true):null;
      if(command.target)paintCommand(target.getContext('2d')!,command,source,this.createCanvas);
      if(!command.target||buffer){
        const scale=buffer?.factor||this.scale;
        let display=this.displayImage(command,source,scale,command.target?target.width:this.width,command.target?target.height:this.height);
        const fill=this.imageMode==='hd'&&scale>1?this.imagePack?.getFill?.(command):null;
        if(fill){const [x,y,w,h]=command.args;display={drawing:{...command,op:fill.offsetY===undefined?'drawImage':'drawTexture',args:fill.offsetY===undefined?[0,w,h,x,y,20]:[x,y,w,h,fill.offsetY,fill.mirror]},source:fill.source,imageScale:fill.factor};}
        if(!command.target)screenPainted=true;
        paintCommand((buffer?.source||target).getContext('2d')!,display.drawing,display.source,this.createCanvas,display.imageScale,scale);
      }
    }
    this.video?.paint();if(screenPainted)onScreenPaint?.();
  }
  dispose(){this.video?.dispose();this.disposed=true;this.enhancer.dispose();this.imagePack?.dispose();this.imageKeys.clear();this.imageTokens.clear();this.clearBuffers();for(const p of this.images.values())p.then((i: any)=>i.close?.(),()=>{});this.images.clear();this.mutableImages.clear();}
}
