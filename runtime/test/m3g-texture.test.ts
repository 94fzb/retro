import {displayTexture} from '../src/core/j2me/m3g-texture.js';
import {strict as assert} from 'node:assert';
import {createHash} from 'node:crypto';
import {test} from 'node:test';

test('M3G HD matches indexed RGBA cutouts without touching original pixels',()=>{
 const rgba=new Uint8Array([23,14,51,0,237,194,30,255]);
 const image={w:2,h:1,channels:4,palette:rgba,pixels:new Uint8Array([0,1])};
 const hd={...image,w:6,h:3,pixels:new Uint8Array(18)};
 const key='2x1:rgba8:'+createHash('sha256').update(rgba).digest('hex');
 const maps=new Map([[key,hd]]);
 assert.equal(displayTexture(image,maps),hd);
 assert.equal(displayTexture({...image,pixels:rgba,palette:new Uint8Array()},maps),hd);
 assert.equal(displayTexture(image),image);
 assert.notEqual(displayTexture({...image,w:1,h:2},maps),hd);
 assert.notEqual(displayTexture({...image,pixels:new Uint8Array([1,1])},maps),hd);
 assert.deepEqual([...image.pixels],[0,1]);
});
