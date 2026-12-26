// SPDX-License-Identifier: MIT
import {ImageEnhancer} from './image-enhancer.js';
import {identifyRgba, type HdTexturePack} from './hd-image-pack.js';
import {normalizeImageMode} from './handset/settings.js';
import {displayTexture} from './handset/texture.js';
import {drawHandsetText} from '../core/handset/font.js';
import {LcdUiCanvas} from './lcdui-canvas.js';
const defaultCanvas=(w: number,h: number)=>{const c=document.createElement('canvas');c.width=w;c.height=h;return c;};
function equalBytes(a:Uint8ClampedArray,b:Uint8ClampedArray){
  if(a.length!==b.length)return false;
  for(let i=0;i<a.length;i++)if(a[i]!==b[i])return false;
  return true;
}
type BitmapSource = {
  key:string; id:number; canvas:HTMLCanvasElement; rgba:Uint8ClampedArray<ArrayBuffer>;
  hdKey?:string|null;
};
type MrpRendererOptions = Partial<ConstructorParameters<typeof ImageEnhancer>[0]> & {imagePack?:HdTexturePack|null};
export class MrpRenderer {
  declare canvas: HTMLCanvasElement;
  declare createCanvas: any;
  declare scale: number;
  declare sharp: boolean;
  declare imageMode: string;
  declare protectSmall: boolean;
  declare last: any;
  declare disposed: boolean;
  declare base: any;
  declare raw: any;
  declare patch: any;
  declare sources: Map<number, BitmapSource>;
  declare assets: Map<unknown, BitmapSource>;
  declare nextId: number;
  declare sourceBytes: number;
  declare enhancer: ImageEnhancer;
  declare drawings: any[];
  private readonly imagePack?:HdTexturePack|null;
  private pendingHd?:Promise<void>;
  private hdUnavailable=false;
  private system?:LcdUiCanvas;

  constructor(canvas: HTMLCanvasElement,options: typeof defaultCanvas | MrpRendererOptions={}){
    if(typeof options==='function')options={createCanvas:options};
    const {createCanvas=defaultCanvas,createProcessor,onError=()=>{}}=options;
    this.imagePack=options.imagePack;
    Object.assign(this,{canvas,createCanvas});this.scale=1;this.sharp=true;this.imageMode='original';this.protectSmall=true;this.last=null;this.disposed=false;
    this.base=createCanvas(1,1);this.raw=createCanvas(1,1);this.patch=createCanvas(1,1);
    this.sources=new Map();this.assets=new Map();this.nextId=1;this.sourceBytes=0;
    this.enhancer=new ImageEnhancer({createCanvas,createProcessor,onReady:()=>this.paint(),onError});
  }
  resize(scale: number,sharp=true){this.scale=Math.max(1,Math.min(8,Math.ceil(scale)));this.sharp=sharp;this.paint();}
  setImageMode(mode: string,protectSmall=true){
    mode=normalizeImageMode(mode);
    if(mode!==this.imageMode||protectSmall!==this.protectSmall){this.imageMode=mode;this.protectSmall=protectSmall;this.enhancer.clear();this.paint();}
  }
  private get wantsHd(){
    return !this.disposed && !this.hdUnavailable && this.imageMode==='hd' && this.scale>1;
  }
  // Gameplay and timers never wait on an optional texture. Only the current,
  // bounded source set is retained while a previous batch finishes.
  private prepareHd(){
    const pack=this.imagePack;
    if(!pack||!this.wantsHd||this.pendingHd||!this.assets.size)return;
    if(!Array.from(this.assets.values()).some(entry=>entry.hdKey===undefined))return;
    this.pendingHd=this.loadHd(pack).catch(()=>{this.hdUnavailable=true;}).finally(()=>{
      this.pendingHd=undefined;
      if(this.disposed||this.imageMode!=='hd')return;
      this.paint();
    });
  }
  private async loadHd(pack:HdTexturePack){
    if(!await pack.preload()){this.hdUnavailable=true;return;}
    if(!this.wantsHd)return;
    const batch=[...new Set(this.assets.values())].filter(entry=>entry.hdKey===undefined);
    const keys=await Promise.all(batch.map(({rgba,canvas})=>identifyRgba(pack,rgba,canvas.width,canvas.height)));
    if(!this.wantsHd)return;
    const matches=new Set(keys.filter((key):key is string=>!!key));
    if(matches.size&&!await pack.load(matches)){this.hdUnavailable=true;return;}
    if(this.disposed)return;
    for(const [i,entry] of batch.entries())entry.hdKey=keys[i]??null;
  }
  async hdIdle(){while(this.pendingHd)await this.pendingHd;}
  source(record: any){
    const {width,height,rgba}=record;let hash=2166136261;
    for(let i=0;i<rgba.length;i++)hash=Math.imul(hash^rgba[i],16777619);
    const key=width+':'+height+':'+(hash>>>0);
    // Source addresses are mutable in MRP. Cache snapshots by content and compare
    // bytes as well as hashes, so reused guest allocations cannot show stale sprites.
    for(const [id,entry] of this.sources)if(entry.key===key&&equalBytes(entry.rgba,rgba)){this.sources.delete(id);this.sources.set(id,entry);return entry;}
    const canvas=this.createCanvas(width,height);this.put(canvas,width,height,rgba);
    const entry={key,id:this.nextId++,canvas,rgba:rgba.slice()};this.sources.set(entry.id,entry);this.sourceBytes+=rgba.byteLength*2;return entry;
  }
  frame(frame: any){
    if(this.disposed)return;
    this.last=frame;this.drawings=frame.drawings||(frame.texts||[]).map((r: any)=>({...r,kind:'text'}));
    if(frame.system&&this.canvas.ownerDocument){
      this.assets.clear();
      this.paint();
      return;
    }
    this.closeSystem();
    this.put(this.raw,frame.width,frame.height,frame.rgba);
    const clean=frame.rgba.slice();
    // Undo canonical drawings backwards, then replay them forwards. Restoring
    // each patch immediately before its draw would flatten enhanced lower layers.
    for(let i=this.drawings.length-1;i>=0;i--){
      const {rect:[x,y,w,h],background,mask}=this.drawings[i];
      if(!mask && w===frame.width){
        clean.set(background,y*frame.width*4);
        continue;
      }
      for(let row=0;row<h;row++){
        const from=row*w,to=(y+row)*frame.width+x;
        if(!mask){
          clean.set(background.subarray(from*4,(from+w)*4),to*4);
          continue;
        }
        for(let col=0;col<w;col++)if(mask[from+col]){
          const p=(from+col)*4,q=(to+col)*4;
          clean[q]=background[p];clean[q+1]=background[p+1];
          clean[q+2]=background[p+2];clean[q+3]=background[p+3];
        }
      }
    }
    this.put(this.base,frame.width,frame.height,clean);
    this.assets.clear();const used=new Set();let bytes=0;
    for(const record of this.drawings)if(record.kind==='bitmap'){
      // Bound the live canvas set too, not just completed xBR results.
      if(bytes+record.rgba.byteLength*2>8*1024*1024||used.size>=128)continue;
      const entry=this.source(record);this.assets.set(record,entry);
      if(!used.has(entry.id)){used.add(entry.id);bytes+=entry.rgba.byteLength*2;}
    }
    for(const [id,entry] of this.sources){
      if(this.sourceBytes<=8*1024*1024&&this.sources.size<=128)break;
      if(!used.has(id)){this.sources.delete(id);this.sourceBytes-=entry.rgba.byteLength*2;this.enhancer.invalidate(id);}
    }
    this.paint();
  }
  put(canvas: any,width: number,height: number,rgba: Uint8ClampedArray){
    if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
    const ctx=canvas.getContext('2d')!,image=ctx.createImageData(width,height);image.data.set(rgba);ctx.putImageData(image,0,0);
  }
  clip(ctx: CanvasRenderingContext2D,{rect:[left,top,w,h],mask}: {rect: any; mask?: Uint8Array}){
    ctx.beginPath();
    if(!mask)ctx.rect(left,top,w,h);
    else for(let row=0;row<h;row++){
      let start=-1;
      for(let col=0;col<=w;col++){
        if(col<w&&mask[row*w+col]){if(start<0)start=col;}
        else if(start>=0){ctx.rect(left+start,top+row,col-start,1);start=-1;}
      }
    }
    ctx.clip();
  }
  paint(){
    const frame=this.last;if(!frame||this.disposed)return;
    const {width,height}=frame,scale=this.scale,canvas=this.canvas;
    if(frame.system&&canvas.ownerDocument){
      canvas.dataset.lcdWindow='';
      // The VM keeps native key ownership and supplies the visible page.
      // It uses the same LCD layout, theme and drawing pass as a MIDP Form.
      const lcd=this.system??=new LcdUiCanvas(canvas);
      lcd.resize(width,height,scale);
      lcd.update(frame.system.screen,frame.system.commands);
      return;
    }
    // Keep the previous complete LCD until every sprite of the current
    // frame has been identified and its matching replacement decoded.
    if(this.wantsHd&&this.imagePack&&this.assets.size){
      if(Array.from(this.assets.values()).some(entry=>entry.hdKey===undefined)){
        this.prepareHd();
        return;
      }
    }
    if(canvas.width!==width*scale||canvas.height!==height*scale){canvas.width=width*scale;canvas.height=height*scale;}
    const ctx=canvas.getContext('2d')!;ctx.setTransform(1,0,0,1,0,0);ctx.imageSmoothingEnabled=false;
    ctx.drawImage(this.sharp?this.base:this.raw,0,0,canvas.width,canvas.height);
    if(!this.sharp&&this.imageMode==='original')return;
    ctx.scale(scale,scale);
    const requested=new Set<number>();let filterBytes=0;
    const allowFilter=(id:number,bytes:number)=>{
      if(requested.has(id))return true;
      if(filterBytes+bytes>24*1024*1024)return false;
      requested.add(id);filterBytes+=bytes;return true;
    };
    for(const record of this.drawings){
      ctx.save();this.clip(ctx,record);
      const {kind,x,y,width:w,height:h}=record;
      if(!this.sharp&&kind!=='bitmap')ctx.drawImage(this.raw,0,0);
      else if(kind==='text'){
        ctx.font=record.font;ctx.fillStyle=record.color;
        drawHandsetText(ctx,record.text,x,y,'top',record.advances,record.ascent);
      }
      else if(kind==='rect'){ctx.fillStyle=record.color;ctx.fillRect(x,y,w,h);}
      else if(kind==='bitmap'){
        const entry=this.assets.get(record);
        let source:CanvasImageSource=entry?.canvas??this.patch;
        if(!entry)this.put(this.patch,w,h,record.rgba);
        const display=entry&&displayTexture({
          source,id:entry.id,region:[0,0,w,h],mode:this.imageMode,scale,
          protectSmall:this.protectSmall,pack:this.wantsHd?this.imagePack:null,
          key:entry.hdKey,enhancer:this.enhancer,allowFilter,
        });
        if(display)source=display.texture.source;
        if(record.transform){ctx.transform(...record.transform as [number, number, number, number, number, number]);ctx.drawImage(source,-w/2,-h/2,w,h);}
        else ctx.drawImage(source,x,y,w,h);
      }
      ctx.restore();
    }
    ctx.setTransform(1,0,0,1,0,0);
  }
  private closeSystem(){
    if(!this.system)return;
    this.system.dispose();this.system=undefined;
    delete this.canvas.dataset.lcdWindow;
  }
  dispose(){this.disposed=true;this.closeSystem();this.imagePack?.dispose();this.enhancer.dispose();this.last=null;this.drawings=[];this.assets.clear();this.sources.clear();this.sourceBytes=0;}
}
