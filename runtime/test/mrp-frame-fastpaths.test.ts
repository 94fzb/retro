// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {MrpDisplayList,rgb565Rgba,writeRgb565} from '../src/core/mrp/text-display';

test('packed RGB565 matches the scalar path for every colour and either byte order',()=>{
  const expected=new Uint8ClampedArray(65536*4);
  const bytes=new Uint8Array(65536*2+1);
  const data=new DataView(bytes.buffer,1);
  for(const little of [true,false]){
    for(let i=0;i<65536;i++){
      data.setUint16(i*2,i,little);writeRgb565(expected,i*4,i);
    }
    assert.deepEqual(rgb565Rgba(bytes.subarray(1),little),expected);
  }
});

test('dirty ranges retain unrelated rows and discard fully covered layers',()=>{
  const dirtyPixels=new Uint8Array(80);
  const cpu={dirtyPixels,watchWrites(){},read:(_:number,n:number)=>new Uint8Array(n)};
  const list=new MrpDisplayList(cpu as any,0,10,8);
  const draw=(y:number,h:number)=>list.commit(list.prepare({kind:'rect'},2,y,6,h),true);
  draw(0,1);draw(2,4);draw(7,1);
  dirtyPixels[23]=dirtyPixels[57]=1;
  list.sync();
  const records=list.snapshot();
  assert.equal(records[0].mask,undefined);assert.equal(records[2].mask,undefined);
  assert.deepEqual([...records[1].mask.keys()].filter(i=>!records[1].mask[i]),[1,23]);
  assert.equal(dirtyPixels.includes(1),false);
  draw(0,8);
  assert.equal(list.snapshot().length,1);
});
