// SPDX-License-Identifier: MIT
import {argbFrom565,rgb565} from '../handset/raster.js';
import type {ArmCpu} from './cpu.js';
import {writeRgb565,type MrpDisplayList} from './text-display.js';

export type BitmapRegion={p:number;w:number;h:number;x:number;y:number};
export type BitmapMatrix={a:number;b:number;c:number;d:number;rop:number};
export type Orientation=[number,number,number,number];

// Only signed permutations of the entire image preserve every pixel. Keep
// the orientation, never a reference to the source buffer or an old frame.
export function imageOrientation(m:BitmapMatrix,w:number,h:number,prior?:Orientation):Orientation|undefined{
  const {a,b,c,d}=m;
  if(m.rop!==2||w*h>256*1024)return;
  if(!(b===0&&c===0&&Math.abs(a)===256&&Math.abs(d)===256)&&
     !(w===h&&a===0&&d===0&&Math.abs(b)===256&&Math.abs(c)===256))return;
  const [e,f,g,k]=prior??[1,0,0,1];
  const result:Orientation=[(a*e+b*g)/256,(a*f+b*k)/256,(c*e+d*g)/256,(c*f+d*k)/256];
  if(result[0]===1&&result[3]===1)return;
  return result;
}

export function orientRecord(record:{x:number;y:number;width:number;height:number;rgba:Uint8ClampedArray;transform?:number[]},
    [a,b,c,d]:Orientation){
  const {x,y,width:w,height:h,rgba}=record;
  const original=new Uint8ClampedArray(rgba.length);
  const from=new Uint32Array(rgba.buffer,rgba.byteOffset,w*h),to=new Uint32Array(original.buffer);
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const dx=a*i+b*j+(a<0||b<0?w-1:0),dy=c*i+d*j+(c<0||d<0?h-1:0);
    to[j*w+i]=from[dy*w+dx];
  }
  record.rgba=original;
  record.transform=[a,c,b,d,x+w/2,y+h/2];
}

export function gray565(color:number){
  const pixel=argbFrom565(color);
  const value=Math.round((((pixel>>>16)&255)*30+((pixel>>>8)&255)*59+(pixel&255)*11)/100);
  return rgb565(value,value,value);
}

// Both the native descriptor and MR scripts use a signed 8.8 matrix. Keep
// pixel centers and the same transform for RGB565 and enhanced replay.
export function transformRegion(cpu:ArmCpu,src:BitmapRegion,dst:BitmapRegion,w:number,h:number,
    {a,b,c,d,rop}:BitmapMatrix,key:number,display?:MrpDisplayList,spend?:(cost:number)=>void){
  if(rop!==2&&rop!==6)throw new Error('MRP 未支持的位图变换 ROP：'+rop);
  if(![a,b,c,d].every(n=>Number.isInteger(n)&&n>=-32768&&n<=32767))
    throw new Error('MRP 位图变换矩阵无效');
  if(![src.x,src.y,dst.x,dst.y,w,h].every(n=>Number.isInteger(n)&&n>=-2147483648&&n<=2147483647)||
      w<0||h<0||src.x<0||src.y<0||src.x+w>src.w||src.y+h>src.h)
    throw new Error(spend?'MRP 位图源越界':'MRP 位图变换源区域越界');
  const det=a*d-b*c;
  if(!w||!h||!det){spend?.(10);return;}
  const cx=dst.x+w/2,cy=dst.y+h/2;
  const rx=(Math.abs(a)*w+Math.abs(b)*h)/512,ry=(Math.abs(c)*w+Math.abs(d)*h)/512;
  const left=Math.max(0,Math.floor(cx-rx)),right=Math.min(dst.w,Math.ceil(cx+rx));
  const top=Math.max(0,Math.floor(cy-ry)),bottom=Math.min(dst.h,Math.ceil(cy+ry));
  if(left>=right||top>=bottom){spend?.(10);return;}
  const overlap=src.p<dst.p+dst.w*dst.h*2&&dst.p<src.p+src.w*src.h*2;
  const output=(right-left)*(bottom-top);
  // A clipped copy need only sample the visible pixels. An overlapping
  // transform also needs a snapshot before the first destination write.
  spend?.(10+Math.ceil((output+(overlap?w*h:0))/8));
  const origin=src.p+2*(src.y*src.w+src.x);
  let snapshot:DataView|undefined;
  if(overlap){
    const bytes=new Uint8Array(w*h*2);
    for(let y=0;y<h;y++)bytes.set(cpu.read(origin+y*src.w*2,w*2),y*w*2);
    snapshot=new DataView(bytes.buffer);
  }
  const read=(x:number,y:number)=>snapshot
      ?snapshot.getUint16((y*w+x)*2,cpu.littleEndian)
      :cpu.u16(origin+(y*src.w+x)*2);
  let record;
  if(display&&w*h<=256*1024){
    const rgba=new Uint8ClampedArray(w*h*4);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const color=read(x,y);
      if(rop!==6||color!==key)writeRgb565(rgba,(y*w+x)*4,color);
    }
    record=display.prepare({kind:'bitmap',x:dst.x,y:dst.y,width:w,height:h,rgba,
      transform:[a/256,c/256,b/256,d/256,cx,cy]},left,top,right-left,bottom-top);
  }
  for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
    const dx=x+.5-cx,dy=y+.5-cy;
    const sx=Math.floor((d*dx-b*dy)*256/det+w/2),sy=Math.floor((a*dy-c*dx)*256/det+h/2);
    if(sx<0||sy<0||sx>=w||sy>=h)continue;
    const color=read(sx,sy);
    if(rop!==6||color!==key)cpu.u16(dst.p+(y*dst.w+x)*2,color);
  }
  if(record)display?.commit(record);
}
