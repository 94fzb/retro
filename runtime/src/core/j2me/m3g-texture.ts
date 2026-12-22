import {sha256} from '../sha256.js';

export interface M3gTexture {
  w:number; h:number; pixels:Uint8Array; channels:number; palette:Uint8Array;
}
export type M3gTextures = Map<string,M3gTexture>;

// Immutable Image2D data stays at native resolution for the guest. Hash once per
// source, including the fully expanded palette, with width and height in the lookup key.
const keys=new WeakMap<M3gTexture,string>();
export function displayTexture(image:M3gTexture, replacements?:M3gTextures) {
  if(!replacements?.size || ![3,4].includes(image.channels) || image.w*image.h>1024*1024)return image;
  let key=keys.get(image);
  if(!key) {
    const {w,h,pixels,palette,channels}=image;
    const rgba=new Uint8Array(w*h*4);
    for(let i=0;i<w*h;i++){
      const data=palette.length?palette:pixels, j=channels*(palette.length?pixels[i]:i);
      rgba.set(data.subarray(j,j+3),i*4);
      rgba[i*4+3]=channels===4?data[j+3]:255;
    }
    const hash=Array.from(new Uint8Array(sha256(rgba)),b=>b.toString(16).padStart(2,'0')).join('');
    key=w+'x'+h+':rgba8:'+hash;
    keys.set(image,key);
  }
  return replacements.get(key)??image;
}
