// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MrpRenderer} from '../src/platform/mrp-renderer';

function setup(){
  const writes:unknown[]=[];
  const ctx={
    createImageData:()=>({data:new Uint8ClampedArray(4)}),putImageData(){},
    setTransform(){},scale(){},save(){},restore(){},beginPath(){},rect(){},clip(){},
    drawImage(source:unknown){writes.push(source);}
  };
  const createCanvas=(width:number,height:number)=>({width,height,getContext:()=>ctx}) as unknown as HTMLCanvasElement;
  const ready=Promise.withResolvers<boolean>(),texture=createCanvas(2,2);
  const renderer=new MrpRenderer(createCanvas(1,1),{createCanvas,imagePack:{
    preload:()=>ready.promise,identify:async()=> 'sprite',load:async()=>true,
    get:()=>({source:texture,factor:2}),dispose(){}
  }});
  const rgba=new Uint8ClampedArray([255,0,0,255]);
  const blank={width:1,height:1,rgba,drawings:[]};
  const sprite={...blank,drawings:[{kind:'bitmap',width:1,height:1,rgba,background:rgba,rect:[0,0,1,1],x:0,y:0}]};
  renderer.resize(2);renderer.setImageMode('hd');renderer.frame(blank);writes.length=0;
  return {renderer,ready,texture,writes,sprite,blank};
}

test('a new HD sprite replaces a complete frame without an intervening native draw',async t=>{
  const {renderer,ready,texture,writes,sprite}=setup();
  t.after(()=>renderer.dispose());
  renderer.frame(sprite);renderer.frame(sprite);
  assert.equal(writes.length,0);
  ready.resolve(true);await renderer.hdIdle();
  assert.equal(writes.length,2);
  assert.equal(writes.at(-1),texture);
});

test('a slow HD request holds the previous screen and cannot restore an obsolete frame',async t=>{
  const {renderer,ready,writes,sprite,blank,texture}=setup();
  t.after(()=>renderer.dispose());
  renderer.frame(sprite);
  await new Promise(resolve=>setTimeout(resolve,80));
  assert.equal(writes.length,0);
  renderer.frame(blank);
  ready.resolve(true);await renderer.hdIdle();
  assert.ok(!writes.includes(texture));
});
