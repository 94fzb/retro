// SymbianSource classicui/lafagnosticuifoundation/animation:
// AnimationU.DEF, BasicAnimation.h, AnimationConfig.h and BitmapAnimator.cpp.
import type {ArmCpu} from '../handset/arm';
import {decodeHandsetGif} from '../handset/gif';
import {readPoint,type Point} from './display';
import type {ActiveScheduler} from './active';
import type {FileServer} from './file-server';
import type {ImageConversion} from './image-conversion';
import type {S60Link} from './linker';
import type {AppUi} from './ui';

type Gif=ReturnType<typeof decodeHandsetGif>;
interface Provider {gif?:Gif;owner?:number}
interface Animation {
  provider:number;gif:Gif;window:number;session:number;point:Point;
  frame:number;remaining:number;endOnLast:boolean;held:boolean;
  due:number;paused?:number;cancel?:()=>void;
}
const enum Err {NoMemory=-4,NotSupported=-5,BadHandle=-8,InUse=-14,NotReady=-18,Corrupt=-20,TooBig=-40}
const providerName='CICLAnimationDataProvider',basicName='CBasicAnimation';
const sizeOf=(gif:Gif)=>gif.width*gif.height*4*gif.frames.length;
const maxDecoded=16*1024*1024;

/** Main-thread GIF animations. A window invalidation queues an ordinary
 * guest redraw. Only the application's Draw call can write to its GC. */
export class BasicAnimations {
  private providers=new Map<number,Provider>();
  private objects=new Map<number,Animation>();
  private decoded=0;
  private budget=maxDecoded;
  private providerTable=0;
  nextSlice(){this.budget=maxDecoded;}
  constructor(private readonly cpu:ArmCpu,private readonly fs:Pick<FileServer,'session'|'readResource'>,
    private readonly images:Pick<ImageConversion,'open'|'release'>,
    private readonly ui:Pick<AppUi,'ownsWindow'|'drawAnimation'|'invalidateWindow'>,
    private readonly scheduler:ActiveScheduler,private readonly allocate:(bytes:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly leave:(reason:number)=>never){}

  private setFile(item:Provider,fs:number,name:number){
    if(item.owner)return this.leave(Err.InUse);
    const session=this.fs.session(fs);
    if(!session)return this.leave(Err.BadHandle);
    const bytes=this.fs.readResource(name,session,8*1024*1024);
    if(typeof bytes==='number')return this.leave(bytes);
    const source=this.images.open(bytes);
    if(typeof source==='number')return this.leave(source);
    try{
      if(source.info.format!=='gif')return this.leave(Err.NotSupported);
      const limit=Math.min(maxDecoded-this.decoded,this.budget);
      let gif:Gif;
      try{gif=decodeHandsetGif(source.bytes,limit);}
      catch(error){
        this.budget=0;
        return this.leave(error instanceof RangeError?Err.TooBig:Err.Corrupt);
      }
      if(item.gif)this.decoded-=sizeOf(item.gif);
      this.budget-=sizeOf(gif);this.decoded+=sizeOf(gif);
      item.gif=gif;
      return 0;
    }finally{this.images.release(source);}
  }

  private create(provider:number,origin:number,session:number,window:number){
    const item=this.providers.get(provider);
    if(!item?.gif)return this.leave(Err.NotReady);
    if(item.owner)return this.leave(Err.InUse);
    if(!this.ui.ownsWindow(session,window))return this.leave(Err.BadHandle);
    if(this.cpu.argument(4))return this.leave(Err.NotSupported); // MAnimationObserver
    const {cpu}=this,gif=item.gif,point=readPoint(cpu,origin);
    // Position() and Size() are inlined in EABI clients.
    const address=this.allocate(96+12*4);
    if(!address)return this.leave(Err.NoMemory);
    cpu.u32(address,address+96);
    for(let i=0;i<12;i++)cpu.u32(address+96+i*4,this.virtual(basicName,i));
    cpu.u32(address+28,point.x);cpu.u32(address+32,point.y);
    cpu.u32(address+56,gif.width);cpu.u32(address+60,gif.height);
    item.owner=address;
    this.objects.set(address,{provider,gif,session,window,point,frame:0,remaining:0,endOnLast:false,held:false,due:0});
    return address;
  }

  private invalidate(item:Animation){
    if(item.held||!this.ui.ownsWindow(item.session,item.window))return;
    const {x:left,y:top}=item.point;
    this.ui.invalidateWindow(item.window,{left,top,right:left+item.gif.width,bottom:top+item.gif.height});
  }

  private arm(item:Animation,delay:number){
    item.due=this.scheduler.nowUs+delay;
    item.cancel=this.scheduler.schedule(delay,async()=>{
      item.cancel=undefined;
      if(item.remaining>0)item.remaining--;
      if(item.remaining===0){
        if(!item.endOnLast)item.frame=0;
      }else{
        item.frame=(item.frame+1)%item.gif.frames.length;
        this.arm(item,this.duration(item));
      }
      this.invalidate(item);
    });
  }

  private duration(item:Animation){
    return Math.max(10000,item.gif.frames[item.frame].durationUs);
  }

  private destroyProvider(address:number,release:boolean){
    const item=this.providers.get(address);
    if(!item)return;
    if(item.gif)this.decoded-=sizeOf(item.gif);
    this.providers.delete(address);
    if(release)this.free(address);
    return 0;
  }

  call(library:string,n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    if(library==='animation.dll'){
      if(n===23||n===24){
        if(this.providers.size>=256)return this.leave(Err.NoMemory);
        if(this.providers.has(a))return;
        if(!this.providerTable){
          const ptr=this.allocate(12);
          if(!ptr)return this.leave(Err.NoMemory);
          for(let i=0;i<3;i++)cpu.u32(ptr+4*i,this.virtual(providerName,i));
          this.providerTable=ptr;
        }
        cpu.u32(a,this.providerTable);this.providers.set(a,{});
        return a;
      }
      if(n===22){
        const provider=this.providers.get(a);
        if(provider)return this.setFile(provider,b,cpu.reg(2));
        return;
      }
      if(n===6)return this.create(a,b,cpu.reg(2),cpu.reg(3));
      if(n===29){
        const item=this.objects.get(a);
        if(!item||!this.ui.ownsWindow(item.session,item.window))return;
        const {width,height,frames}=item.gif,{rgba}=frames[item.frame];
        return this.ui.drawAnimation(b,item.point,{width,height,rgba:new Uint8Array(rgba.buffer,rgba.byteOffset,rgba.length)});
      }
      if(n>=25&&n<=27){library=providerName;n=Number(n===25);}
      else if(n>=8&&n<=10){library=basicName;n=Number(n===8);}
      else return;
    }
    if(library===providerName){
      if(this.providers.get(a)?.owner)return;
      if(n===0||n===1)return this.destroyProvider(a,n===1);
      if(n===2&&this.providers.has(a))return Err.NotSupported;
      return;
    }
    const item=this.objects.get(a);
    if(!item||library!==basicName)return;
    switch(n){
      case 0:case 1:
        item.cancel?.();this.objects.delete(a);
        this.destroyProvider(item.provider,true);
        if(n===1)this.free(a);
        return 0;
      case 2:return Err.NotSupported;
      case 3:case 4:{ // Start(TAnimationConfig) or Stop and rewind
        item.cancel?.();item.cancel=undefined;item.paused=undefined;item.held=false;
        item.frame=0;item.remaining=0;
        if(n===3){
          const flags=cpu.u32(b),count=flags&1?cpu.u32(b+4)|0:1;
          item.remaining=count>0?count*(flags&32?1:item.gif.frames.length):-1;
          item.endOnLast=!!(flags&64);
          this.arm(item,this.duration(item));
        }
        this.invalidate(item);return 0;
      }
      case 5: // Pause
        if(item.cancel){
          item.cancel();item.cancel=undefined;
          item.paused=Math.max(0,item.due-this.scheduler.nowUs);
        }
        return 0;
      case 6: // Resume
        if(item.paused!==undefined){this.arm(item,item.paused);item.paused=undefined;}
        return 0;
      case 7:item.held=true;return 0;
      case 8:item.held=false;this.invalidate(item);return 0;
      case 9:
        this.invalidate(item);item.point=readPoint(cpu,b);
        cpu.u32(a+28,item.point.x);cpu.u32(a+32,item.point.y);
        this.invalidate(item);return 0;
    }
  }
}
