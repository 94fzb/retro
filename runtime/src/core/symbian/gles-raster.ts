import {argbFrom565,rgb565} from '../handset/raster';

export interface Texture {
  ptr:number;width:number;height:number;format:number;type:number;stride:number;length:number;params:Map<number,number>;
}
interface DrawState {
  width:number;height:number;buffer:Uint16Array;viewport:number[];bounds:number[];
  charge:(area:number)=>void;caps:Set<number>;front:number;shade:number;
  alphaFunc:number;alphaRef:number;blendSrc:number;blendDst:number;
  texEnv:number;image?:Texture&{bytes:Uint8Array};
}

// Interleaved homogeneous XYZW, RGBA and ST. Clip before the perspective
// divide, including fragments crossing the eye and either depth plane.
function clip(input:number[][],axis:number,sign:number){
  const out:number[][]=[];
  let last=input.at(-1)!,prev=last[3]+sign*last[axis];
  for(const v of input){
    const d=v[3]+sign*v[axis];
    if((d<0)!==(prev<0)){
      const t=prev/(prev-d);
      out.push(last.map((x,i)=>x+(v[i]-x)*t));
    }
    if(d>=0)out.push(v);
    prev=d;last=v;
  }
  return out;
}

function sample(tex:Texture&{bytes:Uint8Array},x:number,y:number){
  const {width,height,stride,format,type,bytes}=tex;
  const i=tex.params.get(0x2802)===0x812f?Math.max(0,Math.min(width-1,x)):x&(width-1);
  const j=tex.params.get(0x2803)===0x812f?Math.max(0,Math.min(height-1,y)):y&(height-1);
  const row=j*stride;
  if(type!==0x1401){
    const pos=row+2*i,value=bytes[pos]|bytes[pos+1]<<8;
    if(type===0x8363)return argbFrom565(value);
    if(type===0x8033)return ((value&15)<<24|(value>>12)<<16|((value>>8)&15)<<8|((value>>4)&15))*17;
    const r=value>>>11,g=(value>>>6)&31,b=(value>>>1)&31;
    return (value&1?0xff000000:0)|(r<<3|r>>2)<<16|(g<<3|g>>2)<<8|(b<<3|b>>2);
  }
  if(format===0x1906)return bytes[row+i]<<24|0xffffff;
  if(format===0x1909)return 0xff000000|bytes[row+i]*0x10101;
  if(format===0x190a)return bytes[row+2*i+1]<<24|bytes[row+2*i]*0x10101;
  const rgb=format===0x1907,p=row+i*(rgb?3:4);
  return (rgb?255:bytes[p+3])<<24|bytes[p]<<16|bytes[p+1]<<8|bytes[p+2];
}

function mix(a:number,b:number,t:number){
  const r=(a>>>16)&255,g=(a>>>8)&255;
  return Math.round((a>>>24)*(1-t)+(b>>>24)*t)<<24|
    Math.round(r*(1-t)+((b>>>16)&255)*t)<<16|Math.round(g*(1-t)+((b>>>8)&255)*t)<<8|
    Math.round((a&255)*(1-t)+(b&255)*t);
}

function texel(tex:Texture&{bytes:Uint8Array},u:number,v:number){
  const x=u*tex.width,y=v*tex.height;
  if(tex.params.get(0x2800)===0x2600)return sample(tex,Math.floor(x),Math.floor(y));
  const i=Math.floor(x-.5),j=Math.floor(y-.5),s=x-.5-i,t=y-.5-j;
  return mix(mix(sample(tex,i,j),sample(tex,i+1,j),s),mix(sample(tex,i,j+1),sample(tex,i+1,j+1),s),t);
}

function test(func:number,x:number,y:number){
  switch(func){
    case 0x201:return x<y;
    case 0x202:return x===y;
    case 0x203:return x<=y;
    case 0x204:return x>y;
    case 0x205:return x!==y;
    case 0x206:return x>=y;
    case 0x207:return true;
    default:return false;
  }
}
function factor(mode:number,a:number){
  switch(mode){
    case 1:case 0x304:return 1;
    case 0x302:return a;
    case 0x303:return 1-a;
    default:return 0;
  }
}
const byte=(value:number)=>Math.max(0,Math.min(255,Math.round(value)));
const topLeft=(a:number[],b:number[])=>a[1]>b[1]||a[1]===b[1]&&a[0]<b[0];
function raster(state:DrawState,p:number[],q:number[],r:number[],flat:number[]){
  const {buffer,width,height,front,caps,bounds,image}=state;
  const area=(q[0]-p[0])*(r[1]-p[1])-(q[1]-p[1])*(r[0]-p[0]);
  // Window Y is inverted on the handset LCD.
  if(!Number.isFinite(area)||!area||caps.has(0xb44)&&(area<0)!==(front===0x901))return;
  if(area<0)[r,q]=[q,r];
  const left=Math.max(bounds[0],Math.floor(Math.min(p[0],q[0],r[0])));
  const right=Math.min(bounds[2],Math.ceil(Math.max(p[0],q[0],r[0])));
  const top=Math.max(bounds[1],Math.floor(Math.min(p[1],q[1],r[1])));
  const bottom=Math.min(bounds[3],Math.ceil(Math.max(p[1],q[1],r[1])));
  if(left>=right||top>=bottom)return;
  state.charge((right-left)*(bottom-top));
  const edge0=topLeft(q,r),edge1=topLeft(r,p),edge2=topLeft(p,q);
  const blend=caps.has(0xbe2),depth=caps.has(0xb71),alpha=caps.has(0xbc0),smooth=state.shade===0x1d01;
  const size=width*height,invArea=1/Math.abs(area);
  for(let y=top;y<bottom;y++)for(let x=left;x<right;x++){
    const a=(r[0]-q[0])*(y+.5-q[1])-(r[1]-q[1])*(x+.5-q[0]);
    if(a<0||!a&&!edge0)continue;
    const b=(p[0]-r[0])*(y+.5-r[1])-(p[1]-r[1])*(x+.5-r[0]);
    if(b<0||!b&&!edge1)continue;
    const c=(q[0]-p[0])*(y+.5-p[1])-(q[1]-p[1])*(x+.5-p[0]);
    if(c<0||!c&&!edge2)continue;
    const index=y*width+x,z=Math.round((a*p[2]+b*q[2]+c*r[2])*invArea);
    if(depth&&z>=buffer[size+index])continue;
    const u=a*p[3],v=b*q[3],w=c*r[3],inv=1/(u+v+w);
    let red=255*(smooth?(u*p[4]+v*q[4]+w*r[4])*inv:flat[4]);
    let green=255*(smooth?(u*p[5]+v*q[5]+w*r[5])*inv:flat[5]);
    let blue=255*(smooth?(u*p[6]+v*q[6]+w*r[6])*inv:flat[6]);
    let opacity=smooth?(u*p[7]+v*q[7]+w*r[7])*inv:flat[7];
    if(image){
      const t=texel(image,(u*p[8]+v*q[8]+w*r[8])*inv,(u*p[9]+v*q[9]+w*r[9])*inv);
      const tr=(t>>>16)&255,tg=(t>>>8)&255,tb=t&255,ta=(t>>>24)/255;
      if(state.texEnv===0x1e01){ // GL_REPLACE
        if(image.format!==0x1906){red=tr;green=tg;blue=tb;}
        if(image.format!==0x1907&&image.format!==0x1909)opacity=ta;
      }else{
        red*=tr/255;green*=tg/255;blue*=tb/255;opacity*=ta;
      }
    }
    if(alpha&&!test(state.alphaFunc,opacity,state.alphaRef))continue;
    if(depth)buffer[size+index]=z;
    if(blend){
      const dest=argbFrom565(buffer[index]),src=factor(state.blendSrc,opacity),dst=factor(state.blendDst,opacity);
      red=red*src+(dest>>>16&255)*dst;green=green*src+(dest>>>8&255)*dst;blue=blue*src+(dest&255)*dst;
    }
    buffer[index]=rgb565(byte(red),byte(green),byte(blue));
  }
}

export function triangle(state:DrawState,a:number[],b:number[],c:number[]){
  let vertices=[a,b,c];
  for(let i=0;i<6;i++){
    const axis=i>>1,sign=i&1?-1:1;
    if(vertices.some(v=>v[3]+sign*v[axis]<0)){
      vertices=clip(vertices,axis,sign);
      if(vertices.length<3)return;
    }
  }
  const [x,y,w,h]=state.viewport;
  const projected=vertices.map(v=>{
    const inv=1/v[3];
    return [x+(v[0]*inv+1)*w/2,state.height-y-(v[1]*inv+1)*h/2,(v[2]*inv+1)*32767.5,
      inv,v[4],v[5],v[6],v[7],v[8],v[9]];
  });
  for(let i=2;i<projected.length;i++)raster(state,projected[0],projected[i-1],projected[i],c);
}
