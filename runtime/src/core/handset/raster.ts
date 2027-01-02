// SPDX-License-Identifier: MIT
export type Rect = {x: number; y: number; width: number; height: number};

export function rgb565(r: number, g: number, b: number) {
  return ((r & 248) << 8) | ((g & 252) << 3) | ((b & 248) >> 3);
}

export function expand5(value:number) { return (value<<3)|(value>>>2); }

// Replicate the most significant bits so all native values round-trip,
// including signed Java shorts and both byte orders of MRP framebuffers.
export function argbFrom565(pixel:number) {
  const green=(pixel>>>5)&63;
  return 0xff000000|(expand5((pixel>>>11)&31)<<16)|(((green<<2)|(green>>>4))<<8)|expand5(pixel&31);
}

export function intersectRect(a: Rect, b: Rect): Rect {
  const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y);
  return {x,y,
    width:Math.max(0,Math.min(a.x+a.width,b.x+b.width)-x),
    height:Math.max(0,Math.min(a.y+a.height,b.y+b.height)-y)};
}

export function writeRgb565(rgba: Uint8ClampedArray,p:number,color:number){
  const pixel=argbFrom565(color);
  rgba[p]=(pixel>>>16)&255;rgba[p+1]=(pixel>>>8)&255;rgba[p+2]=pixel&255;rgba[p+3]=255;
}

// Build packed values through an RGBA byte view, independent of host endianness.
// Source offsets count bytes. Destination offsets and row lengths count pixels.
let palette:Uint32Array|undefined;
export function rgb565Row(src:Uint8Array,p:number,out:Uint32Array,dst:number,width:number,littleEndian=true){
  if(!palette){
    palette=new Uint32Array(65536);
    const bytes=new Uint8ClampedArray(palette.buffer);
    for(let i=0;i<65536;i++)writeRgb565(bytes,i*4,i);
  }
  const stop=dst+width;
  for(;dst<stop;dst++,p+=2)out[dst]=palette[littleEndian?src[p]|src[p+1]<<8:src[p]<<8|src[p+1]];
}

export function rgb565Rgba(pixels:Uint8Array,littleEndian=true){
  const rgba=new Uint8ClampedArray(pixels.length*2);
  if(pixels.length>=2048 && pixels.length%2===0){
    rgb565Row(pixels,0,new Uint32Array(rgba.buffer),0,pixels.length/2,littleEndian);
  }else{
    for(let i=0,j=0;i<pixels.length;i+=2,j+=4)
      writeRgb565(rgba,j,littleEndian?pixels[i]|pixels[i+1]<<8:pixels[i]<<8|pixels[i+1]);
  }
  return rgba;
}
