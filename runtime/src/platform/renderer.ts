import {roundedBar,roundedOutline,menuTriangle} from './rounded-bar.js';
import {VideoLayer} from './video.js';
import { paintCommand, imagePosition } from './drawing.js';
import { ImageEnhancer } from './image-enhancer.js';
import { visibleImageRegion } from './image-region.js';
import { identifyRgba, type HdTexturePack, type HdImagePack } from './hd-image-pack.js';
import {normalizeImageMode} from './handset/settings.js';
import {displayTexture} from './handset/texture.js';
// MIDP fillRect uses integer coordinates. Clip in logical pixels before
// drawing so rows of gradients do not need individual Canvas clip paths.
function paintSolid(c:CanvasRenderingContext2D,command:any){
  const {args:[x,y,w,h],tx,ty,clip:[cx,cy,cw,ch],color}=command;
  const l=Math.max(cx,x+tx),t=Math.max(cy,y+ty);
  const r=Math.min(cx+cw,x+tx+w),b=Math.min(cy+ch,y+ty+h);
  if(r<=l||b<=t)return;
  c.save();
  c.fillStyle='#'+color.toString(16).padStart(6,'0');
  c.fillRect(l,t,r-l,b-t);
  c.restore();
}

function paintSprite(c:CanvasRenderingContext2D,command:any,source:CanvasImageSource,imageScale:number){
  const {op,args:a,clip,tx,ty}=command;
  // Screen sprites fully inside the clip need no path, transform or state
  // changes. Keep the full path for mirrored, cropped and self draws.
  if(op==='drawRegion' && a[5]===0 && source!==c.canvas &&
     !c.imageSmoothingEnabled && c.globalAlpha===1){
    const [,sx,sy,w,h,,x,y,anchor]=a;
    const [left,top]=imagePosition(x+tx,y+ty,w,h,anchor);
    if(w>0&&h>0&&left>=clip[0]&&top>=clip[1]&&
       left+w<=clip[0]+clip[2]&&top+h<=clip[1]+clip[3]){
      c.drawImage(source,sx*imageScale,sy*imageScale,w*imageScale,h*imageScale,left,top,w,h);
      return true;
    }
  }
  return false;
}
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
  // The visible canvas and its PNG export share one backing store. Guest
  // coordinates stay rooted at (0,0), including when restoring a larger LCD.
  setFrameSize(width:number,height:number){
    if(this.disposed || (width===this.width && height===this.height))return;
    const previous=this.createCanvas(this.canvas.width,this.canvas.height);
    previous.getContext('2d')!.drawImage(this.canvas,0,0);
    this.width=width;this.height=height;
    this.canvas.width=width*this.scale;this.canvas.height=height*this.scale;
    this.ctx=this.canvas.getContext('2d')!;
    this.ctx.imageSmoothingEnabled=false;
    this.ctx.drawImage(previous,0,0);
    this.ctx.setTransform(this.scale,0,0,this.scale,0,0);
  }
  private sharp=true;
  resize(scale: number,sharp=true){
    this.sharp=sharp;
    scale=Math.max(1,Math.min(8,Math.round(scale)));if(this.disposed||scale===this.scale)return;
    this.enhancer.clear();
    const previous=this.createCanvas(this.canvas.width,this.canvas.height);previous.getContext('2d')!.drawImage(this.canvas,0,0);
    this.scale=scale;this.canvas.width=this.width*scale;this.canvas.height=this.height*scale;
    if(scale===1)this.clearBuffers();
    this.ctx=this.canvas.getContext('2d')!;this.ctx.imageSmoothingEnabled=false;
    this.ctx.drawImage(previous,0,0,this.canvas.width,this.canvas.height);
    this.ctx.setTransform(scale,0,0,scale,0,0);
  }
  // Keep resolved images tied to their original promise. Reusing an ID
  // must never give a later frame pixels from an earlier decode.
  private readyImages=new WeakMap<Promise<any>,any>();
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
    task.then(image=>this.readyImages.set(task,image),()=>{});this.images.set(id,task);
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
      const display=displayTexture({
        source,id:a[0],region:command.op==='drawImage'?[0,0,a[1],a[2]]:a.slice(1,5),
        mode:this.imageMode,scale,protectSmall:this.protectSmall,pack:this.imagePack,
        key:this.imageKeys.get(a[0]),enhancer:this.enhancer,visible:()=>visibleImageRegion(command,width,height),
      });
      if(display){
        drawing=display.crop?.command??command;
        source=display.texture.source;
        imageScale=display.texture.factor;
        if(drawing.op==='drawRegion'&&!display.texture.atlas)drawing={...drawing,args:[a[0],0,0,...drawing.args.slice(3)]};
      }
    }
    return {drawing,source,imageScale};
  }
  // Replay only the foreground on a transparent display surface. Applying
  // opacity after compositing avoids seams between overlapping shapes.
  private async rgbLayer(commands:any[], command:any){
    const {start,end,opacity}=command.rgbLayer;
    const [,x,y,w,h]=command.args;
    const scale=Math.min(4,this.scale);
    const layer=this.createCanvas(w*scale,h*scale);
    const ctx=layer.getContext('2d')!;
    ctx.setTransform(scale,0,0,scale,0,0);
    for(let i=start;i<end;i++){
      const c=commands[i];
      let source=null;
      if(c.op==='drawImage'||c.op==='drawRegion'){
        if(this.mutableImages.has(c.args[0]))return false;
        source=await this.images.get(c.args[0]);
        if(!source || this.disposed)return false;
      }
      const part=this.displayImage(c,source,scale,w,h);
      paintCommand(ctx,part.drawing,part.source,this.createCanvas,part.imageScale,scale);
    }
    const c=this.ctx;
    c.save();
    try {
      const [left,top,width,height]=command.clip;
      c.beginPath();c.rect(left,top,width,height);c.clip();
      c.globalAlpha=opacity/255;
      c.drawImage(layer,x+command.tx,y+command.ty,w,h);
    }finally{c.restore();}
    return true;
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
    for(let i=0;i<commands.length;i++){
      let command=commands[i];
      // Only the default LCD clip grows with the visible framebuffer.
      // Preserve explicit setClip/clipRect and all offscreen image bounds.
      if(command.deviceClip && !command.target &&
          (this.width>command.clip[2] || this.height>command.clip[3]))
        command={...command,clip:[0,0,this.width,this.height]};
      if(this.sharp&&this.scale>1&&!command.target&&
         (command.op==='drawLine'||command.op==='fillRect')&&
         (commands[i+1]?.op==='drawLine'||commands[i+1]?.op==='fillRect')){
        const bar=command.op==='fillRect'&&roundedBar(commands,i);
        const shape=bar?{command:bar,count:5}:menuTriangle(commands,i)??roundedOutline(commands,i);
        if(shape&&!this.imagePack?.fillSourceHashes?.(commands.slice(i,i+shape.count)).size){
          command=shape.command;i+=shape.count-1;
        }
      }
      if(command.op==='video'&&!this.disposed){(this.video??=new VideoLayer(this.canvas,()=>this.scale)).command(command);continue;}
      if(this.disposed)return;
      if(command.rgbLayer && this.sharp && this.scale>1 && await this.rgbLayer(commands,command)){
        screenPainted=true;
        continue;
      }
      const isImage=command.op==='drawImage'||command.op==='drawRegion';
      const input=isImage?this.images.get(command.args[0]):null;
      const output=command.target?this.images.get(command.target):null;
      const source=input?(this.readyImages.get(input)??await input):null;
      const target=command.target?(this.readyImages.get(output)??await output):this.canvas;
      if(!target)throw new Error('图片缓冲不存在：'+command.target);
      if(isImage&&!source)throw new Error('图片资源不存在：'+command.args[0]);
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
        if(!command.target && scale>1 && display.drawing.op==='fillRect' && command.alpha===255 && this.ctx.globalAlpha===1){
          paintSolid(this.ctx,command);
          continue;
        }
        if(!command.target && scale>1 && paintSprite(this.ctx,display.drawing,display.source,display.imageScale))continue;
        paintCommand((buffer?.source||target).getContext('2d')!,display.drawing,display.source,this.createCanvas,display.imageScale,scale);
      }
    }
    this.video?.paint();if(screenPainted)onScreenPaint?.();
  }
  dispose(){this.video?.dispose();this.disposed=true;this.enhancer.dispose();this.imagePack?.dispose();this.imageKeys.clear();this.imageTokens.clear();this.clearBuffers();for(const p of this.images.values())p.then((i: any)=>i.close?.(),()=>{});this.images.clear();this.mutableImages.clear();}
}
