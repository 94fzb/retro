import {setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import {readRect,type Display,type Rect} from './display';
import {argbFrom565} from '../handset/raster';
import {readColor} from './mbm';
import type {S60Link} from './linker';
import {gcSlots} from './bitmaps';
import {ScreenFontFiles} from './screen-font-files';
import type {ScreenFonts} from './fonts';
import type {FileServer} from './file-server';

// BITGDI2U.DEF CFbsScreenDevice. Unlike CDirectScreenAccess these control
// blocks belong to the application. They draw on the same virtual LCD.
export class ScreenDevices {
  private fontFiles?:ScreenFontFiles;
  private readonly devices=new Set<number>();
  private readonly contexts=new Map<number,{device:number;draw:(slot:number,fromContext?:boolean)=>number|undefined}>();
  private deviceTable=0;
  private mapTable=0;
  private contextTable=0;
  private bitmapTable=0;
  private readonly screens=new Map<number,{region?:Rect;buffer:number;incremental:boolean;wide:boolean}>();

  constructor(private readonly cpu:ArmCpu,private readonly display:Display,
              private readonly allocate:(n:number)=>number,private readonly free:(p:number)=>void,
              private readonly virtual:S60Link['virtual'],private readonly tryAllocate=allocate){}

  private table(name:string,size:number){
    const ptr=this.allocate(size*4);
    for(let i=0;i<size;i++)this.cpu.u32(ptr+4*i,this.virtual(name,i));
    return ptr;
  }

  // SCDVU.DEF, cdsb.h, Cdsb.cpp (non-GCE). The generic driver owns a
  // single guest RAM back buffer, even in double-buffered mode, and
  // completes the request immediately after copying into the virtual LCD.
  private bitmap(slot:number,a:number,b:number,c:number){
    const {cpu}=this,screen=this.screens.get(a);
    if(!screen)return;
    const {region,buffer}=screen;
    switch(slot){
      case 0:case 1:case 7: // Destructors and Close
        if(buffer)this.free(buffer);
        screen.buffer=0;screen.region=undefined;
        if(slot!==7)this.screens.delete(a);
        if(slot===1)this.free(a);
        return 0;
      case 3:{ // Create
        if(buffer)return -11;
        const rect=readRect(cpu,b),{left,top,right,bottom}=rect;
        if(c>2)return -5;
        if(left<0||top<0||right>240||bottom>320||right<=left||bottom<=top||(left|right)&1)return -6;
        // Some direct renderers write one 32-bit word per pixel even when
        // the driver offers RGB565. Keep that whole surface in guest RAM
        // so those writes cannot clobber the next allocation (e.g. CIdle).
        const capacity=(right-left)*(bottom-top)*4;
        screen.buffer=this.tryAllocate(capacity);
        if(!screen.buffer)return -4;
        screen.wide=false;
        cpu.fill(screen.buffer,0,capacity);
        screen.region=rect;
        screen.incremental=c===2;
        return 0;
      }
    }
    if(!region||!buffer)return;
    const {left,top,right,bottom}=region,width=right-left,height=bottom-top;
    if(slot===4){ // TAcceleratedBitmapInfo: EColor64K or EColor16MA, no physical address
      cpu.range(b,28);
      const {wide}=screen;
      [wide?12:7,buffer,width,height,(wide?4:2)*width,wide?5:4,0].forEach((value,i)=>cpu.u32(b+4*i,value));
      return 0;
    }
    if(slot!==5&&slot!==6)return;
    const clip=slot===5?region:readRect(cpu,b),status=slot===5?b:c;
    cpu.range(status,8);
    if(slot===6&&(!screen.incremental||clip.left<left||clip.top<top||clip.right>right||
      clip.bottom>bottom||clip.left>=clip.right||clip.top>=clip.bottom))throw Error('S60 屏幕局部更新范围无效');
    const bytes=cpu.read(buffer,width*height*4);
    // Only a 32-bit client writes into the extra half. Detect it on the
    // submitted rows and keep that format for the lifetime of the surface.
    if(!screen.wide){
      const from=Math.max(width*height*2,(clip.top-top)*width*4);
      const to=(clip.bottom-top)*width*4;
      for(let i=from;i<to;i+=4){
        if(bytes[i]|bytes[i+1]|bytes[i+2]|bytes[i+3]){screen.wide=true;break;}
      }
    }
    const {wide}=screen,stride=width*(wide?4:2);
    this.display.presentBitmap({width,height,identity:bytes,rgb565:wide?undefined:{bytes,stride},read(x,y){
      // A direct scanout is the final LCD surface. The high byte is unused.
      if(wide)return readColor(bytes,11,x,y*stride);
      const i=y*stride+2*x;
      return argbFrom565(bytes[i]|bytes[i+1]<<8);
    }},{x:left,y:top},clip);
    setRequestStatus(cpu,status,0);
    return 0;
  }

  releaseFonts(device:number){this.fontFiles?.remove(device);}
  hasDevice(ptr:number){return this.devices.has(ptr);}

  call(library:string,n:number,fs?:FileServer,fonts?:ScreenFonts,direct=false){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(library==='scdv.dll'&&n===10){ // RHardwareBitmap::GetInfo, GraphicsAccelerator.h
      const handle=cpu.u32(a)|0;
      if(handle!==-1)return handle===0?-19:-8; // KErrUnknown / KErrBadHandle
      cpu.range(b,28);
      const address=this.display.mapLcd(this.tryAllocate);
      if(!address)return -4;
      [7,address,240,320,480,4,0].forEach((value,i)=>cpu.u32(b+4*i,value));
      return 0;
    }
    if(library==='scdv.dll'&&(n===7||n===43&&a===0)){
      if(this.screens.size>=32)throw Error('S60 屏幕位图超过预算');
      this.bitmapTable||=this.table('CDirectScreenBitmap',8);
      const ptr=this.allocate(4);
      cpu.u32(ptr,this.bitmapTable);
      this.screens.set(ptr,{buffer:0,incremental:false,wide:false});
      return ptr;
    }
    if(library==='CDirectScreenBitmap')return this.bitmap(n,a,b,cpu.reg(2));
    if(library==='bitgdi.dll'&&(n===56||n===247)){
      // Only the built-in 6120c QVGA screen, in its native EColor64K mode.
      if(b!==7||n===247&&a!==0)return;
      if(this.devices.size>=32)throw Error('S60 屏幕设备超过预算');
      this.deviceTable||=this.table('CFbsScreenDevice',48);
      this.mapTable||=this.table('MGraphicsDeviceMap',10);
      const address=this.allocate(32);
      cpu.u32(address,this.deviceTable);
      cpu.u32(address+4,this.mapTable);
      this.devices.add(address);
      return address;
    }
    if(library==='CFbsScreenDevice'){
      if(n>=7&&(this.devices.has(a)||direct)&&fs&&fonts){
        this.fontFiles??=new ScreenFontFiles(cpu,this.tryAllocate,this.free);
        return this.fontFiles.call(n,fs,fonts);
      }
      n=[61,60,0,164,167,190,14][n];
    }
    if((library==='bitgdi.dll'||library==='CFbsScreenDevice')&&this.devices.has(n===167||n===190?b:a)){
      switch(n){
        case 14:{
          cpu.range(b,4);
          if(this.contexts.size>=128)return -4;
          this.contextTable||=this.table('CFbsBitGc',80);
          const gc=this.allocate(32);
          cpu.u32(gc,this.contextTable);
          this.contexts.set(gc,{device:a,draw:this.display.createContext()});
          cpu.u32(b,gc);
          return 0;
        }
        case 53:return -1; // SCREENDV.CPP: RHardwareBitmap screen 0 = -1
        case 52:case 58:case 59:return 0; // The shared LCD draws synchronously.
        case 60:case 61:case 62:
          this.releaseFonts(a);
          this.devices.delete(a);
          for(const [gc,context] of this.contexts)if(context.device===a){
            context.draw(22);this.contexts.delete(gc);
          }
          if(n===60)this.free(a);
          return 0;
        case 164:return 7;
        case 167:case 190:
          cpu.range(a,8);
          cpu.u32(a,n===167?240:1728);
          cpu.u32(a+4,n===167?320:2304);
          return a;
      }
    }
    const context=this.contexts.get(a);
    if(!context)return;
    if(library==='CFbsBitGc'){
      if(n===3)return context.device;
      if(n>1)return context.draw(n);
      n=n===1?161:162;
    }
    if(n===201)return context.device;
    if(n===139||n===140)return context.draw(n===139?57:58,true);
    if(n>=161&&n<=163){
      context.draw(22);this.contexts.delete(a);
      if(n===161)this.free(a);
      return 0;
    }
    const slot=gcSlots.get(n);
    if(slot!==undefined)return context.draw(slot);
  }
}
