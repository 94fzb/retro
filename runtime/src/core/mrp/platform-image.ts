// SPDX-License-Identifier: MIT
import {handsetImageInfo,type HandsetImageInfo} from '../handset/image.js';
import {intersectRect,rgb565,argbFrom565} from '../handset/raster.js';
import {lcdBounds,type DrawTarget} from './drawing.js';
import {writeRgb565} from './text-display.js';
import type {MrpVM} from './vm.js';

const FORMAT={bmp:0,jpeg:1,png:2,gif:3};
const MAX_BYTES=4*1024*1024,MAX_PIXELS=1024*1024;
const gbk=new TextDecoder('gbk',{fatal:true});
type Pixels=Uint8ClampedArray;
function valid(w:number,h:number){
  return w>0&&h>0&&w<=2048&&h<=2048&&w*h<=MAX_PIXELS;
}

// T_DSM_GET_IMG_INFO, T_DSM_IMG_DECODE and T_DRAW_DIRECT_REQ use
// different field orders. Keep image bytes private across an async decode.
function source(vm:MrpVM,ptr:number,length:number,kind:number) {
  if(!ptr||length>MAX_BYTES)return;
  if(kind===1&&length)return vm.cpu.read(ptr,length);
  if(kind!==0||length>2048)return;
  const name=vm.rawString(ptr,length||2049);
  if(!name.length||name.length>2048)return;
  let key:string;
  try{key=vm.files.resolve(gbk.decode(name));}catch{return;}
  const mounted=vm.files.mounted.get(key);
  if(mounted)return mounted.length<=MAX_BYTES?mounted:undefined;
  const bytes=vm.files.data.files[key];
  if(bytes&&bytes.length<=MAX_BYTES)return Uint8Array.from(bytes);
}

export class MrpPlatformImage {
  private last?:{bytes:Uint8Array<ArrayBuffer>;width:number;height:number;rgba:Pixels};
  private async decode(vm:MrpVM,data:Uint8Array<ArrayBuffer>,info:HandsetImageInfo,width:number,height:number) {
    const {host}=vm;
    if(!host.decodeImage||!host.createCanvas)return;
    const previous=this.last;
    if(previous&&previous.width===width&&previous.height===height&&data.length===previous.bytes.length&&
       data.every((b,i)=>b===previous.bytes[i]))return previous.rgba;
    const bytes=data.slice();
    try{
      const image=await host.decodeImage(bytes);
      try{
        if(vm.stopped||image.width!==info.width||image.height!==info.height)return;
        const ctx=host.createCanvas(width,height).getContext('2d');
        ctx.imageSmoothingEnabled=false;
        ctx.drawImage(image,0,0,width,height);
        const rgba=ctx.getImageData(0,0,width,height).data;
        if(!(rgba instanceof Uint8ClampedArray)||rgba.length!==width*height*4)return;
        this.last={bytes,width,height,rgba};
        return rgba;
      }finally{image.close?.();}
    }catch{return;}
  }

  async call(vm:MrpVM,op:3001|3002|3010,input:number,length:number,output:number,
             lengthOut:number,callbackOut:number,screen:()=>DrawTarget,check:(p:number,n:number)=>void){
    if(!input||length!==(op===3001?12:op===3002?24:28))return -1;
    const c=vm.cpu;
    c.range(input,length);
    const field=(i:number)=>c.u32(input+4*i);
    const bytes=source(vm,field(0),field(1),field(op===3002?4:2));
    if(!bytes?.length)return -1;
    c.chargeImage(bytes.length);
    const info=handsetImageInfo(bytes);
    if(!info||!valid(info.width,info.height))return -1;
    if(op===3001){
      const result=new Uint8Array(12),view=new DataView(result.buffer);
      [info.width,info.height,FORMAT[info.format]].forEach((v,i)=>view.setUint32(i*4,v,c.littleEndian));
      return vm.platformResult('image-info',result,output,lengthOut,callbackOut);
    }
    const direct=op===3010;
    const width=field(direct?5:2),height=field(direct?6:3);
    // The direct screen command accepts 0,0 for the original size.
    const natural=direct&&!width&&!height;
    const w=natural?info.width:width,h=natural?info.height:height;
    if(!valid(w,h))return -1;
    const x=direct?field(3)|0:0,y=direct?field(4)|0:0;
    const target=direct?screen():{width:w,height:h,framebuffer:field(5)};
    if(!target.framebuffer)return -1;
    if(!direct)check(target.framebuffer,w*h*2);
    c.chargeImage(4*(info.width*info.height+w*h));
    const rgba=await this.decode(vm,bytes,info,w,h);
    if(!rgba||vm.stopped)return -1;
    paint(vm,target,x,y,w,h,rgba,direct);
    if(target===vm)vm.redraw();
    return 0;
  }
}

function paint(vm:MrpVM,target:DrawTarget,x:number,y:number,w:number,h:number,pixels:Pixels,direct:boolean){
  const area=intersectRect(lcdBounds(target),{x,y,width:w,height:h});
  if(!area.width||!area.height)return;
  // Record full sprites even at a clipped edge so the shared HD matcher sees
  // the same image. Preserve native RGB565 for application pixel reads.
  const rgba=target===vm?new Uint8ClampedArray(w*h*4):null;
  const record=rgba&&vm.displayList.prepare({kind:'bitmap',x,y,width:w,height:h,rgba},area.x,area.y,area.width,area.height);
  let opaque=true,partialAlpha=false;
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const at=(j*w+i)*4,alpha=direct?pixels[at+3]:255;
    if(alpha<255)opaque=false;
    if(!alpha)continue;
    const r=pixels[at],g=pixels[at+1],b=pixels[at+2];
    let color=rgb565(r,g,b);
    if(rgba){
      writeRgb565(rgba,at,color);rgba[at+3]=alpha;
    }
    const px=x+i,py=y+j;
    if(px<0||py<0||px>=target.width||py>=target.height)continue;
    const dest=target.framebuffer+(py*target.width+px)*2;
    if(alpha<255){
      partialAlpha=true;
      const old=argbFrom565(vm.cpu.u16(dest));
      const mix=(channel:number,shift:number)=>Math.round((channel*alpha+((old>>>shift)&255)*(255-alpha))/255);
      color=rgb565(mix(r,16),mix(g,8),mix(b,0));
    }
    vm.cpu.u16(dest,color);
  }
  if(target===vm)vm.displayList.commit(record,opaque,partialAlpha);
}
