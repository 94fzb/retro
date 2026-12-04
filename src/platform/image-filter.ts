import { xbr2x, xbr3x, xbr4x } from 'xbr-js/src/index.js';

// Runs in an isolated Worker; the MIT upstream clamps its own input edges.
// Packed colors use R in the low byte. Canvas RGBA can be viewed directly on
// little-endian hosts; unaligned views and other byte orders use explicit packing.
const littleEndian=new Uint8Array(new Uint32Array([1]).buffer)[0]===1;
const filters={2:xbr2x,3:xbr3x,4:xbr4x};
const options={blendColors:true,scaleAlpha:true};
export function upscaleImage({rgba,width,height,factor}: {rgba: any; width: number; height: number; factor: 2|3|4}){
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>2048||height>2048||width*height>256*1024||![2,3,4].includes(factor)||!(rgba instanceof Uint8Array||rgba instanceof Uint8ClampedArray)||rgba.length!==width*height*4)throw new Error('图片增强尺寸超过限制');
  let pixels;
  if(littleEndian&&rgba.byteOffset%4===0)pixels=new Uint32Array(rgba.buffer,rgba.byteOffset,width*height);
  else{
    pixels=new Uint32Array(width*height);
    for(let i=0;i<pixels.length;i++)pixels[i]=(rgba[i*4]|rgba[i*4+1]<<8|rgba[i*4+2]<<16|rgba[i*4+3]<<24)>>>0;
  }
  const scaled=filters[factor](pixels,width,height,options);
  // Each upstream call owns a fresh output buffer, so it can be transferred
  // without retaining a scaler pool or copying the result a second time.
  let result;
  if(littleEndian)result=new Uint8ClampedArray(scaled.buffer,scaled.byteOffset,scaled.byteLength);
  else{
    result=new Uint8ClampedArray(scaled.length*4);
    for(let i=0;i<scaled.length;i++){const p=scaled[i];result[i*4]=p&255;result[i*4+1]=p>>>8&255;result[i*4+2]=p>>>16&255;result[i*4+3]=p>>>24;}
  }
  return {rgba:result,width:width*factor,height:height*factor};
}
