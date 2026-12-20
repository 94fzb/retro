// SPDX-License-Identifier: MIT
import type {MrpVM} from './vm.js';
import {lcdColors,lcdLayout,lcdSoftkeyAt,type LcdPage} from '../handset/lcd-ui.js';

// Hosts that only consume RGBA still receive the current page. Keep the
// guest's RGB565 framebuffer and drawing history untouched.
export function rasterSystemPage(vm:MrpVM,rgba:Uint8ClampedArray,{screen,commands}:LcdPage){
  const {width, height} = vm;
  const rgb=(value:string)=>parseInt(value.slice(1),16);
  const {title,softbar,inset}=lcdLayout;
  const bottom=height-softbar;
  function pixel(x: number, y: number, color: number) {
    const at = (y * width + x) * 4;
    rgba[at] = color >> 16;
    rgba[at + 1] = color >> 8 & 255;
    rgba[at + 2] = color & 255;
    rgba[at + 3] = 255;
  }
  function fill(top: number, bottom: number, color: number) {
    for (let y = Math.max(0, top); y < Math.min(height, bottom); y++)
      for (let x = 0; x < width; x++) pixel(x, y, color);
  }
  function paint(text: string, x: number, y: number, color = rgb(lcdColors.ink), right = width) {
    if (!text || x >= right || y >= height) return;
    const glyph = vm.host.text(text, 16);
    for (let j = Math.max(0, -y); j < glyph.height && y + j < height; j++)
      for (let i = Math.max(0, -x); i < glyph.width && x + i < Math.min(width, right); i++)
        if (glyph.rgba[(j * glyph.width + i) * 4 + 3] >= 128) pixel(x + i, y + j, color);
  }
  fill(0,height,rgb(lcdColors.barBottom));
  fill(title,bottom,rgb(lcdColors.paper));
  fill(bottom,bottom+1,rgb(lcdColors.divider));
  const accent=rgb(lcdColors.accent),rowHeight=screen.page!.rowHeight;
  paint(screen.title,inset,4,accent,width-inset);
  const lines=screen.kind==='list'?screen.items[0].options!:screen.items.map(item=>item.text??'');
  lines.forEach((line,i)=>{
    const y=title+i*rowHeight,selected=i===screen.selected;
    if(selected)fill(y,Math.min(bottom,y+rowHeight),rgb(lcdColors.selection));
    paint(line,inset,y+1,rgb(selected?lcdColors.selectionInk:lcdColors.ink),width-inset);
  });
  paint(commands[0].label,inset,bottom+4,accent);
  paint(commands[1].label,Math.max(0,width-inset-32),bottom+4,accent);
  const indicator=screen.page?.indicator;
  if(indicator)paint(indicator,Math.max(0,(width>>1)-20),bottom+4);
}

export function softkeyAt(vm:MrpVM,x:number,y:number){
  const side=lcdSoftkeyAt(vm.width,vm.height,x,y,true);
  return side==='left'?17:side==='right'?18:null;
}
