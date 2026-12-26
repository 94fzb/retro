// SPDX-License-Identifier: MIT
// Retain drawing calls and confirmed native glyphs without changing guest RGB565 memory.
import {mrpFont} from '../handset/font.js';
import {argbFrom565} from '../handset/raster.js';
// Build packed values through an RGBA byte view so the host byte order
// never changes the displayed colour. Small patches use the scalar path.
let palette:Uint32Array<ArrayBuffer>|undefined;
export function rgb565Rgba(pixels: Uint8Array<ArrayBuffer>,littleEndian=true){
  const rgba=new Uint8ClampedArray(pixels.length*2);
  if(pixels.length>=2048 && pixels.length%2===0){
    if(!palette){
      palette=new Uint32Array(65536);
      const bytes=new Uint8ClampedArray(palette.buffer);
      for(let i=0;i<65536;i++)writeRgb565(bytes,i*4,i);
    }
    const out=new Uint32Array(rgba.buffer);
    for(let i=0,j=0;i<pixels.length;i+=2,j++){
      out[j]=palette[littleEndian?pixels[i]|pixels[i+1]<<8:pixels[i]<<8|pixels[i+1]];
    }
    return rgba;
  }
  for(let i=0,j=0;i<pixels.length;i+=2,j+=4)
    writeRgb565(rgba,j,littleEndian?pixels[i]|pixels[i+1]<<8:pixels[i]<<8|pixels[i+1]);
  return rgba;
}
export function writeRgb565(rgba: Uint8ClampedArray<ArrayBuffer>,p: number,color: number){
  const pixel=argbFrom565(color);
  rgba[p]=(pixel>>>16)&255;rgba[p+1]=(pixel>>>8)&255;rgba[p+2]=pixel&255;rgba[p+3]=255;
}
export const rgb565Css=(color: number)=>'#'+Array.from(rgb565Rgba(Uint8Array.of(color&255,color>>8)).subarray(0,3),v=>v.toString(16).padStart(2,'0')).join('');
const recordBytes=(r: any)=>r.background.byteLength+r.rect[2]*r.rect[3]+(r.rgba?.byteLength||0)+(r.text?.length||0)*2+(r.advances?.byteLength||0);
const intersects=(a: any,b: number[])=>a[0]<b[0]+b[2]&&b[0]<a[0]+a[2]&&a[1]<b[1]+b[3]&&b[1]<a[1]+a[3];
export class MrpDisplayList {
  declare cpu: any;
  declare address: number;
  declare width: number;
  declare height: number;
  declare glyphBefore: Uint8Array<ArrayBuffer>;
  declare records: any[];
  declare maxBytes: number;
  declare glyph: { text: any; bits: any; width: any; height: any; ascent: any; before: any; } | null;

  constructor(cpu: import('./cpu').ArmCpu,address: number,width: number,height: number){
    Object.assign(this,{cpu,address,width,height});this.records=[];this.maxBytes=8*1024*1024;cpu.watchWrites(address,width*height*2);
  }
  invalidate(record: any,index: number){
    if(!record.mask){record.mask=new Uint8Array(record.rect[2]*record.rect[3]);record.mask.fill(1);}
    if(record.mask[index]){record.mask[index]=0;record.remaining--;}
  }
  trackGlyph(text: string,bits: any,width: number,height: number,ascent: number){
    this.sync();
    // Only follow glyphs we supplied. A request can be measurement-only; no
    // text record is emitted until native writes confirm the complete mask.
    if(!bits.some((v: any)=>v))return;
    this.glyphBefore??=new Uint8Array(this.width*this.height*2);
    this.glyphBefore.set(this.cpu.read(this.address,this.glyphBefore.length));
    this.glyph={text,bits:bits.slice(),width,height,ascent,before:this.glyphBefore};
  }
  finishGlyph(){
    const glyph=this.glyph;this.glyph=null;if(!glyph)return;
    const {text,bits,width,height,ascent,before}=glyph,dirty=this.cpu.dirtyPixels;
    const first=dirty.indexOf(1);
    if(first<0)return;
    const ink=(x: number,y: number)=>!!(bits[(y*width+x)>>3]&(1<<((y*width+x)&7)));
    let lead=0;while(!ink(lead%width,Math.floor(lead/width)))lead++;
    const origin=first-Math.floor(lead/width)*this.width-lead%width,x=origin%this.width,y=Math.floor(origin/this.width);
    if(x<0||y<0||x+width>this.width||y+height>this.height)return;
    const color=this.cpu.u16(this.address+first*2);
    for(let yy=0;yy<height;yy++)for(let xx=0;xx<width;xx++){
      const p=(y+yy)*this.width+x+xx,on=ink(xx,yy);
      if(!!dirty[p]!==on||on&&this.cpu.u16(this.address+p*2)!==color)return;
    }
    // Preserve unrelated writes and their invalidation, including identical
    // stores. Only this proven glyph is treated as a known transparent draw.
    for(let yy=0;yy<height;yy++)dirty.fill(0,(y+yy)*this.width+x,(y+yy)*this.width+x+width);
    const record=this.prepare({kind:'text',source:'glyph',text,x,y,color:rgb565Css(color),font:mrpFont(),ascent},x,y,width,height,before);
    this.commit(record);
  }
  sync(){
    this.finishGlyph();
    const dirty=this.cpu.dirtyPixels;
    const first=dirty.indexOf(1);
    if(first<0)return;
    const last=dirty.lastIndexOf(1);
    for(const record of this.records){
      const [x,y,w,h]=record.rect;
      const top=Math.max(0,Math.floor(first/this.width)-y);
      const bottom=Math.min(h,Math.floor(last/this.width)-y+1);
      for(let row=top;row<bottom;row++){
        const start=(y+row)*this.width+x;
        for(let col=0;col<w;col++)if(dirty[start+col])this.invalidate(record,row*w+col);
      }
    }
    this.records=this.records.filter((r)=>r.remaining>0);dirty.fill(0,first,last+1);
  }
  snapshot(){return this.records.map(({remaining,...record})=>({...record,mask:record.mask?.slice()}));}
  prepare(command: any,x: number,y: number,w: number,h: number,before?: any){
    this.sync();
    const left=Math.max(0,Math.floor(x)),top=Math.max(0,Math.floor(y)),right=Math.min(this.width,Math.ceil(x+w)),bottom=Math.min(this.height,Math.ceil(y+h));
    if(right<=left||bottom<=top)return null;
    const width=right-left,height=bottom-top,rect=[left,top,width,height],bytes=new Uint8Array(width*height*2);
    for(let row=0;row<height;row++){
      const offset=((top+row)*this.width+left)*2;
      bytes.set(before?before.subarray(offset,offset+width*2):this.cpu.read(this.address+offset,width*2),row*width*2);
    }
    const background=rgb565Rgba(bytes,this.cpu.littleEndian);
    // Coalesce repeated labels only if no intervening overlapping command exists.
    // Otherwise their relative order (e.g. text, transparent sprite, text) matters.
    if(command.kind==='text')for(let i=this.records.length-1;i>=0;i--){
      const previous=this.records[i];if(!intersects(previous.rect,rect))continue;
      if(previous.kind==='text'&&previous.text===command.text&&previous.x===command.x&&previous.y===command.y&&previous.color===command.color&&
          !!previous.advances===!!command.advances&&previous.rect.every((v: number,j: number)=>v===rect[j])){
        if(!previous.mask)background.set(previous.background);
        else for(let p=0;p<width*height;p++)if(previous.mask[p])background.set(previous.background.subarray(p*4,p*4+4),p*4);
        this.records.splice(i,1);
      }
      break;
    }
    return {...command,remaining:width*height,rect,background};
  }
  commit(record: any,opaque=false,partialAlpha=false){
    if(!record){this.sync();return;}
    // Drawing the same colour-keyed sprite twice is idempotent. Partial
    // alpha instead accumulates on each draw, so keep every such layer.
    if(record.kind==='bitmap'&&!opaque&&!partialAlpha)for(let i=this.records.length-1;i>=0;i--){
      const old=this.records[i];if(!intersects(old.rect,record.rect))continue;
      if(old.kind==='bitmap'&&old.x===record.x&&old.y===record.y&&old.width===record.width&&old.height===record.height&&old.rect.every((v: any,j: number)=>v===record.rect[j])&&String(old.transform)===String(record.transform)&&old.rgba.every((v: any,j: number)=>v===record.rgba[j])){
        if(!old.mask)record.background.set(old.background);
        else for(let p=0;p<old.rect[2]*old.rect[3];p++)if(old.mask[p])record.background.set(old.background.subarray(p*4,p*4+4),p*4);
        this.records.splice(i,1);
      }
      break;
    }
    // Known draws are replayed in order; only opaque draws can discard earlier
    // commands. Native/unrecognized writes use sync() to invalidate every layer.
    if(opaque)for(const old of this.records){
      if(!intersects(old.rect,record.rect))continue;
      const [x,y,w,h]=old.rect,[l,t,rw,rh]=record.rect;
      if(l<=x&&t<=y&&l+rw>=x+w&&t+rh>=y+h){old.remaining=0;continue;}
      for(let yy=Math.max(y,t);yy<Math.min(y+h,t+rh);yy++)for(let xx=Math.max(x,l);xx<Math.min(x+w,l+rw);xx++)this.invalidate(old,(yy-y)*w+xx-x);
    }
    this.cpu.dirtyPixels.fill(0);this.records=this.records.filter((r)=>r.remaining>0);this.records.push(record);
    // Removing the oldest record leaves its canonical pixels in newer backgrounds.
    // The remaining list therefore still reconstructs correctly, with a raw fallback.
    let bytes=this.records.reduce((n,r)=>n+recordBytes(r),0);
    while(this.records.length>512||bytes>this.maxBytes){const first=this.records.shift();bytes-=recordBytes(first);}
  }
}
