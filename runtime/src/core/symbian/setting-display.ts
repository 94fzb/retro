import {browserFontFamily,canvasFont,createTextCanvas} from '../handset/font';
import type {PixelSource,ScreenFrame,Rect} from './display';
import {dialogButtonHeight} from './avkon-dialog';

export interface SettingFrame {
  title:string;
  rows:{label:string;value:string;icon?:number}[];
  window?:{first:number;total:number};
  control?:{address:number;rowHeight:number};
  selected:number;
  buttons:string[]; // CBA order: left, right, middle.
  popup?:{labels:string[];selected:number};
}

type Context=OffscreenCanvasRenderingContext2D;
const white='#fff',ink='#122c49',blue='#175fa3';

export function listStart(count:number,selected:number){
  return Math.max(0,Math.min(selected-2,count-5));
}

function visible<T>(rows:T[],selected:number){
  const first=listStart(rows.length,selected);
  return {rows:rows.slice(first,first+5),first,selected:selected-first,total:rows.length};
}

function band(ctx:Context,x:number,y:number,w:number,h:number,top:string,bottom:string){
  const gradient=ctx.createLinearGradient(0,y,0,y+h);
  gradient.addColorStop(0,top);
  gradient.addColorStop(1,bottom);
  ctx.fillStyle=gradient;
  ctx.fillRect(x,y,w,h);
}

function text(ctx:Context,value:string,x:number,y:number,max:number,size:number,color:string,
              bold=false,align:CanvasTextAlign='left'){
  if(!value)return;
  ctx.font=canvasFont(size,browserFontFamily,Number(bold));
  ctx.fillStyle=color;
  ctx.textAlign=align;
  if(ctx.measureText(value).width>max){
    const chars=Array.from(value);
    let lo=0,hi=chars.length;
    while(lo+1<hi){
      const mid=(lo+hi)>>1;
      if(ctx.measureText(chars.slice(0,mid).join('')+'…').width<=max)lo=mid;
      else hi=mid;
    }
    value=chars.slice(0,lo).join('')+'…';
  }
  ctx.fillText(value,x,y);
}

function scroll(ctx:Context,x:number,y:number,h:number,view:{first:number;total:number},page=5){
  if(view.total<=page)return;
  const thumb=Math.min(h,Math.max(8,Math.round(page*h/view.total)));
  ctx.fillStyle='#bfd2e4';
  ctx.fillRect(x,y,4,h);
  ctx.fillStyle=blue;
  ctx.fillRect(x,y+Math.round(view.first*(h-thumb)/(view.total-page)),4,thumb);
}

function commandBar(ctx:Context,buttons:string[],y:number,height=dialogButtonHeight){
  band(ctx,0,y,240,height,'#27639a','#103e70');
  const middle=y+height/2;
  const side=buttons[2]?68:104;
  text(ctx,buttons[0],9,middle,side,15,white,true);
  text(ctx,buttons[1],231,middle,side,15,white,true,'right');
  text(ctx,buttons[2],120,middle,74,15,white,true,'center');
}

/** The system setting list covers the whole 240×320 application screen.
 * Keep one raster per display, independent of the underlying guest window. */
export class SettingDisplay {
  private ctx?:Context|null;
  private cached?:{key:string;pixels:Uint8ClampedArray};
  private bar?:{key:string;pixels:Uint8ClampedArray};
  private listContext?:Context|null;

  // A plain CEikTextListBox can be a narrow child beside a native
  // details pane. Composite only inside its visible control bounds.
  drawList(frame:ScreenFrame,model:SettingFrame,area:Rect){
    if(typeof OffscreenCanvas==='undefined'||!model.control||!model.window)return;
    const scale=frame.width/240,row=model.control.rowHeight;
    const x=Math.max(0,area.left),y=Math.max(0,area.top);
    const w=Math.min(240,area.right)-x,h=Math.min(320,area.bottom)-y;
    if(w<1||h<1)return;
    const width=w*scale,height=h*scale;
    if(!this.listContext||this.listContext.canvas.width!==width||this.listContext.canvas.height!==height)
      this.listContext=createTextCanvas(width,height,'zh-CN').getContext('2d');
    const ctx=this.listContext;
    if(!ctx)return;
    ctx.setTransform(scale,0,0,scale,0,0);
    ctx.textBaseline='middle';
    ctx.fillStyle=white;
    ctx.fillRect(0,0,w,h);
    const page=Math.max(1,model.rows.length),space=model.window.total>page?5:0;
    model.rows.forEach(({label},i)=>{
      const top=area.top-y+i*row,active=i===model.selected-model.window!.first;
      if(active)band(ctx,0,top,w,row,'#307fca','#104e93');
      text(ctx,label,area.left-x+3,top+row/2,w-space-5,Math.min(16,row),active?white:ink);
    });
    if(space)scroll(ctx,w-space,0,h,model.window,page);
    const pixels=ctx.getImageData(0,0,width,height).data;
    for(let i=0;i<height;i++)frame.rgba.set(pixels.subarray(4*i*width,4*(i+1)*width),
      4*((y*scale+i)*frame.width+x*scale));
  }

  drawButtons(frame:ScreenFrame,buttons:string[],modal=true){
    if(typeof OffscreenCanvas==='undefined')return;
    const barHeight=modal?dialogButtonHeight:24;
    const {width}=frame,scale=width/240,height=barHeight*scale;
    const key=JSON.stringify([width,height,buttons]);
    if(this.bar?.key!==key){
      const ctx=createTextCanvas(width,height,'zh-CN').getContext('2d');
      if(!ctx)return;
      ctx.setTransform(scale,0,0,scale,0,0);
      ctx.textBaseline='middle';
      commandBar(ctx,buttons,0,barHeight);
      this.bar={key,pixels:ctx.getImageData(0,0,width,height).data};
    }
    frame.rgba.set(this.bar.pixels,frame.rgba.length-this.bar.pixels.length);
  }

  draw(frame:ScreenFrame,model:SettingFrame,iconSource?:(address:number)=>{bitmap:PixelSource;mask?:PixelSource}|undefined):void{
    if(typeof OffscreenCanvas==='undefined')return;
    const {width,height}=frame;
    if(this.ctx===undefined||this.ctx&&(this.ctx.canvas.width!==width||this.ctx.canvas.height!==height))
      this.ctx=createTextCanvas(width,height,'zh-CN').getContext('2d');
    const ctx=this.ctx;
    if(!ctx)return;
    const list=model.window?{...model.window,rows:model.rows,selected:model.selected-model.window.first}
      :visible(model.rows,model.selected);
    const popup=model.popup&&visible(model.popup.labels,model.popup.selected);
    const buttons=popup?['确定','取消']:model.buttons;
    // Serialize only visible items, including the scrollbar position. A guest
    // can mutate the same row object between two snapshots.
    const key=JSON.stringify([width,height,model.title,list,popup,buttons]);
    if(this.cached?.key!==key){
      const scale=Math.max(1,width/240);
      ctx.setTransform(scale,0,0,scale,0,0);
      ctx.textBaseline='middle';
      band(ctx,0,0,240,320,white,'#e4f1fc');
      band(ctx,0,0,240,34,'#edf7ff','#b7d8f4');
      ctx.fillStyle='#739abd';
      ctx.fillRect(0,34,240,1);
      text(ctx,model.title,11,17,218,18,ink,true);
      const w=list.total>5?225:232;
      list.rows.forEach(({label,value,icon},i)=>{
        const y=37+50*i,active=i===list.selected;
        if(active)band(ctx,4,y,w,49,'#307fca','#104e93');
        ctx.fillStyle=active?'#0a417b':'#c4d6e6';
        ctx.fillRect(4,y+49,w,1);
        const source=icon&&iconSource?.(icon);
        if(source)this.drawIcon(ctx,source.bitmap,source.mask,y);
        const shift=source?32:0;
        text(ctx,label,12+shift,y+(value?14:24),w-16-shift,16,active?white:ink);
        text(ctx,value,22+shift,y+35,w-26-shift,14,active?'#e2f5ff':blue);
      });
      scroll(ctx,233,38,247,list);

      if(popup){
        ctx.fillStyle='rgba(4,24,50,0.46)';
        ctx.fillRect(0,0,240,290);
        const h=40+popup.rows.length*34,y=Math.floor((290-h)/2);
        ctx.fillStyle='#204669';
        ctx.fillRect(11,y-1,218,h+2);
        ctx.fillStyle=white;
        ctx.fillRect(12,y,216,h);
        band(ctx,12,y,216,34,'#e8f5ff','#bcd8ef');
        text(ctx,list.rows[list.selected]?.label??'',22,y+17,196,16,ink,true);
        popup.rows.forEach((label,i)=>{
          const top=y+36+34*i,active=i===popup.selected;
          if(active)band(ctx,15,top,popup.total>5?202:210,34,'#307fca','#104e93');
          ctx.beginPath();
          ctx.arc(30,top+17,6,0,2*Math.PI);
          ctx.strokeStyle=active?white:blue;
          ctx.stroke();
          if(active){
            ctx.beginPath();
            ctx.arc(30,top+17,3,0,2*Math.PI);
            ctx.fillStyle=white;
            ctx.fill();
          }
          text(ctx,label,44,top+17,166,16,active?white:ink);
        });
        scroll(ctx,220,y+36,h-40,popup);
      }

      commandBar(ctx,buttons,290);
      this.cached={key,pixels:ctx.getImageData(0,0,width,height).data};
    }
    frame.rgba.set(this.cached.pixels);
  }

  private iconCanvas?:Context|null;
  private drawIcon(ctx:Context,bitmap:PixelSource,mask:PixelSource|undefined,y:number){
    const {width,height}=bitmap;
    if(!width||!height)return;
    if(this.iconCanvas===undefined)this.iconCanvas=createTextCanvas(32,32,'zh-CN').getContext('2d');
    const target=this.iconCanvas;
    if(!target)return;
    if(mask&&(mask.width!==width||mask.height!==height))mask=undefined;
    const factor=32/Math.max(width,height),w=Math.max(1,Math.round(width*factor)),h=Math.max(1,Math.round(height*factor));
    const image=target.createImageData(w,h),data=image.data;
    for(let row=0;row<h;row++)for(let col=0;col<w;col++){
      const x=Math.floor(col*width/w),v=Math.floor(row*height/h);
      const rgb=bitmap.read(x,v),i=4*(row*w+col);
      data[i]=rgb>>>16&255;data[i+1]=rgb>>>8&255;data[i+2]=rgb&255;
      if(mask){
        const level=mask.read(x,v)&255;
        data[i+3]=mask.mode===4?level:255-level;
      }else data[i+3]=rgb>>>24;
    }
    target.putImageData(image,0,0);
    ctx.drawImage(target.canvas,0,0,w,h,24-w/2,y+24-h/2,w,h);
  }
}
