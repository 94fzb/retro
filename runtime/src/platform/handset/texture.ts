// SPDX-License-Identifier: MIT
import type {HdTexturePack} from '../hd-image-pack.js';
import type {ImageEnhancer} from '../image-enhancer.js';

type Texture = {source:CanvasImageSource; factor:number; atlas?:boolean};
type VisibleCrop = {region:number[]; command:unknown};
type Request = {
  source:CanvasImageSource;
  id:number;
  region:number[];
  mode:string;
  scale:number;
  protectSmall:boolean;
  pack?:HdTexturePack|null;
  key?:string|null;
  enhancer:ImageEnhancer;
  // An atlas draw may expose just one character through a smaller clip.
  visible?:()=>VisibleCrop|null;
  // Framebuffer replay can have hundreds of independent transient sources.
  allowFilter?:(id:number,bytes:number)=>boolean;
};

/** Reuse the same region/atlas lookup in renderers without an xBR pass. */
export function hdTexture(pack:HdTexturePack|null|undefined,key:string|null|undefined,region:number[]):Texture|null{
  return key&&pack?pack.get(key,region):null;
}

// Each VM owns its native pixels. The display sees an immutable snapshot or
// encoded asset. Look up the reviewed region before applying size heuristics.
export function displayTexture(request:Request):{texture:Texture;crop?:VisibleCrop}|null {
  const {mode,scale,pack,key,protectSmall,source,id,enhancer}=request;
  if(scale<=1)return null;
  let region=request.region;
  if(mode==='hd'){
    const texture=hdTexture(pack,key,region);
    return texture?{texture}:null;
  }
  // Only an explicit xBR selection may schedule filtering.
  if(mode!=='xbr')return null;
  let crop:VisibleCrop|undefined;
  if(protectSmall){
    const visible=request.visible?.();
    if(visible===null)return null;
    const [, ,w,h]=visible?.region??region;
    if(w<=24&&h<=24){
      // Java may bake this crop into a second buffer. MRP can retain its
      // exact unfiltered pixels and clip the draw on each display replay.
      if(!visible)return null;
      crop=visible;region=visible.region;
    }
  }
  const factor=Math.min(4,scale);
  if(request.allowFilter&&!request.allowFilter(id,region[2]*region[3]*factor*factor*4))return null;
  const texture=enhancer.get(source,id,region,factor,crop?'pixel':'xbr');
  return texture?{texture,crop}:null;
}
