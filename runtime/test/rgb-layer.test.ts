import {keyedLayer} from '../src/core/j2me/rgb-layer.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';

const base={op:'fillRect',args:[0,0,3,1],tx:0,ty:0,clip:[0,0,3,1],color:255,alpha:255,target:7};
const bytes=new Uint8ClampedArray([0,0,255,255,255,0,0,255,255,0,0,255]);
const pixels=[0,0x7fff0000,0x7fff0000];
for(const op of ['fillArc','fillRoundRect','drawRoundRect']){
 test(op+' preserves uniform fade, rejects pixel edits and reused backgrounds',()=>{
  const cmds=[base,{...base,op,color:0xff0000}];
  assert.deepEqual(keyedLayer(cmds,7,3,1,bytes,pixels),{start:1,end:2,opacity:127});
  for(const replacement of [0x80ff0000,0x7f88ff00,0]){
    assert.equal(keyedLayer(cmds,7,3,1,bytes,[0,pixels[1],replacement]),undefined);
  }
  assert.equal(keyedLayer(cmds,8,3,1,bytes,pixels),undefined);
  assert.equal(keyedLayer([...cmds,{...base,op}],7,3,1,bytes,pixels),undefined);
 });
}
