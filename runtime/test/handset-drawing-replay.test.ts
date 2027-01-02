// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {clipDrawing,drawTextRecord,restoreDrawingBackground,type TextDrawing} from '../src/core/handset/drawing-replay';
import {MrpRenderer} from '../src/platform/mrp-renderer';

const rgba=(...values:number[])=>new Uint8ClampedArray(values.flatMap(v=>[v,v+1,v+2,255-v]));

test('reverse replay restores overlapping layers while retaining untracked guest pixels',()=>{
  const raw=rgba(1,202,93,204,205,6,107,108,109);
  const before=raw.slice();
  const result=restoreDrawingBackground(raw,3,[
    {rect:[0,2,3,1],background:rgba(7,8,9)},
    {rect:[1,0,1,2],background:rgba(2,5)},
    {rect:[0,0,3,2],background:rgba(1,102,3,4,105,6),mask:Uint8Array.of(0,1,0,1,1,0)},
  ]);
  assert.deepEqual(result,rgba(1,2,93,4,5,6,7,8,9));
  assert.deepEqual(raw,before);
  assert.notEqual(result.buffer,raw.buffer);
});

test('worker replay preserves clipped runs, baseline, font metrics and individual advances',()=>{
  const calls:unknown[][]=[];
  const ctx={
    beginPath(){calls.push(['begin']);},
    rect(...args:number[]){calls.push(['rect',...args]);},
    clip(){calls.push(['clip']);},
    measureText(){return {actualBoundingBoxAscent:7};},
    fillText(...args:unknown[]){calls.push(['text',...args]);},
  } as unknown as OffscreenCanvasRenderingContext2D;
  const record:TextDrawing={
    kind:'text',text:'甲A',font:'16px sans-serif',color:'#102030',x:0,y:7,
    baseline:'alphabetic',ascent:6,advances:Uint8Array.of(16,8),
    rect:[3,5,4,2],background:new Uint8ClampedArray(32),mask:Uint8Array.of(1,1,0,1,0,1,1,1),
  };
  clipDrawing(ctx,record);
  drawTextRecord(ctx,record);
  assert.deepEqual(calls,[
    ['begin'],['rect',3,5,2,1],['rect',6,5,1,1],['rect',4,6,3,1],['clip'],
    ['text','甲',0,8,16],['text','A',16,8,8],
  ]);
  assert.equal(ctx.font,record.font);
  assert.equal(ctx.fillStyle,record.color);
  assert.equal(ctx.textBaseline,'alphabetic');
});

test('scaled MRP text still uses a top origin and skips replay in native font mode',t=>{
  const calls:unknown[][]=[];
  const ctx={
    createImageData:()=>({data:new Uint8ClampedArray(4)}),putImageData(){},
    setTransform(){},scale(){},save(){},restore(){},beginPath(){},clip(){},drawImage(){},
    rect(...args:number[]){calls.push(args);},
    fillText(...args:unknown[]){calls.push([ctx.textBaseline,...args]);},
  } as unknown as CanvasRenderingContext2D;
  const canvas=(width:number,height:number)=>({width,height,getContext:()=>ctx}) as unknown as HTMLCanvasElement;
  const renderer=new MrpRenderer(canvas(1,1),canvas);
  t.after(()=>renderer.dispose());
  renderer.resize(3);
  renderer.frame({width:1,height:1,rgba:rgba(12),texts:[
    {rect:[0,0,1,1],background:rgba(0),text:'M',x:-1,y:0,font:'12px sans-serif',color:'#fff'},
  ]});
  assert.equal(renderer.canvas.width,3);
  assert.deepEqual(calls,[[0,0,1,1],['top','M',-1,0]]);
  renderer.resize(3,false);
  assert.equal(calls.length,2);
});
