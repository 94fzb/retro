// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeHandsetGif} from '../src/core/handset/gif';

const red=[255,0,0,255],green=[0,255,0,255],blue=[0,0,255,255],white=[255,255,255,255],clear=[0,0,0,0];
const palette=[red,green,blue,white].flatMap(color=>color.slice(0,3));
const word=(n:number)=>[n&255,n>>>8];
const header=(w:number,h:number,global=true)=>[
  ...Buffer.from('GIF89a'),...word(w),...word(h),global?0x81:0,3,0,...(global?palette:[]),
];
const control=(disposal:number,delay:number,transparent?:number)=>[
  0x21,0xf9,4,disposal<<2|Number(transparent!==undefined),...word(delay),transparent??0,0,
];
const rect=(x:number,y:number,w:number,h:number,flags=0)=>[0x2c,...word(x),...word(y),...word(w),...word(h),flags];
// Encode literals with a clear before each pixel so codes stay three bits.
// Single-byte sub-blocks make some codes span two blocks.
function literals(...indices:number[]){
  const data=[2];
  let value=0,bits=0;
  for(const code of [...indices.flatMap(index=>[4,index]),5]){
    value|=code<<bits;
    bits+=3;
    if(bits>=8){data.push(1,value&255);value>>>=8;bits-=8;}
  }
  if(bits)data.push(1,value);
  return [...data,0];
}
const gif=(...parts:number[][])=>Uint8Array.from([...parts.flat(),0x3b]);

test('GIF87a accepts a local palette on a sliced buffer without metadata',()=>{
  const bytes=gif(header(2,1,false),rect(0,0,2,1,0x81),palette,literals(0,2));
  bytes[4]=55;
  const buffer=Uint8Array.from([8,9,...bytes,7]).subarray(2,2+bytes.length);
  const decoded=decodeHandsetGif(buffer,8);
  assert.deepEqual([decoded.width,decoded.height,decoded.frames.length],[2,1,1]);
  assert.equal(decoded.frames[0].durationUs,0);
  assert.deepEqual(decoded.frames[0].rgba,Uint8ClampedArray.from([...red,...blue]));
});

test('GIF89a preserves transparency, exact delays and independent composited frames after disposal',()=>{
  const bytes=gif(header(3,1),
    [0x21,0xff,11,...Buffer.from('NETSCAPE2.0'),3,1,0,0,0],
    control(1,10,0),[0x21,0xfe,2,0x2c,0x3b,0],rect(0,0,3,1),literals(0,1,2),
    control(2,40),rect(0,0,1,1),literals(0),
    control(3,3),rect(1,0,1,1),literals(2),
    control(3,1),rect(2,0,1,1),literals(0),
    control(2,65535,3),rect(1,0,2,1),literals(3,0),
    rect(0,0,1,1),literals(2));
  const {frames}=decodeHandsetGif(bytes,72);
  assert.deepEqual(frames.map(f=>f.durationUs),[100000,400000,30000,10000,655350000,0]);
  assert.deepEqual(frames.map(f=>[...f.rgba]),[
    [clear,green,blue],[red,green,blue],[white,blue,blue],
    [white,green,red],[white,green,red],[blue,clear,clear],
  ].map(row=>row.flat()));
  frames[0].rgba.fill(123);
  assert.deepEqual([...frames[1].rgba],[...red,...green,...blue]);
  assert.throws(()=>decodeHandsetGif(bytes,71),RangeError);
});

test('restoring the first GIF frame recovers the original background behind partial frames',()=>{
  const bytes=gif(header(2,1),control(3,0),rect(1,0,1,1),literals(0),rect(0,0,1,1),literals(1));
  const {frames}=decodeHandsetGif(bytes,16);
  assert.deepEqual([...frames[0].rgba],[...white,...red]);
  assert.deepEqual([...frames[1].rgba],[...green,...white]);
});

test('GIF interlace uses local frame height and all four passes',()=>{
  const order=[0,8,4,2,6,1,3,5,7],colors=[red,green,blue,white];
  const bytes=gif(header(2,10),rect(1,1,1,9,64),literals(...order.map(y=>y%4)));
  const {frames}=decodeHandsetGif(bytes,80);
  const expected=[...white,...white];
  for(let i=0;i<9;i++)expected.push(...white,...colors[i%4]);
  assert.deepEqual([...frames[0].rgba],expected);
});

test('GIF LZW expands the next dictionary code, grows code width and resets on clear',()=>{
  // 4(clear),1,6(11),7(111) at three bits, 4(clear) at four, then 2,5(end) at three.
  const data=4|1<<3|6<<6|7<<9|4<<12|2<<16|5<<19;
  const bytes=gif(header(7,1),rect(0,0,7,1),[2,3,data&255,data>>>8&255,data>>>16,0]);
  const {frames}=decodeHandsetGif(bytes,28);
  assert.deepEqual([...frames[0].rgba],[...Array(6).fill(green).flat(),...blue]);
});

test('GIF rejects truncated blocks, bad codes, unbounded rectangles and missing colors',()=>{
  const good=gif(header(2,1),control(0,1),rect(0,0,2,1),literals(1,2));
  const invalid=(bytes:Uint8Array)=>assert.throws(()=>decodeHandsetGif(bytes,1024),
    e=>e instanceof Error&&!(e instanceof RangeError));
  for(let end=0;end<good.length;end++)invalid(good.subarray(0,end));
  for(const bytes of [
    gif(header(0,1)),gif(header(1,1)),gif(header(1,1),[0x21,0xfe,255]),
    gif(header(1,1,false),rect(0,0,1,1),literals(1)),
    gif(header(1,1),control(4,1),rect(0,0,1,1),literals(1)),
    gif(header(1,1),rect(0,0,0,1),literals(0)),
    gif(header(1,1),rect(1,0,1,1),literals(0)),
    gif(header(1,1),rect(0,0,1,1),literals(1,2)),
    gif(header(2,1),rect(0,0,2,1),literals(0)),
    gif(header(1,1),rect(0,0,1,1,128),palette.slice(0,6),literals(3)),
    gif(header(1,1),rect(0,0,1,1),[2,1,4|7<<3,0]),
    gif(header(1,1),rect(0,0,1,1),[9,2,0,0,0]),
  ])invalid(bytes);
});

test('GIF limits logical canvas bytes before allocation and bounds tiny frame counts',()=>{
  const large=gif(header(65535,65535),rect(0,0,1,1),literals(1));
  assert.throws(()=>decodeHandsetGif(large,1024),RangeError);
  const frame=[...rect(0,0,1,1),...literals(0)];
  const small=gif(header(1,1),frame);
  for(const budget of [-1,0,3,NaN,Infinity])assert.throws(()=>decodeHandsetGif(small,budget),RangeError);
  const many=gif(header(1,1),...Array(4097).fill(frame));
  assert.throws(()=>decodeHandsetGif(many,65536),RangeError);
});
