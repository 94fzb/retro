import {createTextCanvas} from '../handset/font';
import {clipDrawing,drawTextRecord,restoreDrawingBackground,type TextDrawing} from '../handset/drawing-replay';
import type {PixelSource,Rect,ScreenFrame} from './display';

// Keep the original pixels for GetPixel, direct access and blending. Only
// the presentation pass uses the second, resolution-independent copy.
export interface GlyphRun extends TextDrawing {
  /** Guest-rendered 1-bit CFont data also benefits from AA at native size. */
  mono?:boolean;
  lines?:[number,number,number,number][];
}

export class TextPool {
  private readonly layers=new Set<TextLayer>();
  private bytes=0;

  release(layer:TextLayer){
    this.bytes-=layer.clear();
    this.layers.delete(layer);
  }
  retain(layer:TextLayer,bytes:number){
    this.layers.delete(layer);
    this.layers.add(layer);
    this.bytes+=bytes;
    while(this.bytes>8*1024*1024)this.release(this.layers.values().next().value!);
  }
}

// Only track small RGB drawing surfaces. Each byte in the dirty map
// denotes a later non-text write, including writes of the same colour.
export class TextLayer {
  private dirty?:Uint8Array;
  private direct?:()=>Uint8Array|undefined;
  private changed=false;
  private runs:GlyphRun[]=[];
  get tracked(){return this.runs.length>0;}
  private bytes=0;
  constructor(private readonly width:number,private readonly height:number,private readonly pool:TextPool){}
  // A WASM memory grow invalidates old views. Read the write mask only
  // while synchronizing, never hold that typed array across guest calls.
  watch(writes:(()=>Uint8Array|undefined)|undefined){this.direct=writes;}
  clear(){
    const size=this.bytes;
    this.dirty=undefined;this.changed=false;this.runs=[];this.bytes=0;
    return size;
  }
  mark(x:number,y:number){
    if(!this.dirty)return;
    this.dirty[y*this.width+x]=1;this.changed=true;
  }
  private sync(){
    const direct=this.direct?.();
    const written=direct?.includes(1);
    if(!this.dirty){
      if(written)direct!.fill(0);
      return;
    }
    if(!this.changed&&!written)return;
    const dirty=this.dirty;
    let removed=0;
    this.runs=this.runs.filter(run=>{
      const [x,y,w,h]=run.rect;
      let count=0;
      for(let row=0;row<h;row++)for(let col=0;col<w;col++){
        const i=row*w+col;
        const p=(y+row)*this.width+x+col;
        if(dirty[p]||direct?.[p]){
          run.mask??=new Uint8Array(w*h).fill(1);
          run.mask[i]=0;
        }else if(!run.mask||run.mask[i])count++;
      }
      if(!count)removed+=this.size(run);
      return count>0;
    });
    this.bytes-=removed;
    this.pool.retain(this,-removed);
    if(written)direct!.fill(0);
    if(this.changed)dirty.fill(0);
    this.changed=false;
  }
  private size(run:GlyphRun){return run.background.length*1.25+run.text.length*2+256;}
  private append(run:GlyphRun){
    const charge=this.size(run)+(this.dirty?0:this.width*this.height);
    this.dirty??=new Uint8Array(this.width*this.height);
    this.bytes+=charge;
    this.runs.push(run);
    this.pool.retain(this,charge);
  }
  snapshot(){this.sync();return this.runs;}

  record(source:PixelSource,draw:Omit<GlyphRun,'background'>){
    const [x,y,w,h]=draw.rect;
    if(w*h>240*320||draw.text.length>1024)return;
    this.sync();
    if(this.runs.length>=(draw.mono?1024:256))this.pool.release(this);
    const background=new Uint8ClampedArray(w*h*4);
    for(let v=0,p=0;v<h;v++)for(let u=0;u<w;u++){
      const color=source.read(x+u,y+v);
      background[p++]=color>>>16&255;
      background[p++]=color>>>8&255;
      background[p++]=color&255;
      background[p++]=color>>>24;
    }
    this.append({...draw,background});
    return true;
  }

  // Copy the visible part of each run before an overlapping BitBlt. The
  // source may be immediately reused or freed by the guest.
  crop(clip:Rect,dx:number,dy:number){
    const copies:GlyphRun[]=[];
    for(const run of this.snapshot()){
      const [x,y,w,h]=run.rect;
      const l=Math.max(clip.left,x),t=Math.max(clip.top,y);
      const width=Math.min(clip.right,x+w)-l,height=Math.min(clip.bottom,y+h)-t;
      if(width<=0||height<=0)continue;
      const background=new Uint8ClampedArray(width*height*4);
      const mask=run.mask?new Uint8Array(width*height):undefined;
      for(let row=0;row<height;row++){
        const p=(t-y+row)*w+l-x;
        background.set(run.background.subarray(p*4,(p+width)*4),row*width*4);
        if(mask&&run.mask)mask.set(run.mask.subarray(p,p+width),row*width);
      }
      copies.push({...run,x:run.x+dx,y:run.y+dy,rect:[l+dx,t+dy,width,height],background,mask});
    }
    return copies;
  }
  paste(runs:GlyphRun[]){
    this.sync();
    if(this.runs.length+runs.length>(runs.some(run=>run.mono)?1024:256))this.pool.release(this);
    for(const run of runs)this.append(run);
  }
}

// Share the handset display-list compositor with MRP. Render inside the
// worker so native strings, including message previews, never leave it.
export class TextPresenter {
  private base?:OffscreenCanvasRenderingContext2D|null;
  private output?:OffscreenCanvasRenderingContext2D|null;

  render(frame:ScreenFrame,scale:number,runs:GlyphRun[],images?:(ctx:OffscreenCanvasRenderingContext2D)=>void):ScreenFrame{
    if(scale<1||scale===1&&!runs.some(run=>run.mono)||typeof OffscreenCanvas==='undefined')return frame;
    const {width,height,rgba}=frame;
    const w=width*scale,h=height*scale;
    this.base??=createTextCanvas(width,height,'zh-CN').getContext('2d');
    if(!this.output||this.output.canvas.width!==w||this.output.canvas.height!==h)
      this.output=createTextCanvas(w,h,'zh-CN',{willReadFrequently:true}).getContext('2d');
    const ctx=this.output,base=this.base;
    if(!ctx||!base)return frame;
    const clean=restoreDrawingBackground(new Uint8ClampedArray(rgba.buffer,rgba.byteOffset,rgba.length),width,runs);
    base.putImageData(new ImageData(clean,width,height),0,0);
    ctx.setTransform(scale,0,0,scale,0,0);
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(base.canvas,0,0);
    if(images){
      ctx.save();
      try{images(ctx);}finally{ctx.restore();}
    }
    for(const run of runs){
      ctx.save();
      clipDrawing(ctx,run);
      drawTextRecord(ctx,run);
      for(const [x,y,w,h] of run.lines??[])ctx.fillRect(run.x+x,run.y+y,w,h);
      ctx.restore();
    }
    return {width:w,height:h,rgba:new Uint8Array(ctx.getImageData(0,0,w,h).data.buffer)};
  }
}
