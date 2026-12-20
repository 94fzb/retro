// SPDX-License-Identifier: MIT
export type Rect = {x: number; y: number; width: number; height: number};

export function rgb565(r: number, g: number, b: number) {
  return ((r & 248) << 8) | ((g & 252) << 3) | ((b & 248) >> 3);
}

export function intersectRect(a: Rect, b: Rect): Rect {
  const x=Math.max(a.x,b.x),y=Math.max(a.y,b.y);
  return {x,y,
    width:Math.max(0,Math.min(a.x+a.width,b.x+b.width)-x),
    height:Math.max(0,Math.min(a.y+a.height,b.y+b.height)-y)};
}
