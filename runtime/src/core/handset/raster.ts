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
