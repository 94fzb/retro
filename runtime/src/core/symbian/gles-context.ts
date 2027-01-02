import type {ArmCpu} from '../handset/arm';
import {argbFrom565,rgb565} from '../handset/raster';
import type {PixelSource} from './display';
import {MatrixStacks,transform} from './gles-matrix';
import {triangle,type Texture} from './gles-raster';

const floatBits=new DataView(new ArrayBuffer(4));
const asFloat=(value:number)=>{floatBits.setUint32(0,value);return floatBits.getFloat32(0);};
const unit=(v:number)=>Math.max(0,Math.min(1,v));
const channel=(v:number)=>Math.round(unit(v)*255);
const fixed=(v:number)=>(v|0)/65536;
const caps=new Set([0xb44,0xb50,0xb57,0xb71,0xbc0,0xbd0,0xbe2,0xc11,0xde1,0x4000]);
const arrays=new Set([0x8074,0x8075,0x8076,0x8078]);
const sizes=new Map([[0x1400,1],[0x1401,1],[0x1402,2],[0x1406,4],[0x140c,4]]);
interface Pointer {address:number;type:number;count:number;stride:number}
const texture=():Texture=>({ptr:0,width:0,height:0,format:0,type:0,stride:0,length:0,params:new Map()});

export class GlesContext {
  constructor(private readonly cpu:ArmCpu,private readonly allocate:(n:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly charge:(area:number)=>void){}
  private width=0;
  private height=0;
  private pixels=0;
  private viewport=[0,0,0,0];
  private scissor=[0,0,0,0];
  private clearColor=0;
  private clearDepth=65535;
  private color=[1,1,1,1];
  private alphaFunc=0x207;
  private alphaRef=0;
  private blendSrc=1;
  private blendDst=0;
  private front=0x901;
  private shade=0x1d01;
  private texEnv=0x2100;
  private light=[0,0,1,0];
  private diffuse=[1,1,1,1];
  private ambient=[0,0,0,1];
  private specular=[1,1,1,1];
  private material=[0,0,0,1];
  private shininess=0;
  private readonly caps=new Set([0xbd0]);
  private readonly enabled=new Set<number>();
  private readonly pointers=new Map<number,Pointer>();
  private readonly matrices=new MatrixStacks();
  private readonly textures=new Map([[0,texture()]]);
  private next=1;
  private bound=0;
  private readonly strings=new Map<number,number>();
  private error=0;
  bind(width:number,height:number){
    if(this.width===width&&this.height===height)return true;
    const next=this.allocate(width*height*4);
    if(!next)return false;
    if(this.pixels)this.free(this.pixels);
    else this.viewport=this.scissor=[0,0,width,height];
    this.width=width;this.height=height;this.pixels=next;return true;
  }
  releaseSurface(){
    if(this.pixels)this.free(this.pixels);
    this.pixels=this.width=this.height=0;
  }
  dispose(){
    this.releaseSurface();
    for(const tex of this.textures.values())if(tex.ptr)this.free(tex.ptr);
    for(const ptr of this.strings.values())this.free(ptr);
    this.strings.clear();this.textures.clear();
  }
  bufferSource():PixelSource{
    const {width,height,cpu,pixels}=this;
    const bytes=cpu.read(pixels,width*height*2);
    return {width,height,identity:this,rgb565:{bytes,stride:width*2},
      read:(x,y)=>argbFrom565(cpu.u16(pixels+2*(y*width+x)))};
  }
  private fail(error:number){this.error||=error;return 0;}
  private bounds(){
    const {width,height}=this;
    if(!this.caps.has(0xc11))return [0,0,width,height];
    const [x,y,w,h]=this.scissor;
    return [Math.max(0,x),Math.max(0,height-y-h),Math.min(width,x+w),Math.min(height,height-y)];
  }
  private buffer(){
    const bytes=this.cpu.read(this.pixels,this.width*this.height*4);
    return new Uint16Array(bytes.buffer,bytes.byteOffset,bytes.length/2);
  }
  private clear(mask:number){
    if(mask&~0x4500)return this.fail(0x501);
    const [left,top,right,bottom]=this.bounds();
    if(right<=left||bottom<=top)return 0;
    this.charge((right-left)*(bottom-top));
    const buffer=this.buffer(),size=this.width*this.height;
    for(let y=top;y<bottom;y++){
      const from=y*this.width+left,to=y*this.width+right;
      if(mask&0x4000)buffer.fill(this.clearColor,from,to);
      if(mask&0x100)buffer.fill(this.clearDepth,size+from,size+to);
    }
    return 0;
  }
  private string(key:number){
    const s=new Map([[0x1f00,'Retro Runtime'],[0x1f01,'Software RGB565'],[0x1f02,'OpenGL ES-CM 1.0'],[0x1f03,'']]).get(key);
    if(s===undefined)return this.fail(0x500);
    if(!this.strings.has(key)){
      const ptr=this.allocate(s.length+1);
      if(!ptr)return this.fail(0x505);
      this.cpu.write(ptr,new TextEncoder().encode(s+'\0'));
      this.strings.set(key,ptr);
    }
    return this.strings.get(key);
  }
  private texImage(){
    const arg=(i:number)=>this.cpu.argument(i);
    const [target,level,internal,w,h,border,format,type,src]=Array.from({length:9},(_,i)=>arg(i));
    if(target!==0xde1)return this.fail(0x500);
    if(border||internal!==format||w>1024||h>1024||(w&(w-1))||(h&(h-1)))return this.fail(0x501);
    if(level)return;
    const channels=new Map([[0x1906,1],[0x1907,3],[0x1908,4],[0x1909,1],[0x190a,2]]).get(format);
    if(!channels)return this.fail(0x500);
    if(type!==0x1401&&!(type===0x8363&&channels===3)&&!((type===0x8033||type===0x8034)&&channels===4))return this.fail(0x502);
    const row=w*(type===0x1401?channels:2),stride=Math.ceil(row/4)*4,bytes=h?(h-1)*stride+row:0;
    if(src)this.cpu.range(src,bytes);
    const tex=this.textures.get(this.bound)!;
    const ptr=bytes?this.allocate(bytes):0;
    if(bytes&&!ptr)return this.fail(0x505);
    if(src&&ptr)this.cpu.write(ptr,this.cpu.read(src,bytes));
    if(tex.ptr)this.free(tex.ptr);
    Object.assign(tex,{ptr,width:w,height:h,format,type,stride,length:bytes});
    return 0;
  }

  private vector(kind:number,index:number,fallback:number[]){
    if(!this.enabled.has(kind))return fallback;
    const {address,type,count,stride}=this.pointers.get(kind)!;
    const ptr=address+stride*index,{cpu}=this,out=fallback.slice();
    for(let i=0;i<count;i++){
      if(type===0x140c)out[i]=fixed(cpu.u32(ptr+4*i));
      else if(type===0x1406)out[i]=asFloat(cpu.u32(ptr+4*i));
      else if(type===0x1401)out[i]=cpu.read(ptr+i,1)[0]/255;
      else{
        const value=type===0x1400?cpu.read(ptr+i,1)[0]<<24>>24:cpu.u16(ptr+2*i)<<16>>16;
        out[i]=kind===0x8075?Math.max(-1,value/(type===0x1400?127:32767)):value;
      }
    }
    return out;
  }

  private lighting(index:number,eye:number[],color:number[]){
    const [nx,ny,nz]=this.vector(0x8075,index,[0,0,1]);
    const m=this.matrices.model;
    // Inverse transpose of the linear part of the model-view matrix.
    const u=m[5]*m[10]-m[6]*m[9],v=m[6]*m[8]-m[4]*m[10],w=m[4]*m[9]-m[5]*m[8];
    const det=m[0]*u+m[1]*v+m[2]*w;
    const x=(nx*u+ny*(m[9]*m[2]-m[10]*m[1])+nz*(m[1]*m[6]-m[2]*m[5]))/det;
    const y=(nx*v+ny*(m[10]*m[0]-m[8]*m[2])+nz*(m[2]*m[4]-m[0]*m[6]))/det;
    const z=(nx*w+ny*(m[8]*m[1]-m[9]*m[0])+nz*(m[0]*m[5]-m[1]*m[4]))/det;
    const [a,b,c,h]=this.light;
    const lx=a-eye[0]*h,ly=b-eye[1]*h,lz=c-eye[2]*h;
    const len=Math.hypot(lx,ly,lz)||1;
    const diffuse=det?Math.max(0,(lx*x+ly*y+lz*z)/len):0;
    const half=Math.hypot(lx,ly,lz+len)||1;
    const spec=diffuse?Math.pow(unit((lx*x+ly*y+(lz+len)*z)/half),this.shininess):0;
    const track=this.caps.has(0xb57),active=this.caps.has(0x4000);
    return [0,1,2,3].map(i=>{
      if(i===3)return track?color[3]:1;
      return unit((track?color[i]:.2)*(.2+(active?this.ambient[i]:0))+
        (active?(track?color[i]:.8)*diffuse*this.diffuse[i]+spec*this.material[i]*this.specular[i]:0));
    });
  }

  private vertex(index:number){
    const [x,y,z,w]=this.vector(0x8074,index,[0,0,0,1]);
    const eye=transform(this.matrices.model,x,y,z,w);
    const point=transform(this.matrices.projection,eye[0],eye[1],eye[2],eye[3]);
    const color=this.vector(0x8076,index,this.color);
    const [s,t,r,q]=this.vector(0x8078,index,[0,0,0,1]);
    const uv=transform(this.matrices.texture,s,t,r,q);
    return point.concat(this.caps.has(0xb50)?this.lighting(index,eye,color):color,[uv[0]/uv[3],uv[1]/uv[3]]);
  }

  private draw(mode:number,count:number,type:number,address:number){
    if(mode!==4&&mode!==5&&mode!==6)return;
    if(count>65536)return this.fail(0x501);
    if(type!==0x1401&&type!==0x1403)return this.fail(0x500);
    if(!count||!this.enabled.has(0x8074))return 0;
    for(const kind of this.enabled)if(!this.pointers.has(kind))return this.fail(0x502);
    this.cpu.range(address,count*(type===0x1401?1:2));
    this.charge(count*32);
    const cache=new Map<number,number[]>();
    const vertex=(i:number)=>{
      const index=type===0x1401?this.cpu.read(address+i,1)[0]:this.cpu.u16(address+2*i);
      let v=cache.get(index);
      if(!v)cache.set(index,v=this.vertex(index));
      return v;
    };
    const {width,height,viewport,caps,front,shade,alphaFunc,alphaRef,blendSrc,blendDst,texEnv,charge}=this;
    const tex=this.textures.get(this.bound)!;
    const image=caps.has(0xde1)&&tex.ptr?{...tex,bytes:this.cpu.read(tex.ptr,tex.length)}:undefined;
    const state={width,height,viewport,caps,front,shade,alphaFunc,alphaRef,blendSrc,blendDst,texEnv,charge,
      bounds:this.bounds(),buffer:this.buffer(),image};
    for(let i=2;i<count;i+=mode===4?3:1){
      const a=vertex(mode===6?0:i-2),b=vertex(i-1),c=vertex(i);
      if(mode===5&&i%2)triangle(state,b,a,c);
      else triangle(state,a,b,c);
    }
    return 0;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    switch(n){
      case 68:{const error=this.error;this.error=0;return error;}
      case 70:return this.string(a);
      case 132:case 115:{
        if((c|0)<0||(d|0)<0)return this.fail(0x501);
        const rect=[a|0,b|0,c,d];
        if(n===132)this.viewport=rect;
        else this.scissor=rect;
        return 0;
      }
      case 33:this.clearColor=rgb565(channel(fixed(a)),channel(fixed(b)),channel(fixed(c)));return 0;
      case 34:this.clearDepth=Math.round(unit(asFloat(a))*65535);return 0;
      case 31:return this.clear(a);
      case 39:this.color=[a,b,c,d].map(v=>unit(fixed(v)));return 0;
      case 27:if(a<0x200||a>0x207)return this.fail(0x500);this.alphaFunc=a;this.alphaRef=unit(asFloat(b));return 0;
      case 30:
        if(![0,1,0x302,0x303,0x304,0x305].includes(a)||![0,1,0x302,0x303,0x304,0x305].includes(b))return;
        this.blendSrc=a;this.blendDst=b;return 0;
      case 55:return this.draw(a,b,c,d);
      case 64:if(a!==0x900&&a!==0x901)return this.fail(0x500);this.front=a;return 0;
      case 116:if(a!==0x1d00&&a!==0x1d01)return this.fail(0x500);this.shade=a;return 0;
      case 52:case 56:
        if(!caps.has(a)&&!(n===52&&[0xb60,0xb90,0x8037,0xba1,0x809d,0x809e,0x809f,0x80a0].includes(a)))return;
        if(n===56)this.caps.add(a);else this.caps.delete(a);
        return 0;
      case 53:case 57:
        if(!arrays.has(a))return this.fail(0x500);
        if(n===57)this.enabled.add(a);else this.enabled.delete(a);
        return 0;
      case 41:case 97:case 120:case 131:{
        const kind=n===131?0x8074:n===97?0x8075:n===41?0x8076:0x8078;
        const count=n===97?3:a,type=n===97?a:b,stride=n===97?b:c,address=n===97?c:d;
        const size=sizes.get(type);
        if(!size)return this.fail(0x500);
        if(count<2||count>4||n===41&&count!==4||(stride|0)<0)return this.fail(0x501);
        this.pointers.set(kind,{address,type,count,stride:stride||size*count});return 0;
      }
      case 65:case 82:case 90:case 92:case 99:case 105:case 106:case 114:case 130:{
        const result=this.matrices.update(n,a,i=>fixed(n===92?cpu.u32(a+i*4):cpu.argument(i)),i=>asFloat(cpu.argument(i)));
        if(result!==undefined)return this.fail(result);
        return;
      }
      case 71:
        if(a!==0xc50||b<0x1100||b>0x1102)return this.fail(0x500);
        return 0; // All texture coordinates are perspective-correct.
      case 79:{
        if(a!==0x4000)return;
        const v=[0,4,8,12].map(i=>fixed(cpu.u32(c+i)));
        if(b===0x1203)this.light=transform(this.matrices.model,v[0],v[1],v[2],v[3]);
        else if(b===0x1200)this.ambient=v;
        else if(b===0x1201)this.diffuse=v;
        else if(b===0x1202)this.specular=v;
        else return;
        return 0;
      }
      case 88:case 89:
        if(a!==0x408)return this.fail(0x500);
        if(b===0x1601){
          const value=fixed(n===88?c:cpu.u32(c));
          if(value<0||value>128)return this.fail(0x501);
          this.shininess=value;
        }else if(n===89&&b===0x1202)this.material=[0,4,8,12].map(i=>fixed(cpu.u32(c+i)));
        else return;
        return 0;
      case 29:
        if(a!==0xde1)return this.fail(0x500);
        if(!this.textures.has(b)){
          if(this.textures.size>=1024)return this.fail(0x505);
          this.textures.set(b,texture());
        }
        this.bound=b;return 0;
      case 47:case 67:
        if(a>1024)return this.fail(0x501);
        if(a)cpu.range(b,4*a);
        if(n===67&&a+this.textures.size>1024)return this.fail(0x505);
        for(let i=0;i<a;i++){
          if(n===67){
            while(this.textures.has(this.next))this.next++;
            cpu.u32(b+4*i,this.next);
            this.textures.set(this.next++,texture());
          }else{
            const name=cpu.u32(b+4*i),tex=this.textures.get(name);
            if(!name||!tex)continue;
            if(tex.ptr)this.free(tex.ptr);
            this.textures.delete(name);
            if(this.bound===name)this.bound=0;
          }
        }
        return 0;
      case 125:return this.texImage();
      case 127:
        if(a!==0xde1||b<0x2800||b>0x2803)return this.fail(0x500);
        if(b<=0x2801?c!==0x2600&&c!==0x2601:c!==0x2901&&c!==0x812f)return this.fail(0x500);
        this.textures.get(this.bound)!.params.set(b,c);return 0;
      case 123:
        if(a!==0x2300||b!==0x2200)return this.fail(0x500);
        if(c!==0x2100&&c!==0x1e01)return;
        this.texEnv=c;return 0;
    }
  }
}
