// SPDX-License-Identifier: MIT
import {drawHandsetText} from './font.js';

type DrawingContext=CanvasRenderingContext2D|OffscreenCanvasRenderingContext2D;

/** The patch is clipped to the original framebuffer. A zero mask byte
 * marks a pixel overwritten later by the guest and unavailable for replay. */
export interface DrawingPatch {
  rect:readonly [number,number,number,number];
  background:Uint8ClampedArray;
  mask?:Uint8Array;
}

export interface TextDrawing extends DrawingPatch {
  kind:'text';
  x:number;
  y:number;
  text:string;
  font:string;
  color:string;
  baseline?:'alphabetic'|'top';
  advances?:Uint8Array;
  ascent?:number;
}

// Undo canonical drawings backwards, then replay them forwards. Restoring
// each patch immediately before its draw would flatten enhanced lower layers.
export function restoreDrawingBackground(rgba:Uint8ClampedArray,width:number,drawings:readonly DrawingPatch[]){
  const clean=rgba.slice();
  for(let i=drawings.length-1;i>=0;i--){
    const {rect:[x,y,w,h],background,mask}=drawings[i];
    if(!mask&&w===width){
      clean.set(background,y*width*4);
      continue;
    }
    for(let row=0;row<h;row++){
      const from=row*w,to=(y+row)*width+x;
      if(!mask){
        clean.set(background.subarray(from*4,(from+w)*4),to*4);
        continue;
      }
      for(let col=0;col<w;col++)if(mask[from+col]){
        const p=(from+col)*4,q=(to+col)*4;
        clean[q]=background[p];clean[q+1]=background[p+1];
        clean[q+2]=background[p+2];clean[q+3]=background[p+3];
      }
    }
  }
  return clean;
}

/** Call between save() and restore() in logical framebuffer coordinates. */
export function clipDrawing(ctx:DrawingContext,{rect:[left,top,w,h],mask}:Pick<DrawingPatch,'rect'|'mask'>){
  ctx.beginPath();
  if(!mask)ctx.rect(left,top,w,h);
  else for(let row=0;row<h;row++){
    let start=-1;
    for(let col=0;col<=w;col++){
      if(col<w&&mask[row*w+col]){if(start<0)start=col;}
      else if(start>=0){ctx.rect(left+start,top+row,col-start,1);start=-1;}
    }
  }
  ctx.clip();
}

/** The caller owns scaling and clipping. MRP records have a top origin. */
export function drawTextRecord(ctx:DrawingContext,record:TextDrawing){
  ctx.font=record.font;
  ctx.fillStyle=record.color;
  drawHandsetText(ctx,record.text,record.x,record.y,record.baseline??'top',record.advances,record.ascent);
}
