import {createTextCanvas,drawHandsetText} from '../handset/font';
import type {ArmCpu} from '../handset/arm';
import {over,readPoint,readRect,type PixelTarget,type Point,type Rect} from './display';
import type {ScreenFont,ScreenFonts} from './fonts';

export interface TextState {
  font?:ScreenFont;
  pen:number;
  clip?:Rect;
  lastX?:number;
  lastY?:number;
  underline?:boolean;
  strike?:boolean;
}

export interface TextBlock extends TextState {
  font:ScreenFont;
  lines:string[];
  height:number;
  gap:number;
  margin:number;
  horizontal:number;
  vertical:number;
  background?:number;
}

// BITGDI2U.DEF #152-156 and bitgdi/sbit/TEXT.CPP. The text origin is an
// alphabetic baseline. Only the overloads with a baseline offset fill a box.
export class BitmapText {
  private ctx?:OffscreenCanvasRenderingContext2D|null;
  constructor(private readonly cpu:ArmCpu,private readonly fonts:ScreenFonts){}

  draw(n:number,gc:TextState,target:PixelTarget,fill:(box:Rect)=>number|undefined){
    const {cpu,fonts}=this;
    if(!gc.font||n<152||n>156)return;
    const text=fonts.readText(cpu.reg(1));
    const pos=cpu.reg(2);
    const box=n>=153&&n<=155?readRect(cpu,pos,target.origin):undefined;
    const boxed=n===154||n===155;
    if(!boxed&&!text.length)return 0;
    // #155 takes a deprecated, ignored text width before alignment.
    const arg=n===155?5:4;
    const layout=boxed?{align:cpu.argument(arg),margin:cpu.argument(arg+1)|0,baseline:cpu.reg(3)|0,fill}:undefined;
    return this.drawText(text,gc,target,box,layout,n===156?readPoint(cpu,pos,target.origin):undefined);
  }

  // Coordinates have already been translated to the backing surface. Native
  // widgets use this same glyph mask and retained text path without changing
  // application registers, stack arguments or the current graphics context.
  drawText(text:string,gc:TextState,target:PixelTarget,box?:Rect,
           layout?:{align:number;margin:number;baseline:number;fill?:(box:Rect)=>number|undefined},point?:Point){
    const {font,clip,pen}=gc;
    if(!font)return;
    // Bound shaping even when the entire run falls outside the destination.
    target.charge(256+text.length*Math.max(16,font.height*font.height));
    const metrics=this.fonts.measure(font,text),advance=Math.round(metrics.width);
    const left=Math.min(0,-Math.ceil(metrics.actualBoundingBoxLeft??0));
    const right=Math.max(advance,Math.ceil(metrics.actualBoundingBoxRight??0));
    const ox=target.origin?.x??0,oy=target.origin?.y??0;
    let x=(gc.lastX??0)+ox,y=(gc.lastY??0)+oy;
    if(point){
      ({x,y}=point);
    }else if(layout&&box){
      const {align,margin}=layout;
      y=box.top+layout.baseline;
      switch(align){
        case 0:x=box.left+margin-left;break;
        case 1:x=box.left+Math.floor((box.right-box.left)/2)+margin-Math.floor((left+right)/2);break;
        case 2:x=box.right-margin-right;break;
        default:return;
      }
    }
    if(!layout)x-=left;
    // The next DrawText without a point uses the logical cursor, even if
    // SetOrigin has changed between calls.
    gc.lastX=x+advance-ox;gc.lastY=y-oy;
    if(layout?.fill&&box&&layout.fill(box)===undefined)return;
    // In Node diagnostics only the text advance and background are available.
    if(!text.length||!(pen>>>24)||typeof OffscreenCanvas==='undefined')return 0;

    const line=Math.max(1,Math.floor(font.height/10));
    const underline=1+Math.floor(line/2);
    const strike=-Math.floor(Math.round(font.height*0.8)*5/12)-1;
    const ascent=Math.max(Math.ceil(metrics.actualBoundingBoxAscent??font.height),gc.strike?-strike:0);
    const descent=Math.max(Math.ceil(metrics.actualBoundingBoxDescent??font.height/4),gc.underline?underline+line:0);
    const x0=Math.max(0,x+left,box?.left??0,clip?.left??0);
    const y0=Math.max(0,y-ascent,box?.top??0,clip?.top??0);
    const w=Math.min(target.width,x+right,box?.right??target.width,clip?.right??target.width)-x0;
    const h=Math.min(target.height,y+descent,box?.bottom??target.height,clip?.bottom??target.height)-y0;
    if(w<=0||h<=0)return 0;
    if(w>8192||h>2048||w*h>4*1024*1024)throw Error('S60 文字绘制区域超过预算');
    target.charge(w*h);
    // Reuse a transparent mask. Read back only the intersection of glyph
    // bounds, user clip, text box and device, never the whole backing bitmap.
    if(!this.ctx||this.ctx.canvas.width<w||this.ctx.canvas.height<h)
      this.ctx=createTextCanvas(w,h,'zh-CN').getContext('2d');
    const ctx=this.ctx;
    if(!ctx)return;
    ctx.clearRect(0,0,w,h);
    ctx.font=font.css;
    drawHandsetText(ctx,text,x-x0,y-y0,'alphabetic');
    if(gc.underline)ctx.fillRect(x-x0,y-y0+underline,advance,line);
    if(gc.strike)ctx.fillRect(x-x0,y-y0+strike,advance,line);
    const {data}=ctx.getImageData(0,0,w,h);
    const lines:[number,number,number,number][]=[];
    if(gc.underline)lines.push([0,underline,advance,line]);
    if(gc.strike)lines.push([0,strike,advance,line]);
    const retained=target.textLayer?.record(target,{
      kind:'text',text,x,y,font:font.css,baseline:'alphabetic',rect:[x0,y0,w,h],lines,
      color:'#'+(((pen<<8)|(pen>>>24))>>>0).toString(16).padStart(8,'0'),
    });
    for(let v=0,i=3;v<h;v++)for(let u=0;u<w;u++,i+=4){
      const alpha=data[i]*(pen>>>24)/255;
      if(!alpha)continue;
      const dx=x0+u,dy=y0+v;
      target.write(dx,dy,alpha===255?pen:over(pen,alpha,target.read(dx,dy)),retained);
    }
    return 0;
  }
}
