import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import {transforms} from '../../platform/drawing.js';
import {rgb565} from '../handset/raster.js';

/** Nokia UI rotates counter-clockwise, then flips in destination coordinates. */
export function installNokiaGraphics(vm: VM,{draw,arrayRegion,anchor}: {draw: any; arrayRegion: any; anchor: any}){
  const D='com/nokia/mid/ui/DirectGraphics',I='javax/microedition/lcdui/Image';
  const N=(name: string, desc: string, fn: NativeMethod)=>vm.native(D,name,desc,fn);
  const transform=(manipulation: number)=>{
    const rotation=manipulation&~0x6000;
    if(![0,90,180,270].includes(rotation))vm.raise('java/lang/IllegalArgumentException','Unsupported Nokia image manipulation');
    let t=[0,6,3,5][rotation/90];
    if(manipulation&0x4000)t=[1,0,3,2,6,7,4,5][t];
    if(manipulation&0x2000)t=[2,3,0,1,5,4,7,6][t];
    return t;
  };
  N('drawImage',`(L${I};IIII)V`,(s,[im,x,y,a,m])=>{
    vm.nonnull(im);anchor(a);const t=transform(m);
    if(s.graphics.target===im.id)vm.raise('java/lang/IllegalArgumentException');
    draw(s.graphics,'drawRegion',[im.id,0,0,im.width,im.height,t,x,y,a]);
  });
  const expand5=(n: number)=>(n<<3)|(n>>2),expand6=(n: number)=>(n<<2)|(n>>4);
  const formats: Record<number,(pixel:number)=>number>={
    444:(v: number)=>0xff000000|((v>>8&15)*17<<16)|((v>>4&15)*17<<8)|(v&15)*17,
    4444:(v: number)=>((v>>12&15)*17<<24)|((v>>8&15)*17<<16)|((v>>4&15)*17<<8)|(v&15)*17,
    555:(v: number)=>0xff000000|(expand5(v>>10&31)<<16)|(expand5(v>>5&31)<<8)|expand5(v&31),
    1555:(v: number)=>(v&0x8000?0xff000000:0)|(expand5(v>>10&31)<<16)|(expand5(v>>5&31)<<8)|expand5(v&31),
    565:(v: number)=>0xff000000|(expand5(v>>11&31)<<16)|(expand6(v>>5&63)<<8)|expand5(v&31),
    888:(v: number)=>0xff000000|v&0xffffff,
    8888:(v: any)=>v,
  };
  N('getNativePixelFormat','()I',()=>4444);
  for(const [type,supported]of [['S',[444,4444,555,1555,565]],['I',[888,8888]]] as const){
    N('getPixels',`([${type}IIIIIII)V`,(s,[a,offset,stride,x,y,w,h,format])=>{
      arrayRegion(a,offset,stride,w,h);
      if(!supported.some(value=>value===format))vm.raise('java/lang/IllegalArgumentException','Unsupported Nokia pixel format');
      if(!w||!h)return;
      const g=s.graphics,source=vm.images.get(g.target);
      if(!source)vm.raise('java/lang/IllegalStateException','Pixel read requires an image graphics context');
      x+=g.tx;y+=g.ty;
      if(x<0||y<0||x+w>source.width||y+h>source.height)vm.raise('java/lang/IllegalArgumentException','Pixel region outside image');
      const bytes=source.surface.getContext('2d').getImageData(x,y,w,h).data;
      for(let j=0;j<h;j++)for(let i=0;i<w;i++){
        const pos=(j*w+i)*4;
        a.data[offset+j*stride+i]=packNokiaPixel(format,bytes[pos],bytes[pos+1],bytes[pos+2],bytes[pos+3]);
      }
    });
    N('drawPixels',`([${type}ZIIIIIIII)V`,(s,[a,alpha,offset,stride,x,y,w,h,m,format])=>{
      arrayRegion(a,offset,stride,w,h);const t=transform(m);
      if(!supported.some(value=>value===format))vm.raise('java/lang/IllegalArgumentException','Unsupported Nokia pixel format');
      if(!w||!h)return;
      if(w*h>4*1024*1024)vm.raise('java/lang/IllegalArgumentException','Pixel region exceeds limit');
      const pixels=new Int32Array(w*h),dw=t>=4?h:w,dh=t>=4?w:h,[ax,ay,bx,by,tx,ty]=transforms[t](w,h),decode=formats[format];
      for(let row=0;row<h;row++)for(let col=0;col<w;col++){
        // Transform pixel centers so reflected edges stay inside the rectangle.
        const dx=Math.floor(ax*(col+.5)+bx*(row+.5)+tx),dy=Math.floor(ay*(col+.5)+by*(row+.5)+ty);
        pixels[dy*dw+dx]=decode(a.data[offset+row*stride+col]);
      }
      draw(s.graphics,'drawRGB',[pixels,x,y,dw,dh,alpha]);
    });
  }
  N('setARGBColor','(I)V',(s,[argb])=>{s.graphics.color=argb&0xffffff;s.graphics.alpha=argb>>>24;});
  N('getAlphaComponent','()I',s=>s.graphics.alpha??255);
  for(const op of ['drawPolygon','fillPolygon'])N(op,'([II[IIII)V',(s,[xs,xoff,ys,yoff,count,argb])=>{
    vm.nonnull(xs);vm.nonnull(ys);if(count<0)vm.raise('java/lang/IllegalArgumentException');
    if(xoff<0||yoff<0||xoff+count>xs.data.length||yoff+count>ys.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');
    if(count>=(op==='fillPolygon'?3:1))draw(s.graphics,op,[xs.data.slice(xoff,xoff+count),ys.data.slice(yoff,yoff+count),argb]);
  });
  for(const op of ['drawTriangle','fillTriangle'])N(op,'(IIIIIII)V',(s,[x1,y1,x2,y2,x3,y3,argb])=>draw(s.graphics,op==='fillTriangle'?'fillPolygon':'drawPolygon',[[x1,x2,x3],[y1,y2,y3],argb]));
}

export function packNokiaPixel(format:number,r:number,g:number,b:number,a:number){
  if(format===8888)return a<<24|r<<16|g<<8|b;
  if(format===888)return r<<16|g<<8|b;
  let value:number;
  if(format===565)value=rgb565(r,g,b);
  else if(format===444||format===4444)value=(format===4444?(a>>4)<<12:0)|(r>>4)<<8|(g>>4)<<4|b>>4;
  else value=(format===1555?(a>>7)<<15:0)|(r>>3)<<10|(g>>3)<<5|b>>3;
  return value<<16>>16;
}
