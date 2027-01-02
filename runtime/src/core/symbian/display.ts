import type {ArmCpu} from '../handset/arm';
import {argbFrom565,rgb565,rgb565Row} from '../handset/raster';
import type {Bitmaps} from './bitmaps';
import type {ScreenFonts} from './fonts';
import {BitmapText,type TextBlock,type TextState} from './bitmap-text';
import {GdiPen} from './gdi-pen';
import {TextLayer,TextPool,TextPresenter} from './text-layer';
import {ImageLayer,ImagePool,type ImagePresenter} from './image-layer';

export interface ScreenFrame {width:number;height:number;rgba:Uint8Array}
const width=240,height=320;
// Legacy LCD drivers leave a 16-word palette area before the RGB565
// scanout. ScreenInfo returns the base, RHardwareBitmap the first pixel.
export const lcdPixelOffset=32;
const white=0xffffffff;
export interface Rect {left:number;top:number;right:number;bottom:number}
export interface Point {x:number;y:number}
export interface PenSize {width:number;height:number}
// CFbsBitGc::SetPenSize (BITGDI2U.DEF #82) treats TSize as signed and
// clamps each dimension to twice the device extent. The origin is irrelevant.
export function readPenSize(cpu:ArmCpu,p:number,device:PenSize):PenSize{
  const {x,y}=readPoint(cpu,p);
  return {width:Math.min(Math.abs(x),2*device.width),height:Math.min(Math.abs(y),2*device.height)};
}
const full:Rect={left:0,top:0,right:width,bottom:height};

export function intersectRects(a:Rect,b:Rect):Rect{
  return {left:Math.max(a.left,b.left),top:Math.max(a.top,b.top),
    right:Math.min(a.right,b.right),bottom:Math.min(a.bottom,b.bottom)};
}

export interface PixelSource {
  // Borrowed only during a synchronous transfer, including for FBS RAM.
  rgb565?:{bytes:Uint8Array;stride:number};
  textLayer?:TextLayer;
  imageLayer?:ImageLayer;
  width:number;
  height:number;
  mode?:number;
  // Duplicated CFbsBitmaps refer to the same server storage.
  identity:object;
  read(x:number,y:number):number;
}
export interface PixelTarget extends PixelSource {
  put565?(bytes:Uint8Array,offset:number,stride:number,x:number,y:number,w:number,h:number):void;
  writeAlpha?:boolean;
  logical?:boolean;
  origin?:Point;
  write(x:number,y:number,argb:number,text?:boolean,unchanged?:boolean):void;
  charge(area:number):void;
}

// GDI.H: EDrawModeNOTSCREEN, XOR, OR and AND combine the colour being
// written with the existing display pixel. Do not copy cached text, HD
// artwork or RGB565 blocks over the result of a logical raster operation.
export function validDrawMode(mode:number){
  return mode===1||mode===2||mode===4||mode===8||mode===0x20||mode===0x40;
}
export function drawModeTarget(base:PixelTarget,mode:number){
  if(mode===0x20||mode===0x40){
    base.writeAlpha=mode===0x40;
    return base;
  }
  return {...base,logical:true,writeAlpha:false,put565:undefined,textLayer:undefined,imageLayer:undefined,
    write(x:number,y:number,pen:number){
      const screen=base.read(x,y);
      const result=mode===1?~screen:mode===2?screen^pen:mode===4?screen|pen:screen&pen;
      base.write(x,y,(screen&0xff000000)|(result&0xffffff));
    }};
}

export function readPoint(cpu:ArmCpu,p:number,origin?:Point):Point {
  return {x:(cpu.u32(p)|0)+(origin?.x??0),y:(cpu.u32(p+4)|0)+(origin?.y??0)};
}

export function readRect(cpu:ArmCpu,p:number,origin?:Point):Rect {
  const {x:left,y:top}=readPoint(cpu,p,origin),{x:right,y:bottom}=readPoint(cpu,p+8,origin);
  return {left,top,right,bottom};
}

export function rgbaSource({width,height,rgba}:ScreenFrame):PixelSource {
  return {width,height,identity:rgba,read(x,y){
    const p=4*(y*width+x);
    return rgba[p+3]<<24 | rgba[p]<<16 | rgba[p+1]<<8 | rgba[p+2];
  }};
}

// Straight-alpha source-over in TRgb order. Transparent destination pixels
// have no contribution, including their otherwise unspecified RGB channels.
export function over(from:number,alpha:number,to:number) {
  const other=(to>>>24)*(255-alpha)/255, total=alpha+other;
  const mix=(shift:number)=>Math.round((((from>>>shift)&255)*alpha+((to>>>shift)&255)*other)/total);
  return Math.round(total)<<24 | mix(16)<<16 | mix(8)<<8 | mix(0);
}

// CFbsBitGc::PenAllocate uses a rectangular nib for either dimension <=2
// and an ellipse otherwise. Even sizes add the spare pixel right/below.
// Share coverage across the whole path so overlapping translucent stamps
// blend just once, including at vertices of a wide polyline.
export function drawStroke(cpu:ArmCpu,target:PixelTarget,clip:Rect|undefined,pen:number,
                           stroke:GdiPen,kind:'point'|'line'|'lineTo'|'lineBy'|'polyline'|'noEnd'|'polygon'){
  const b=cpu.reg(1),c=cpu.reg(2);
  let begin:Point|undefined,finish:Point|undefined;
  if(kind==='line'||kind==='lineBy'||kind==='lineTo'){
    begin=kind==='line'?readPoint(cpu,b):stroke.position;
    finish=stroke.move(readPoint(cpu,kind==='line'?c:b),kind==='lineBy');
  }else if(kind!=='point'){
    if(!c)return 0;
    if(c>4096)throw Error('S60 折线点数超过预算');
    cpu.range(b,c*8);
    if(kind!=='polygon'&&c>1)stroke.position=readPoint(cpu,b+8*(c-1));
  }
  const {width:w,height:h}=stroke.size,alpha=pen>>>24;
  if(!stroke.enabled||!w||!h||!alpha)return 0;
  const patterned=stroke.patterned;
  const left=Math.max(0,clip?.left??0),top=Math.max(0,clip?.top??0);
  const right=Math.min(target.width,clip?.right??target.width);
  const bottom=Math.min(target.height,clip?.bottom??target.height);
  if(right<=left||bottom<=top)return 0;
  const lx=(w-1)>>1,ly=(h-1)>>1,rx=w>>1,ry=h>>1;
  const wide=w>1||h>1;
  let covered:Uint8Array|undefined;
  function dot(x:number,y:number){
    if(x+rx<left||x-lx>=right||y+ry<top||y-ly>=bottom)return;
    if(!wide){
      target.write(x,y,alpha===255?pen:over(pen,alpha,target.read(x,y)));
      return;
    }
    const x0=Math.max(left,x-lx),x1=Math.min(right,x+rx+1);
    const y0=Math.max(top,y-ly),y1=Math.min(bottom,y+ry+1);
    target.charge((x1-x0)*(y1-y0));
    if(alpha!==255&&!covered){
      const bytes=Math.ceil((right-left)*(bottom-top)/8);
      target.charge(bytes);
      covered=new Uint8Array(bytes);
    }
    for(let py=y0;py<y1;py++)for(let px=x0;px<x1;px++){
      if(w>2&&h>2&&((2*(px-x+lx)+1-w)/w)**2+((2*(py-y+ly)+1-h)/h)**2>1)continue;
      if(covered){
        const bit=(py-top)*(right-left)+px-left,mask=1<<(bit&7);
        if(covered[bit>>>3]&mask)continue;
        covered[bit>>>3]|=mask;
      }
      target.write(px,py,alpha===255?pen:over(pen,alpha,target.read(px,py)));
    }
  }
  // Restrict the walk to the visible major axis plus the pen overhang. The
  // final point is excluded for DrawLine. Only solid polylines add it.
  function line({x,y}:Point,last:Point){
    const dx=last.x-x,dy=last.y-y;
    const horizontal=Math.abs(dx)>=Math.abs(dy);
    const length=Math.max(Math.abs(dx),Math.abs(dy));
    const origin=horizontal?x:y,sign=Math.sign(horizontal?dx:dy);
    const low=horizontal?left-rx:top-ry,high=horizontal?right+lx:bottom+ly;
    const start=Math.max(0,sign>0?low-origin:origin-high+1);
    const end=Math.min(length,sign>0?high-origin:origin-low+1);
    const phase=patterned?stroke.segment(length):0;
    if(end<=start)return;
    target.charge(end-start);
    for(let i=start;i<end;i++){
      if(!patterned||stroke.ink(phase+i))dot(Math.round(x+dx*i/length),Math.round(y+dy*i/length));
    }
  }
  if(begin&&finish){
    const {x,y}=target.origin??{x:0,y:0};
    line({x:begin.x+x,y:begin.y+y},{x:finish.x+x,y:finish.y+y});
    return 0;
  }
  const first=readPoint(cpu,b,target.origin);
  if(kind==='point'){target.charge(1);dot(first.x,first.y);}
  else{
    let last=first;
    for(let i=1;i<c;i++){
      const next=readPoint(cpu,b+8*i,target.origin);
      line(last,next);last=next;
    }
    if(kind==='polygon')line(last,first);
    if(kind==='polyline'&&!patterned){target.charge(1);dot(last.x,last.y);}
  }
  return 0;
}

// DrawPolygon(const TPoint*, TInt, TFillRule) on both CWindowGc and CFbsBitGc.
// Let the destination paint each scanline so clipping, colour depth and
// blending use its usual solid-brush rules.
export function drawPolygon(cpu:ArmCpu,target:PixelTarget,clip:Rect|undefined,pen:number,stroke:GdiPen,
                            fill:number,paint:(box:Rect)=>number|undefined){
  const addr=cpu.reg(1),count=cpu.reg(2),rule=cpu.reg(3);
  if(!addr||count>1024||rule>1)return -6; // KErrArgument
  if(count===0)return 0;
  cpu.range(addr,count*8);
  if(count===1)return 0;
  if(fill===2||target.mode===5||target.mode===6)return;
  if(fill){
    const points=Array.from({length:count},(_,i)=>readPoint(cpu,addr+8*i,target.origin));
    const rows=points.map(p=>p.y);
    const start=Math.max(0,Math.min(...rows)),end=Math.min(target.height,Math.max(...rows));
    target.charge(count*Math.max(0,end-start));
    for(let y=start;y<end;y++){
      const edges:{x:number;sign:number}[]=[];
      for(let i=0;i<count;i++){
        const a=points[i],b=points[(i+1)%count];
        if((a.y<=y)===(b.y<=y))continue;
        edges.push({x:Math.round(a.x+(y+.5-a.y)*(b.x-a.x)/(b.y-a.y)),sign:a.y<b.y?1:-1});
      }
      edges.sort((a,b)=>a.x-b.x);
      let winding=0,left=0;
      for(const {x,sign} of edges){
        if(rule?winding:winding&1){
          if(paint({left,top:y,right:x,bottom:y+1})===undefined)return;
        }
        left=x;winding+=sign;
      }
    }
  }
  return drawStroke(cpu,target,clip,pen,stroke,'polygon');
}

// RECT.CPP expands the outline around the original pixel border. Clip only
// after calculating its inner and outer extents to avoid creating new edges.
export function paintShape(target:PixelTarget,clip:Rect|undefined,rect:Rect,pen:number|undefined,
                           nib:GdiPen,fill:number|((x:number,y:number)=>number)|undefined,rx=0,ry=0){
  if(rect.right<=rect.left||rect.bottom<=rect.top)return 0;
  const size=nib.size;
  const stroke=pen!==undefined&&nib.enabled&&size.width>0&&size.height>0;
  if(!stroke&&fill===undefined)return 0;
  const w=stroke?size.width:1,h=stroke?size.height:1;
  const left=rect.left-((w-1)>>1),top=rect.top-((h-1)>>1);
  const right=rect.right+(w>>1),bottom=rect.bottom+(h>>1);
  const x0=Math.max(0,left,clip?.left??0),y0=Math.max(0,top,clip?.top??0);
  const x1=Math.min(target.width,right,clip?.right??target.width);
  const y1=Math.min(target.height,bottom,clip?.bottom??target.height);
  if(x1<=x0||y1<=y0)return 0;
  target.charge((x1-x0)*(y1-y0));
  const rounded=rx>=2&&ry>=2;
  const pattern=stroke&&nib.patterned
    ?rounded?nib.curve(rect,rx,ry):w===1&&h===1?nib.rectangle(rect):undefined
    :undefined;
  const solid=stroke&&!rounded&&(w>1||h>1)&&
    (rect.right-rect.left<=w+2||rect.bottom-rect.top<=h+2);
  rx=Math.min(rx+(w-1)/2,(right-left)/2);
  ry=Math.min(ry+(h-1)/2,(bottom-top)/2);
  for(let y=y0;y<y1;y++)for(let x=x0;x<x1;x++){
    const dx=Math.min(x-left,right-x-1),dy=Math.min(y-top,bottom-y-1);
    let edge=stroke&&(solid||dx<w||dy<h);
    if(rounded){
      const u=Math.max(0,rx-dx-.5),v=Math.max(0,ry-dy-.5);
      if((u/rx)**2+(v/ry)**2>1)continue;
      if(stroke&&!edge&&rx>w&&ry>h)edge=(u/(rx-w))**2+(v/(ry-h))**2>1;
    }
    if(edge&&pattern&&!pattern(x,y)){
      if(!rounded||x<rect.left||x>=rect.right||y<rect.top||y>=rect.bottom)continue;
      edge=false;
    }
    const color=edge?pen:fill;
    if(color===undefined)continue;
    if(typeof color==='function'){target.write(x,y,color(x,y));continue;}
    const alpha=target.writeAlpha?255:color>>>24;
    if(alpha)target.write(x,y,alpha===255?color:over(color,alpha,target.read(x,y)));
  }
  return 0;
}

/** CBitmapContext and CGraphicsContext share the same transfer rules for
 * direct-screen, window and bitmap targets. Coordinates are signed TInts. */
export function transferBitmap(cpu:ArmCpu,slot:number,target:PixelTarget,clip:Rect|undefined,
                               sourceAt:(address:number)=>PixelSource|undefined):number|undefined {
  const copy=slot===56, masked=slot===41 || slot===59;
  const b=cpu.reg(1), c=cpu.reg(2);
  const source=copy ? target : sourceAt(c);
  // BITBLT.CPP AlphaBlendBitmaps (CFbsBitmap / CWsBitmap). Unlike
  // BitBltMasked the last parameter points to a separate mask origin.
  if(slot===62||slot===63){
    const alpha=sourceAt(cpu.argument(4));
    if(!source||!alpha?.width||!alpha.height||!alpha.mode||alpha.mode>4)return -6;
    const src=intersectRects(readRect(cpu,cpu.reg(3)),{left:0,top:0,right:source.width,bottom:source.height});
    const w=src.right-src.left,h=src.bottom-src.top;
    if(w<=0||h<=0)return -6;
    const dest=readPoint(cpu,b,target.origin),origin=readPoint(cpu,cpu.argument(5));
    const {width,height}=alpha;
    const ox=(origin.x-src.left)%width+width,oy=(origin.y-src.top)%height+height;
    // Sample relative to the source even after destination clipping.
    // Preserve both storage identities for overlapping bitmap transfers.
    return transferPixels(target,clip,{...source,read:(x,y)=>source.read(x,y)|0xff000000},
      src,dest.x,dest.y,w,h,false,{...alpha,mode:4,read:(x,y)=>alpha.read((x+ox)%width,(y+oy)%height)});
  }
  if (!source) return;
  const mask=masked ? sourceAt(cpu.argument(4)) : undefined;
  if (masked && (!mask?.width || !mask.height)) return;
  // Symbian BITBLT.CPP treats EGray256 as alpha, ignoring invert for it.
  const invert=masked && mask?.mode!==4 && !!cpu.argument(5);
  // CopyRect moves a local rectangle by a vector. All other sources are
  // bitmap coordinates and only their destination is relative to the GC.
  const src=slot===38 || slot===39 || slot===57
    ? {left:0,top:0,right:source.width,bottom:source.height}
    : readRect(cpu,copy ? c : cpu.reg(3),copy?target.origin:undefined);
  const sw=src.right-src.left, sh=src.bottom-src.top;
  if (sw<=0 || sh<=0) return 0;
  const {x,y}=readPoint(cpu,b);
  const dx=x+(copy?src.left:target.origin?.x??0), dy=y+(copy?src.top:target.origin?.y??0);
  const scaled=slot>=39 && slot<=41;
  const dw=scaled ? (cpu.u32(b+8)|0)-x : sw, dh=scaled ? (cpu.u32(b+12)|0)-y : sh;
  return transferPixels(target,clip,source,src,dx,dy,dw,dh,copy,mask,invert);
}

// Decoded animations and guest-owned bitmaps use the same clipping,
// alpha, raster accounting and retained text/image invalidation.
export function transferPixels(target:PixelTarget,clip:Rect|undefined,source:PixelSource,src:Rect,
                        dx:number,dy:number,dw:number,dh:number,copy:boolean,mask?:PixelSource,invert=false){
  const sw=src.right-src.left,sh=src.bottom-src.top;
  const x0=Math.max(0,dx,clip?.left??0), y0=Math.max(0,dy,clip?.top??0);
  const x1=Math.min(target.width,dx+dw,clip?.right??target.width);
  const y1=Math.min(target.height,dy+dh,clip?.bottom??target.height);
  if (x1<=x0 || y1<=y0) return 0;
  const area=(x1-x0)*(y1-y0);
  target.charge(area);
  // Stage only the visible destination for overlapping copies. This also
  // handles scaling and a mask that aliases the target via Duplicate().
  const alias=source.identity===target.identity || mask?.identity===target.identity;
  if (alias && area>4*1024*1024) throw Error('S60 重叠位图复制超过预算');
  const staged=alias ? new Uint32Array(area) : undefined;
  // The existing writeback re-packs every staged pixel, even transparent
  // mask holes and pixels outside the source. Keep their previous artwork.
  const painted=staged&&(target.logical||target.imageLayer?.tracked)?new Uint8Array(area):undefined;
  const offsetX=dx-src.left,offsetY=dy-src.top;
  const runs=source.textLayer&&target.textLayer&&!mask&&sw===dw&&sh===dh?
    source.textLayer.crop({left:x0-offsetX,top:y0-offsetY,right:x1-offsetX,bottom:y1-offsetY},offsetX,offsetY):undefined;
  const images=target.imageLayer&&source.imageLayer?.transfer(target.imageLayer,src,
    [dx,dy,dw,dh],[x0,y0,x1-x0,y1-y0]);
  // A clipped, opaque 1:1 blit needs no per-pixel readback. Keep the
  // normal compositor for aliases, masks and any retained artwork or text.
  if(source.rgb565&&target.put565&&!alias&&!mask&&!images&&!runs?.length&&
     !target.textLayer?.tracked&&!target.imageLayer?.tracked&&sw===dw&&sh===dh&&
     x0>=offsetX&&y0>=offsetY&&x1-offsetX<=source.width&&y1-offsetY<=source.height){
    const {bytes,stride}=source.rgb565;
    target.put565(bytes,(y0-offsetY)*stride+2*(x0-offsetX),stride,x0,y0,x1-x0,y1-y0);
    return 0;
  }
  for (let y=y0;y<y1;y++) {
    const v=src.top+Math.floor((y-dy)*sh/dh);
    for (let x=x0;x<x1;x++) {
      const u=src.left+Math.floor((x-dx)*sw/dw);
      const index=(y-y0)*(x1-x0)+x-x0;
      if (staged) staged[index]=target.read(x,y);
      if (u<0 || v<0 || u>=source.width || v>=source.height) continue;
      let color=source.read(u,v);
      if (!copy&&(!target.writeAlpha||mask?.mode===4)) {
        let alpha=color>>>24;
        if (mask) {
          // Mask tiling is anchored to the uncut source, not the sub-rect.
          const level=mask.read(u%mask.width,v%mask.height)&255;
          alpha*= (invert ? 255-level : level)/255;
        }
        if (!alpha) continue;
        if (alpha<255) color=over(color,alpha,target.read(x,y));
        else images?.sample(index,u,v);
      }else{
        if(mask&&!!(mask.read(u%mask.width,v%mask.height)&255)===invert)continue;
        images?.sample(index,u,v);
      }
      if (staged) {
        staged[index]=color;
        if(painted)painted[index]=1;
      }
      else target.write(x,y,color);
    }
  }
  if (staged) {
    let i=0;
    for (let y=y0;y<y1;y++) for (let x=x0;x<x1;x++){
      if(!target.logical||painted?.[i])target.write(x,y,staged[i],false,painted?.[i]===0);
      i++;
    }
  }
  images?.commit();
  if(runs?.length)target.textLayer!.paste(runs);
  return 0;
}

type BitmapSource=Pick<Bitmaps,'bitmapPixels'> & Partial<Pick<Bitmaps,'bitmapSource'|'contextSource'|'trackImages'|'emptyClient'|'retainBitmap'>>;

export function tiledBrush(tile:PixelSource,origin:Point|undefined,brushX:number,brushY:number){
  brushX+=origin?.x??0;brushY+=origin?.y??0;
  const wrap=(x:number,size:number)=>((x%size)+size)%size;
  return (x:number,y:number)=>tile.read(wrap(x-brushX,tile.width),wrap(y-brushY,tile.height));
}

// Raster surface shared by CWindowGc and direct screen access. Virtual slot
// order follows the S60 EABI CGraphicsContext / CBitmapContext in GDI.H.
export class Display {
  private readonly layer=new TextLayer(width,height,new TextPool());
  private readonly imagePool=new ImagePool();
  private readonly images=new ImageLayer(width,height,this.imagePool);
  private imagePresenter?:ImagePresenter;
  private readonly presenter=new TextPresenter();
  private readonly rgba=new Uint8Array(width*height*4).fill(255);
  private readonly pixels=new Uint32Array(this.rgba.buffer);
  private lcdAddress=0;
  private readonly text?:BitmapText;
  private readonly windowContext:(slot:number,fromContext?:boolean)=>number|undefined;
  private drawn=false;
  background(origin:Point,area:Rect,rgb:number){
    const left=Math.max(0,origin.x+area.left),top=Math.max(0,origin.y+area.top);
    const right=Math.min(width,origin.x+area.right),bottom=Math.min(height,origin.y+area.bottom);
    if(left>=right||top>=bottom)return;
    this.target.charge((right-left)*(bottom-top));
    for(let y=top;y<bottom;y++)for(let x=left;x<right;x++)this.target.write(x,y,rgb);
  }
  private changed=false;
  private remaining=16*1024*1024;
  private foreground=false;
  private mask?:Uint8Array;

  // Shared-window popups can draw beyond their CCoeControl rect. Remember
  // which pixels they actually painted, until the window paints over them.
  setForeground(enabled:boolean){
    if(enabled)this.mask??=new Uint8Array(width*height);
    this.foreground=enabled;
  }
  get foregroundMask(){return this.mask;}

  constructor(private readonly cpu:ArmCpu,
              private readonly bitmaps:BitmapSource,
              private readonly fonts?:ScreenFonts){
    if(fonts)this.text=new BitmapText(cpu,fonts);
    this.windowContext=this.createContext();
  }

  // Every GC has its own pen, origin, clip and font. Pixel writes, text
  // runs and the per-slice raster budget still belong to the one LCD.
  createWindowContext(){
    return new DisplayContext(this.cpu,{...this.target},this.bitmaps,this.fonts,this.text);
  }
  createContext(){
    const context=this.createWindowContext();
    return context.draw.bind(context);
  }
  presentBitmap(source:PixelSource,origin:Point,clip:Rect){
    const {width,height}=source;
    return transferPixels(this.target,clip,source,{left:0,top:0,right:width,bottom:height},
      origin.x,origin.y,width,height,false);
  }
  draw(slot:number,fromContext=false){return this.windowContext(slot,fromContext);}

  // RHardwareBitmap is a live view of the process's LCD. Guest writes
  // don't require an EndUpdate. Keep the ARM dirty mask available for
  // offscreen bitmaps, which also use it to recover text and HD artwork.
  mapLcd(allocate:(bytes:number)=>number){
    if(this.lcdAddress)return this.lcdAddress;
    const base=allocate(lcdPixelOffset+width*height*2);
    if(!base)return 0;
    const address=base+lcdPixelOffset;
    const bytes=this.cpu.read(address,width*height*2);
    for(let i=0;i<bytes.length;i+=2){
      const p=2*i,value=rgb565(this.rgba[p],this.rgba[p+1],this.rgba[p+2]);
      bytes[i]=value;bytes[i+1]=value>>>8;
    }
    this.lcdAddress=address;
    return address;
  }

  private scanLcd(){
    const bytes=this.cpu.read(this.lcdAddress,width*height*2);
    for(let i=0;i<bytes.length;i+=2){
      const p=2*i,value=bytes[i]|bytes[i+1]<<8;
      if(value===rgb565(this.rgba[p],this.rgba[p+1],this.rgba[p+2]))continue;
      const index=i>>1,x=index%width,y=(index/width)|0;
      this.layer.mark(x,y);
      if(this.imagePresenter)this.images.mark(x,y);
      if(this.mask)this.mask[index]=0;
      rgb565Row(bytes,i,this.pixels,index,1);
      this.drawn=this.changed=true;
    }
  }

  setImagePresenter(presenter?:ImagePresenter){
    this.imagePresenter=presenter;
    this.bitmaps.trackImages?.(presenter?this.imagePool:undefined);
    if(!presenter)this.images.clear();
    this.changed=true;
  }

  snapshot(scale=1,unchangedOverlay=false,hasOverlay=false,sharp=false):ScreenFrame|undefined{
    if(this.lcdAddress)this.scanLcd();
    if(!this.drawn||unchangedOverlay&&!this.changed)return;
    this.changed=false;
    const frame={width,height,rgba:this.rgba.slice()};
    if(scale===1&&!sharp)return frame;
    const runs=this.layer.snapshot();
    if(scale===1)return this.presenter.render(frame,scale,runs);
    const presenter=this.imagePresenter;
    const draws=presenter?this.images.snapshot():[];
    const active=draws.length&&presenter?.active(draws);
    // A bitmap-only frame can be enlarged directly by the pixelated LCD.
    // Avoid a full worker readback at up to 8x for every frame of a game.
    if(!runs.length&&!hasOverlay&&!active)return frame;
    return this.presenter.render(frame,scale,runs,active?ctx=>presenter!.render(ctx,draws):undefined);
  }
  nextSlice(){this.remaining=16*1024*1024;}
  chargeRaster(area:number){this.target.charge(area);}
  private readonly target:PixelTarget={
    ...rgbaSource({width,height,rgba:this.rgba}),
    read:(x,y)=>{
      const index=y*width+x;
      if(this.lcdAddress)return argbFrom565(this.cpu.u16(this.lcdAddress+index*2));
      const p=index*4;
      return 0xff000000|this.rgba[p]<<16|this.rgba[p+1]<<8|this.rgba[p+2];
    },
    textLayer:this.layer,
    imageLayer:this.images,
    put565:(bytes,p,stride,x,y,w,h)=>{
      let dst=y*width+x;
      for(let row=0;row<h;row++,dst+=width,p+=stride){
        rgb565Row(bytes,p,this.pixels,dst,w);
        if(this.lcdAddress)this.cpu.write(this.lcdAddress+2*dst,bytes.subarray(p,p+2*w));
        this.mask?.fill(Number(this.foreground),dst,dst+w);
      }
      this.drawn=this.changed=true;
    },
    write:(x,y,color,text,unchanged)=>{
      if(!text)this.layer.mark(x,y);
      if(this.imagePresenter&&!unchanged)this.images.mark(x,y);
      const p=4*(y*width+x);
      if(this.lcdAddress)this.cpu.u16(this.lcdAddress+p/2,rgb565(color>>>16,color>>>8,color));
      if(this.mask)this.mask[p/4]=Number(this.foreground);
      this.rgba[p]=color>>>16;this.rgba[p+1]=color>>>8;this.rgba[p+2]=color;
      this.drawn=this.changed=true;
    },
    charge:area=>{
      this.remaining-=area;
      if(this.remaining<0)throw Error('S60 绘制超过预算');
    },
  };
}

class DisplayContext {
  private brush=white;
  private stroke=new GdiPen();
  private fill=0;
  private pattern?:ReturnType<Bitmaps['retainBitmap']>;
  private brushOrigin={x:0,y:0};
  private state:TextState={pen:0xff000000};
  private clientClip?:Rect;
  private regionClip?:Rect;
  private windowClip=full;
  private windowOrigin?:Point;

  // RWindow's redraw region is independent of the application's GC state.
  // Reset and CancelClippingRect must not let pixels escape the window.
  private get clip(){
    const bounds=this.regionClip?intersectRects(this.windowClip,this.regionClip):this.windowClip;
    return this.clientClip?intersectRects(bounds,this.clientClip):bounds;
  }
  activate(origin?:Point,clip=full){
    this.windowOrigin=origin;
    this.windowClip=clip;
    this.draw(8);
  }
  setRedrawClip(clip:Rect){this.windowClip=clip;}

  drawFrame(point:Point,frame:ScreenFrame){
    const {width,height}=frame,origin=this.target.origin;
    return transferPixels(this.target,this.clip,rgbaSource(frame),{left:0,top:0,right:width,bottom:height},
      point.x+(origin?.x??0),point.y+(origin?.y??0),width,height,false);
  }

  // LAFIMAGE.CPP: the control's aligned image is clipped, never scaled.
  // Its mask is inverted except for 8-bit alpha (as for BitBltMasked).
  drawPicture(point:Point,bounds:Rect,source:PixelSource,mask?:PixelSource){
    return transferPixels(this.target,intersectRects(this.clip,bounds),source,
      {left:0,top:0,right:source.width,bottom:source.height},
      point.x,point.y,source.width,source.height,false,mask,mask?.mode!==4);
  }

  // Control layout uses the original rectangle even when part of it is
  // outside the parent window. Only painting is clipped to visible bounds.
  drawTextBlock(rect:Rect,bounds:Rect,block:TextBlock){
    if(!this.text)return;
    const clip=intersectRects(this.clip,bounds);
    if(clip.right<=clip.left||clip.bottom<=clip.top)return 0;
    const {font,lines,margin,horizontal,vertical,gap,background}=block;
    if(background!==undefined)paintShape(this.target,clip,rect,undefined,this.stroke,background);
    const extra=Math.max(0,rect.bottom-rect.top-block.height);
    const offset=vertical===1?Math.ceil(extra/2):vertical===2?extra:0;
    const state={...block,clip};
    let baseline=offset+margin+Math.round(font.height*0.8);
    for(const line of lines){
      if(line&&this.text.drawText(line,state,this.target,rect,
        {baseline,align:horizontal,margin:horizontal===1?0:margin})===undefined)return;
      baseline+=font.height+gap;
    }
    return 0;
  }

  private target:PixelTarget;
  constructor(private readonly cpu:ArmCpu,private readonly base:PixelTarget,
              private readonly bitmaps:BitmapSource,private readonly fonts?:ScreenFonts,
              private readonly text?:BitmapText){this.target=base;}

  private paint(dst:Rect,stroke=false,fill=1,rx=0,ry=0){
    const tile=fill===2?this.pattern?.source():undefined;
    if(fill===2&&(!tile?.width||!tile.height))return;
    return paintShape(this.target,this.clip,dst,stroke?this.state.pen:undefined,this.stroke,
      tile?tiledBrush(tile,this.target.origin,this.brushOrigin.x,this.brushOrigin.y):fill?this.brush:undefined,rx,ry);
  }

  draw(slot:number,fromContext=false):number|undefined{
    const {cpu}=this;
    const b=cpu.reg(1);
    switch(slot){
      case 4:this.target.origin=readPoint(cpu,b,this.windowOrigin);return 0;
      case 5:
        if(!validDrawMode(b))return;
        this.base.origin=this.target.origin;
        this.target=drawModeTarget(this.base,b);return 0;
      case 6:this.clientClip=readRect(cpu,b,this.target.origin);return 0;
      case 7:this.clientClip=undefined;return 0;
      case 48:{ // GDI.H SetClippingRegion uses absolute device coordinates.
        const count=cpu.u32(b),capacity=cpu.u32(b+8)|0;
        if(cpu.u32(b+4)||count>(capacity<0?-(capacity|0x40000000):capacity))return -6;
        if(count>1)return; // Do not expose the gaps between disjoint rectangles.
        const ptr=capacity<0?b+(capacity&0x40000000?12:20):cpu.u32(b+16);
        this.regionClip=count?readRect(cpu,ptr):{left:0,top:0,right:0,bottom:0};
        return 0;
      }
      case 49:this.regionClip=undefined;return 0;
      case 8:
        this.regionClip=undefined;
        this.target=this.base;
        this.target.writeAlpha=false;
        this.target.origin=this.windowOrigin;this.clientClip=undefined;this.brush=white;this.state={pen:0xff000000};
        this.pattern?.release();this.pattern=undefined;this.brushOrigin={x:0,y:0};
        this.stroke=new GdiPen();this.fill=0;return 0;
      case 9:{
        const font=this.fonts?.fontAt(b);
        if(!font)return;
        this.state.font=font;return 0;
      }
      case 10:this.state.font=undefined;return 0;
      case 11:this.state.underline=!!b;return 0;
      case 12:this.state.strike=!!b;return 0;
      case 15:this.state.pen=cpu.u32(b);return 0;
      case 16:this.stroke.setStyle(b);return 0;
      case 17:this.stroke.setSize(readPenSize(cpu,b,this.target));return 0;
      case 18:this.brush=cpu.u32(b);return 0;
      case 19:if(b>2)return;this.fill=b;return 0;
      case 20:this.brushOrigin=readPoint(cpu,b);return 0;
      case 21:case 22:{
        const next=slot===21?this.bitmaps.retainBitmap?.(b):undefined;
        this.pattern?.release();
        this.pattern=next;
        if(!next&&this.fill===2)this.fill=0;
        if(slot===21&&!next)return;
        return 0;
      }
      case 23:case 24:this.stroke.move(readPoint(cpu,b),slot===24);return 0;
      case 25:case 27:case 28:case 29:case 31:
        return drawStroke(cpu,this.target,this.clip,this.state.pen,this.stroke,
          slot===25?'point':slot===27?'line':slot===28?'lineTo':slot===29?'lineBy':'polyline');
      case 33:case 34:case 35:{
        const rect=readRect(cpu,b,this.target.origin);
        if(slot===34)return this.paint(rect,true,this.fill);
        const radius=slot===33?{x:Infinity,y:Infinity}:readPoint(cpu,cpu.reg(2));
        return this.paint(rect,true,this.fill,radius.x,radius.y);
      }
      case 37:return drawPolygon(cpu,this.target,this.clip,this.state.pen,this.stroke,
        Number(this.fill),box=>this.paint(box));
      case 43:case 44:
        this.state.clip=this.clip;
        return this.text?.draw(slot===43?156:154,this.state,this.target,box=>this.paint(box,false,this.fill));
      case 54:case 55:return this.paint(slot===54?full:readRect(cpu,b,this.target.origin));
      case 60:return b?undefined:0; // SetFaded(false). The LCD always draws unfaded.
      case 38:case 39:case 40:case 41:case 56:case 57:case 58:case 59:case 62:case 63:
        // CFbsBitGc::BitBlt #139/#140 read an off-screen GC, not a bitmap handle.
        if(fromContext)return transferBitmap(cpu,slot,this.target,this.clip,address=>this.bitmaps.contextSource?.(address));
        // A first window paint can BitBlt the whole (0 × 0) bitmap before Create.
        if(slot===57&&this.bitmaps.emptyClient?.(cpu.reg(2)))return 0;
        return transferBitmap(cpu,slot,this.target,this.clip,address=>{
          if(this.bitmaps.bitmapSource)return this.bitmaps.bitmapSource(address);
          const image=this.bitmaps.bitmapPixels(address);
          return image && rgbaSource(image);
        });
    }
  }
}
