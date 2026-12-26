import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {NesMachine} from '../src/core/nes/machine';
import {NesTileTrace, nesTileRgba} from '../src/core/nes/tiles';
import {HdImagePack} from '../src/platform/hd-image-pack';
import Tile from '../src/vendor/jsnes/tile';
import {makeNesFixture} from './nes-fixture';

const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

test('native video, PCM, battery and legacy snapshots stay independent of HD', () => {
  const rom=makeNesFixture(), a=new NesMachine(rom), b=new NesMachine(rom);
  const keys=new Set<string>();
  const probe=new NesTileTrace([], (key,pixels)=>{
    assert.equal(key,'b:'+digest(pixels));
    keys.add(key);
  });
  for(let i=0;i<15;i++){
    assert.deepEqual(a.step(),b.step(probe));
  }
  assert.equal(keys.size,1);
  const trace = new NesTileTrace([...keys]);
  a.input(7,true);b.input(7,true);
  for(let i=0;i<5;i++){
    const native=a.step(), hd=b.step(trace);
    assert.deepEqual(hd.rgba,native.rgba);
    assert.deepEqual(hd.samples,native.samples);
    assert.deepEqual(hd.battery,native.battery);
    assert.equal(hd.tiles![0],0);
    assert.equal(hd.tiles![24*256+24],256);
    assert.equal(hd.tiles![24*256+25],0);
  }
  const state = a.snapshot();
  assert.equal(state.engine,'jsnes-2.1.0');
  assert.deepEqual(state,b.snapshot());
  b.restore(state);
  assert.equal(b.step(trace).tiles![24*256+24],256);
  assert.equal(b.step().tiles,undefined);
});

test('mutable CHR, palette changes, layer selection and native RGBA fallback',()=>{
  const tile=new Tile(), palette=[0,0x030201,0x060504,0];
  tile.setScanline(0,128,0);
  const pixels=nesTileRgba(tile.pix,palette,0);
  assert.deepEqual([...pixels.slice(0,8)],[1,2,3,255,0,0,0,0]);
  const hash=digest(pixels), trace=new NesTileTrace([hash,'s:'+hash]);
  assert.equal(trace.match(tile,palette,0,false),1);
  assert.equal(trace.match(tile,palette,0,true),2);
  palette[1]++;
  assert.equal(trace.match(tile,palette,0,true),0);
  palette[1]--;
  tile.setScanline(0,0,128);
  assert.equal(trace.match(tile,palette,0,false),0);
  tile.setScanline(0,128,0);
  assert.equal(trace.match(tile,palette,0,false),1);
});

test('PPU composes 8x16 sprites, mirror bits and native occlusion in the actual draw order',()=>{
  const {ppu}=new NesMachine(makeNesFixture()).nes;
  const y=32,x=24,pos=y*256+x;
  const tile=ppu.ptTile[3];
  tile.setScanline(7,1,0);
  ppu.sprPalette[1]=0x345678;
  const key='s:'+digest(nesTileRgba(tile.pix,ppu.sprPalette,0));
  const trace=new NesTileTrace([key]);
  ppu.trace=trace;
  ppu.f_spVisibility=ppu.f_bgVisibility=ppu.f_spriteSize=1;
  const draw=(flags:number,number:number,background:boolean)=>{
    trace.begin();
    ppu.startFrame();
    ppu.scanlineSpriteCount[y]=1;
    ppu.scanlineSecondaryOAM.set([y-1,number,flags,x],32*y);
    if(background){
      ppu.pixrendered[pos]|=256;
      ppu.bgbuffer[pos]=0x123456;
      trace.background[pos]=512;
      trace.output=new Uint32Array(256*240);
    }
    ppu.renderFramePartially(y,1);
    return trace.output?.[pos];
  };
  assert.equal(draw(192,2,true),256|192|63);
  assert.equal(ppu.buffer[pos],0x345678);
  assert.equal(draw(192|32,2,true),512);
  assert.equal(ppu.buffer[pos],0x123456);
  assert.equal(draw(192|32,2,false),256|192|63);
  ppu.ptTile[5].setScanline(7,3,0);
  assert.equal(draw(192,4,true),0);
  assert.equal(ppu.buffer[pos],0x345678);
});

test('NES atlas cells must match the grid, layer and unique source identity',()=>{
  const hash='a'.repeat(64), key='s:'+hash;
  const build=(nesTiles:unknown)=>new HdImagePack({version:1,gameSha256:hash,factor:3,entries:[{
    sourceWidth:16,sourceHeight:8,sourceEncoding:'rgba8',sourceSha256:hash,
    region:[0,0,16,8],atlas:true,sha256:hash,file:hash+'.png',bytes:28,nesTiles,
  }]},{gameSha256:hash,baseUrl:'https://example.test/',decodeImage:async()=>{throw Error('no decode');}});
  assert.deepEqual(build([null,key]).entries[0].nesTiles,[null,key]);
  for (const bad of [[key],[key,key],['x:'+hash,null],{},[2,null]]) assert.throws(()=>build(bad),/NES/);
});
