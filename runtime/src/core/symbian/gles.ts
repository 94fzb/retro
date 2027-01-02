import type {ArmCpu} from '../handset/arm';
import {transferPixels,type Display,type Point} from './display';
import type {Bitmaps} from './bitmaps';
import {GlesContext} from './gles-context';

// libGLES_CM.dll EABI export order, verified against the S60 FP1 N95
// and E90 export lists (emgfc/qembian, models/*/gl/libgles_cm.ordinals).
// EGL 1.0: a single default screen, one RGB565 window config and one
// ES 1.0 context. The native window is a guest RWindow, never a DOM node.
const displayId=1,configId=1,none=0x3038;
const config=new Map<number,number>([
  [0x3020,16],[0x3021,0],[0x3022,5],[0x3023,6],[0x3024,5],
  [0x3025,16],[0x3026,0],[0x3027,none],[0x3028,configId],[0x3029,0],
  [0x302a,0],[0x302b,0],[0x302c,0],[0x302d,1],[0x302e,7],[0x302f,none],
  [0x3031,0],[0x3032,0],[0x3033,4],[0x3034,none],[0x3040,1],
]);
interface NativeWindow {origin:Point;size:Point}
export class SymbianGles {
  private initialized=false;
  private readonly errors=new Map<number,number>();
  private next=2;
  private surface?:{id:number;window:number;width:number;height:number;deleted?:boolean};
  private context?:{id:number;gl:GlesContext;deleted?:boolean};
  private owner=0;

  constructor(private readonly cpu:ArmCpu,private readonly display:Display,
    private readonly window:(ptr:number)=>NativeWindow|undefined,
    private readonly allocate:(n:number)=>number,private readonly free:(p:number)=>void,
    private readonly bitmaps:Bitmaps){}

  private attributes(ptr:number){
    const attrs=new Map<number,number>();
    if(!ptr)return attrs;
    for(let i=0;i<64;i++,ptr+=8){
      const key=this.cpu.u32(ptr);
      if(key===none)return attrs;
      attrs.set(key,this.cpu.u32(ptr+4)|0);
    }
  }

  private unbind(){
    this.owner=0;
    if(this.context?.deleted){
      this.context.gl.dispose();
      this.context=undefined;
    }
    if(this.surface?.deleted){
      this.context?.gl.releaseSurface();
      this.surface=undefined;
    }
  }
  releaseThread(thread:number){
    this.errors.delete(thread);
    if(this.owner===thread)this.unbind();
  }

  call(n:number,thread:number):number|undefined{
    const {cpu}=this;
    if(n>=26)return this.owner===thread?this.context?.gl.call(n):undefined;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    const fail=(error:number)=>{this.errors.set(thread,error);return 0;};
    if(n===15){
      const e=this.errors.get(thread)??0x3000;
      this.errors.delete(thread);return e;
    }
    if(n===14)return a?0:displayId;
    const ctx=this.context,surface=this.surface,current=this.owner===thread;
    if(n===11)return current?ctx!.id:0;
    if(n===12)return current?displayId:0;
    if(n===13)return a===0x3059||a===0x305a?current?surface!.id:0:fail(0x300c);
    if(n===24||n===25)return 1; // Both renderers complete synchronously.
    if(a!==displayId)return fail(0x3008);
    if(n===17){
      if(b)cpu.u32(b,1);
      if(c)cpu.u32(c,0);
      this.initialized=true;return 1;
    }
    if(n===23){
      if(ctx)ctx.deleted=true;
      if(surface)surface.deleted=true;
      if(!this.owner)this.unbind();
      this.initialized=false;return 1;
    }
    if(n===18&&!b&&!c&&!d){
      if(current)this.unbind();
      return 1;
    }
    if(!this.initialized)return fail(0x3001);
    if(n===1||n===10){
      const out=n===1?c:b,capacity=n===1?d:c,count=n===1?cpu.argument(4):d;
      if(!count||(capacity|0)<0)return fail(0x300c);
      const attrs=this.attributes(n===1?b:0);
      if(!attrs)return fail(0x3004);
      let match=true;
      for(const [key,value] of attrs){
        const actual=config.get(key);
        if(actual===undefined)return fail(0x3004);
        if(value===-1)continue;
        const minimum=key<=0x3026||key===0x3031||key===0x3032;
        const mask=key===0x3033||key===0x3040;
        if(minimum?value>actual:mask?(actual&value)!==value:value!==actual)match=false;
      }
      const result=Number(match&&(!out||capacity>0));
      if(out&&result)cpu.u32(out,configId);
      cpu.u32(count,result);return 1;
    }
    if((n===3||n===6||n===9)&&b!==configId)return fail(0x3005);
    if(n===9){
      const value=config.get(c);
      if(value===undefined)return fail(0x3004);
      if(!d)return fail(0x300c);
      cpu.u32(d,value);return 1;
    }
    if(n===3){
      if(c)return fail(0x3006);
      if(ctx)return fail(0x3003);
      if(this.attributes(d)?.size!==0)return fail(0x3004);
      this.context={id:this.next++,gl:new GlesContext(cpu,this.allocate,this.free,area=>this.display.chargeRaster(area))};
      return this.context.id;
    }
    if(n===6){
      const window=this.window(c);
      if(!window)return fail(0x300b);
      if(surface)return fail(0x3003);
      if(this.attributes(d)?.size!==0)return fail(0x3004);
      const {x:width,y:height}=window.size;
      if(width<1||height<1||width*height>240*320)return fail(0x3003);
      this.surface={id:this.next++,window:c,width,height};
      return this.surface.id;
    }
    if(n===7||n===8){
      const obj=n===7?ctx:surface;
      if(!obj||obj.id!==b||obj.deleted)return fail(n===7?0x3006:0x300d);
      obj.deleted=true;
      if(!this.owner)this.unbind();
      return 1;
    }
    if(n===18){
      if(!ctx||ctx.id!==d||ctx.deleted)return fail(0x3006);
      if(!surface||surface.id!==b||surface.id!==c||surface.deleted)return fail(0x300d);
      if(this.owner&&!current)return fail(0x3002);
      if(!ctx.gl.bind(surface.width,surface.height))return fail(0x3003);
      this.owner=thread;return 1;
    }
    if(n===2||n===22){
      if(!surface||surface.id!==b)return fail(0x300d);
      if(!ctx||!current)return fail(0x3007);
      const window=this.window(surface.window);
      if(!window)return fail(0x300b);
      const buffer=ctx.gl.bufferSource();
      if(n===2){
        const dst=this.bitmaps.bitmapSource(c);
        const target=dst&&this.bitmaps.bitmapTarget(c,dst.identity);
        if(!target)return fail(0x300a);
        const {width,height}=surface;
        if(target.width!==width||target.height!==height)return fail(0x3009);
        transferPixels(target,undefined,buffer,{left:0,top:0,right:width,bottom:height},0,0,width,height,false);
      }else this.display.presentBitmap(buffer,window.origin,{left:0,top:0,right:240,bottom:320});
      return 1;
    }
  }
}
