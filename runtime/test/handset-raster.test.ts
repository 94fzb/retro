// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {argbFrom565} from '../src/core/handset/raster';
import {drawHandsetText} from '../src/core/handset/font';
import {packNokiaPixel} from '../src/core/j2me/nokia-graphics';
import {rgb565Rgba} from '../src/core/mrp/text-display';
import {displayTexture} from '../src/platform/handset/texture';

test('all Java RGB565 signed shorts round trip through both MRP byte orders',()=>{
  const native=new Uint8Array(65536*2),view=new DataView(native.buffer);
  for(const little of [false,true]){
    for(let i=0;i<=65535;i++)view.setUint16(2*i,i,little);
    const rgba=rgb565Rgba(native,little);
    for(let i=0;i<=65535;i++){
      const signed=i<<16>>16;
      const r=rgba[i*4],g=rgba[i*4+1],b=rgba[i*4+2],a=rgba[i*4+3];
      assert.equal(a,255);
      assert.equal(packNokiaPixel(565,r,g,b,a),signed);
      assert.equal(argbFrom565(signed),packNokiaPixel(8888,r,g,b,a));
      assert.equal(r,((i>>11)<<3)|(i>>13));
      assert.equal(g,((i>>5&63)<<2)|(i>>9&3));
      assert.equal(b,((i&31)<<3)|(i>>2&7));
    }
  }
});

test('text replay preserves guest origins, optional font ascent and fixed cells',()=>{
  const calls:unknown[][]=[];
  const ctx={fillText:(...args:unknown[])=>calls.push(args),
    measureText:()=>({actualBoundingBoxAscent:3})} as unknown as CanvasRenderingContext2D;
  drawHandsetText(ctx,'Hello',5,23,'alphabetic');
  assert.equal(ctx.textBaseline,'alphabetic');
  drawHandsetText(ctx,'W中i',-1,7,'top',new Uint8Array([8,16,8]));
  drawHandsetText(ctx,'g',12,3,'top',undefined,5);
  assert.equal(ctx.textBaseline,'top');
  assert.deepEqual(calls,[['Hello',5,23],['W',-1,7,8],['中',7,7,16],['i',23,7,8],['g',12,1]]);
});

test('HD misses preserve originals and only xBR filters full images or clipped Java atlases',()=>{
  const texture={source:{},factor:4};
  let lookups=0,filters=0,crops=0;
  const request={
    source:{},id:9,region:[0,0,16,16],mode:'hd',scale:2,protectSmall:true,
    pack:{get(){lookups++;return texture;}},key:'reviewed',
    enhancer:{get(){filters++;return texture;}},
    visible(){crops++;return {region:[0,0,8,8],command:{}};},
  } as unknown as Parameters<typeof displayTexture>[0];
  assert.equal(displayTexture({...request,mode:'original'}),null);
  assert.equal(displayTexture({...request,scale:1}),null);
  assert.equal(lookups,0);
  assert.equal(displayTexture(request)?.texture,texture);
  assert.equal(displayTexture({...request,visible:undefined})?.texture,texture);
  assert.equal(lookups,2);
  assert.equal(crops+filters,0);
  assert.equal(displayTexture({...request,key:null,visible:undefined}),null);
  assert.equal(filters,0);
  assert.equal(displayTexture({...request,key:null}),null);
  assert.equal(displayTexture({...request,pack:null,protectSmall:false}),null);
  assert.equal(displayTexture({...request,mode:'unknown'}),null);
  assert.equal(crops+filters,0);
  assert.deepEqual(displayTexture({...request,mode:'xbr'})?.crop?.region,[0,0,8,8]);
  assert.equal(filters,1);
  assert.equal(displayTexture({...request,mode:'xbr',protectSmall:false,allowFilter:()=>false}),null);
  assert.equal(filters,1);
  assert.equal(displayTexture({...request,mode:'xbr',visible:undefined,protectSmall:false})?.texture,texture);
  assert.equal(filters,2);
});
