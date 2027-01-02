// SPDX-License-Identifier: MIT
import {intersectRect,rgb565,type Rect} from '../handset/raster.js';
import {mrpGlyphs,mrpGlyphWidth} from './display-metrics.js';
import type {ArmCpu} from './cpu.js';

export type DrawTarget = {framebuffer:number; width:number; height:number};
export const lcdBounds = (target: DrawTarget): Rect => ({x:0,y:0,width:target.width,height:target.height});

// AAPCS32 passes both structs by value. The first half of mr_screenRectSt
// fits in r3, the rest of the rectangle and the RGB triple go on the stack.
export function textArguments(cpu: ArmCpu) {
  const xy=cpu.argument(3),wh=cpu.argument(4),rgb=cpu.argument(5);
  const pair=(value:number)=>cpu.littleEndian?[value&65535,value>>>16]:[value>>>16,value&65535];
  const [x,y]=pair(xy),[width,height]=pair(wh);
  const color=cpu.littleEndian?rgb565(rgb,rgb>>>8,rgb>>>16):rgb565(rgb>>>24,rgb>>>16,rgb>>>8);
  return {rect:{x,y,width,height},color,flags:cpu.argument(6)};
}

// The return value is a position in decoded UCS-2, even with GBK input.
// Layout uses handset cells, not browser font advances. Clip each run to
// the requested rectangle before recording it for sharp text replay.
export function layoutText(text:string,x:number,y:number,rect:Rect,wrap:boolean,target:DrawTarget,
    draw:(line:string,x:number,y:number,clip:Rect)=>void,metrics:Parameters<typeof mrpGlyphWidth>[1]=mrpGlyphs) {
  const clip=intersectRect(rect,lcdBounds(target));
  if (!clip.width||!clip.height) return 0;
  const lineHeight=metrics.ChineseHigh;
  const right=rect.x+rect.width,bottom=rect.y+rect.height;
  let px=x,py=y,start=0,advance=0,first=text.length;
  const flush=(end:number)=>{
    if(end>start&&py<clip.y+clip.height&&py+lineHeight>clip.y){
      const run=intersectRect(clip,{x:px,y:py,width:advance,height:lineHeight});
      if(run.width&&run.height)draw(text.slice(start,end),px,py,run);
    }
    advance=0;
  };
  for(let i=0;i<text.length;i++){
    const code=text.charCodeAt(i);
    if(code===10||code===13){
      flush(i);
      if(!wrap)return Math.min(first,i);
      if(code===13&&text.charCodeAt(i+1)===10)i++;
      px=rect.x;py+=lineHeight;start=i+1;
      continue;
    }
    const width=mrpGlyphWidth(code,metrics);
    if(wrap&&px+advance+width>right){
      flush(i);
      if(width>rect.width)return Math.min(first,i);
      px=rect.x;py+=lineHeight;start=i;
    }
    if(py>=bottom||py>=target.height||px+advance>=right){
      flush(i);
      return Math.min(first,i);
    }
    if(px+advance<clip.x||px+advance+width>clip.x+clip.width||
        py<clip.y||py+lineHeight>clip.y+clip.height) first=Math.min(first,i);
    // Keep long, partially visible strings within the host's raster limit.
    if(px+advance+width<=clip.x){
      px+=advance+width;advance=0;start=i+1;
    }else if(px+advance>=clip.x+clip.width){
      flush(i);
      return Math.min(first,i);
    }else advance+=width;
  }
  flush(text.length);
  return first;
}

// Collision is defined by the unenhanced framebuffer. Transparent source
// pixels do not participate and a query must not draw or invalidate pixels.
export function bitmapCheck(cpu:ArmCpu,target:DrawTarget,pointer:number,rect:Rect,key:number,background:number) {
  const area=intersectRect(rect,lcdBounds(target));
  let hits=0;
  for(let y=area.y;y<area.y+area.height;y++){
    let src=pointer+2*((y-rect.y)*rect.width+area.x-rect.x);
    let dst=target.framebuffer+2*(y*target.width+area.x);
    for(let x=0;x<area.width;x++,src+=2,dst+=2)
      if(cpu.u16(src)!==key&&cpu.u16(dst)!==background)hits++;
  }
  return hits;
}

export function adjustContrast(cpu:ArmCpu,target:DrawTarget,rect:Rect,r:number,g:number,b:number) {
  const area=intersectRect(rect,lcdBounds(target));
  const scale=(value:number,factor:number,max:number)=>Math.max(0,Math.min(max,Math.floor(value*factor/256)));
  for(let y=area.y;y<area.y+area.height;y++){
    let addr=target.framebuffer+2*(y*target.width+area.x);
    for(let x=0;x<area.width;x++,addr+=2){
      const c=cpu.u16(addr);
      cpu.u16(addr,(scale(c>>>11,r,31)<<11)|(scale((c>>>5)&63,g,63)<<5)|scale(c&31,b,31));
    }
  }
}
