// Shared by browser screen rendering, Worker image buffers, and pixel-level tests.
import {drawHandsetText} from '../core/handset/font.js';
export const transforms = [
  (w: number,h: number)=>[1,0,0,1,0,0], (w: number,h: number)=>[1,0,0,-1,0,h],
  (w: number,h: number)=>[-1,0,0,1,w,0], (w: number,h: number)=>[-1,0,0,-1,w,h],
  (w: number,h: number)=>[0,1,1,0,0,0], (w: number,h: number)=>[0,1,-1,0,h,0],
  (w: number,h: number)=>[0,-1,1,0,0,w], (w: number,h: number)=>[0,-1,-1,0,h,w],
];
export function imagePosition(x: number,y: number,w: number,h: number,anchor: number){return [x-(anchor&8?w:anchor&1?Math.floor(w/2):0),y-(anchor&32?h:anchor&2?Math.floor(h/2):0)];}
export function paintCommand(c: any, command: any, source: any, createCanvas: (value0: any, value1: any) => any, imageScale=1, targetScale=1) {
  const {op,args:a,color,font,tx,ty,clip,style,stroke=0}=command;
  c.save();
  try{
    c.beginPath();c.rect(...clip);c.clip();c.translate(tx,ty);
    c.imageSmoothingEnabled=false;c.fillStyle=c.strokeStyle='#'+color.toString(16).padStart(6,'0');c.font=font.css;c.lineWidth=1;
    c.globalAlpha=['drawImage','drawRegion','drawRGB','copyArea'].includes(op)?1:(command.alpha??255)/255;
    c.setLineDash(stroke===1?[1,1]:[]);
    if(op==='clearRect')c.clearRect(...a);
    else if(op==='fillRect'){if(a[2]>0&&a[3]>0)c.fillRect(...a);}
    else if(op==='drawRect'){if(a[2]>=0&&a[3]>=0)c.strokeRect(a[0]+.5,a[1]+.5,a[2],a[3]);}
    else if(op==='drawLine'){c.beginPath();c.moveTo(a[0]+.5,a[1]+.5);c.lineTo(a[2]+.5,a[3]+.5);c.stroke();}
    else if(op==='fillRoundRect'||op==='drawRoundRect'){if(a[2]>0&&a[3]>0){c.beginPath();c.roundRect(a[0],a[1],a[2],a[3],Math.max(0,Math.min(a[4],a[5],a[2],a[3])/2));op==='fillRoundRect'?c.fill():c.stroke();}}
    else if(op==='fillTriangle'){c.beginPath();c.moveTo(a[0],a[1]);c.lineTo(a[2],a[3]);c.lineTo(a[4],a[5]);c.closePath();c.fill();}
    else if(op==='fillPolygon'||op==='drawPolygon'){
      const [xs,ys,argb]=a;c.fillStyle=c.strokeStyle='#'+(argb&0xffffff).toString(16).padStart(6,'0');c.globalAlpha=(argb>>>24)/255;
      const d=op==='drawPolygon'?.5:0;c.beginPath();c.moveTo(xs[0]+d,ys[0]+d);for(let i=1;i<xs.length;i++)c.lineTo(xs[i]+d,ys[i]+d);c.closePath();op==='fillPolygon'?c.fill('evenodd'):c.stroke();
    }
    else if(op==='fillArc'||op==='drawArc'){if(a[2]>0&&a[3]>0){c.beginPath();const x=a[0]+a[2]/2,y=a[1]+a[3]/2;if(op==='fillArc')c.moveTo(x,y);c.ellipse(x,y,a[2]/2,a[3]/2,0,-a[4]*Math.PI/180,-(a[4]+a[5])*Math.PI/180,a[5]>0);op==='fillArc'?c.fill():c.stroke();}}
    else if(op==='drawString'){
      const [s,x,y,anchor]=a,w=c.measureText(s).width;
      const left=x-(anchor&8?w:anchor&1?Math.floor(w/2):0),top=y-(anchor&32?font.height:anchor&64?font.baseline:0);
      drawHandsetText(c,s,Math.round(left),top+font.baseline,'alphabetic');
      if(style&4)c.fillRect(left,top+font.baseline+1,w,1);
    }else if(op==='drawTexture'){
      const [x,y,w,h,offsetY,mirror]=a;
      c.beginPath();c.rect(x,y,w,h);c.clip();
      for(let tile=Math.floor(-offsetY/h);tile<Math.ceil((h-offsetY)/h);tile++){
        const top=y+offsetY+tile*h;c.save();
        if(mirror&&Math.abs(tile%2)===1){c.translate(x,top+h);c.scale(1,-1);c.drawImage(source,0,0,w*imageScale,h*imageScale,0,0,w,h);}
        else c.drawImage(source,0,0,w*imageScale,h*imageScale,x,top,w,h);
        c.restore();
      }
    }else if(op==='drawImage'){
      if(source===c.canvas){const copy=createCanvas(source.width,source.height);copy.getContext('2d').drawImage(source,0,0);source=copy;}
      const [,w,h,x,y,anchor]=a;c.drawImage(source,0,0,w*imageScale,h*imageScale,...imagePosition(x,y,w,h,anchor),w,h);
    }else if(op==='drawRegion'){
      const [,sx,sy,w,h,transform,x,y,anchor]=a,sw=transform>=4?h:w,sh=transform>=4?w:h;
      c.translate(...imagePosition(x,y,sw,sh,anchor));c.transform(...transforms[transform](w,h));c.drawImage(source,sx*imageScale,sy*imageScale,w*imageScale,h*imageScale,0,0,w,h);
    }else if(op==='copyArea'){
      const [sx,sy,w,h,x,y,anchor]=a,buffer=createCanvas(w*targetScale,h*targetScale);
      buffer.getContext('2d').drawImage(c.canvas,(sx+tx)*targetScale,(sy+ty)*targetScale,w*targetScale,h*targetScale,0,0,buffer.width,buffer.height);
      c.drawImage(buffer,0,0,buffer.width,buffer.height,...imagePosition(x,y,w,h,anchor),w,h);
    }else if(op==='drawRGB'){
      const [pixels,x,y,w,h,alpha]=a,buffer=createCanvas(w,h),ctx=buffer.getContext('2d'),data=ctx.createImageData(w,h);
      for(let i=0;i<pixels.length;i++){const v=pixels[i];data.data[i*4]=v>>>16&255;data.data[i*4+1]=v>>>8&255;data.data[i*4+2]=v&255;data.data[i*4+3]=alpha?v>>>24:255;}
      ctx.putImageData(data,0,0);
      if(a[6]===3){
        c.imageSmoothingEnabled=true;
        c.drawImage(buffer,x,y,w/3,h/3);
      } else c.drawImage(buffer,x,y);
    }else throw new Error('Unknown drawing operation '+op);
  }finally{c.restore();}
}
