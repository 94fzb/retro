// SymbianSource/oss.FCL.sf.os.mmimaging imaging/imagingfws/MediaClientImage:
// MediaClientImage.def, MdaImageConverter.h, Mclvidpriv.cpp and ScalingPriv.cpp.
import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';
import type {Bitmaps} from './bitmaps';
import type {Descriptors} from './descriptors';
import type {DecodedSource,ImageConversion} from './image-conversion';
import type {S60Link} from './linker';

const enum Err {NoMemory=-4,NotSupported=-5,Argument=-6,BadHandle=-8,NotReady=-18,Underflow=-22,TooBig=-40}
const reader='CMdaImageDescToBitmapUtility',fileReader='CMdaImageFileToBitmapUtility',scaler='CMdaBitmapScaler';
interface Utility {
  kind:typeof reader|typeof fileReader|typeof scaler;
  scheduler:ActiveScheduler;
  observer:number;
  source?:DecodedSource;
  opening?:DecodedSource;
  cancel?:()=>void;
}

/** Capture the FBS identities, not views into potentially growable WASM RAM.
 * Both MDA and CBitmapScaler scale into an existing destination bitmap. */
export function prepareBitmapScale(bitmaps:Bitmaps,src:number,dst:number,keepAspect:boolean,
                                   requested?:{width:number;height:number}){
  const input=bitmaps.bitmapSource(src)?.identity,output=bitmaps.bitmapSource(dst)?.identity;
  return ()=>{
    const source=bitmaps.bitmapSource(src);
    let target=output&&bitmaps.bitmapTarget(dst,output);
    if(!source||source.identity!==input||!target)return Err.BadHandle;
    const {width:sw,height:sh}=source;
    let {width,height}=requested??target;
    if(!sw||!sh||width<=0||height<=0)return Err.Argument;
    if(keepAspect){
      // BitmapScalerPlugin::HeightAndWidthPreservingAspectRatio rounds
      // the other dimension and resizes the output, without letterboxing.
      if(width*sh<height*sw)height=Math.round(width*sh/sw);
      else width=Math.round(height*sw/sh);
      if(!width||!height)return Err.Argument;
    }
    if(input===output&&sw===width&&sh===height)return 0;
    if(width*height>4*1024*1024)return Err.TooBig;
    target.charge(width*height);
    if(target.width!==width||target.height!==height){
      const resized=bitmaps.replacementSurfaces([dst],width,height,[target.mode!]);
      if(typeof resized==='number')return resized;
      target=resized[0];
    }
    const images=target.imageLayer&&source.imageLayer?.transfer(target.imageLayer,
      {left:0,top:0,right:sw,bottom:sh},[0,0,width,height],[0,0,width,height]);
    for(let y=0;y<height;y++){
      const v=Math.floor(y*sh/height);
      for(let x=0;x<width;x++){
        const u=Math.floor(x*sw/width);
        images?.sample(y*width+x,u,v);
        target.write(x,y,source.read(u,v));
      }
    }
    images?.commit();
    return 0;
  };
}

export class MediaClientImage {
  private readonly objects=new Map<number,Utility>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,private readonly bitmaps:Bitmaps,
    private readonly images:ImageConversion,private readonly allocate:(size:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly invoke:(address:number,...args:number[])=>Promise<number>,
    private readonly leave:(reason:number)=>never){}

  private create(kind:Utility['kind'],scheduler:ActiveScheduler,observer:number){
    if(this.objects.size>=256)return this.leave(Err.NoMemory);
    if(kind!==scaler)this.cpu.range(observer,4);
    // Reader: CActive, secondary observer vptr, iProperties. Scaler: CBase
    // and iProperties. Keep each primary vtable in the object's allocation.
    const offset=kind===scaler?8:32,slots=kind===scaler?3:12;
    const ptr=this.allocate(offset+4*slots);
    if(!ptr)return this.leave(Err.NoMemory);
    this.cpu.u32(ptr,ptr+offset);
    for(let i=0;i<slots;i++)this.cpu.u32(ptr+offset+i*4,this.virtual(kind,i));
    this.objects.set(ptr,{kind,scheduler,observer});
    return ptr;
  }

  private cancel(item:Utility){
    item.cancel?.();
    if(item.opening)this.images.release(item.opening);
    item.opening=undefined;
    item.cancel=undefined;
    return 0;
  }
  private close(item:Utility){
    this.cancel(item);
    if(item.source)this.images.release(item.source);
    item.source=undefined;
    return 0;
  }
  private destroy(ptr:number,item:Utility,deleting:boolean){
    this.close(item);
    this.objects.delete(ptr);
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }
  closeThread(scheduler:ActiveScheduler){
    for(const [ptr,item] of this.objects)if(item.scheduler===scheduler)this.destroy(ptr,item,true);
  }

  // MMdaImageUtilObserver has no destructor prefix. Clear the operation
  // before calling guest code: OpenComplete may immediately call ConvertL.
  private queue(item:Utility,observer:number,slot:1|2,work:()=>number|Promise<number>){
    this.cpu.range(observer,4);
    const cancel=item.scheduler.schedule(0,async()=>{
      const error=await work();
      if(item.cancel!==cancel)return;
      item.cancel=undefined;
      await this.invoke(this.cpu.u32(this.cpu.u32(observer)+4*slot),observer,error);
    });
    item.cancel=cancel;
    return 0;
  }

  private openFile(item:Utility,name:number,format:number){
    this.close(item);
    // The filename may be a stack temporary. Resolve it now through the
    // guest file server, with the same format and live-data limits as ICL.
    const bytes=format?Err.NotSupported:this.images.readFile(name);
    const source=typeof bytes==='number'?bytes:this.images.open(bytes);
    if(typeof source!=='number')item.opening=source;
    return this.queue(item,item.observer,1,()=>{
      if(typeof source==='number')return source;
      item.source=source;
      item.opening=undefined;
      return 0;
    });
  }

  private open(item:Utility,descriptor:number,format:number){
    this.close(item);
    return this.queue(item,item.observer,1,()=>{
      // OpenL borrows the descriptor until the asynchronous open. Only
      // auto-detected formats are supported, with the same bound as ICL.
      if(format)return Err.NotSupported;
      if((this.cpu.u32(descriptor)&0x0fffffff)>8*1024*1024)return Err.TooBig;
      const {ptr,length}=this.des.source(descriptor,1);
      if(!length)return Err.Underflow;
      const source=this.images.open(this.cpu.read(ptr,length));
      if(typeof source==='number')return source;
      item.source=source;
      return 0;
    });
  }

  private convert(item:Utility,bitmap:number,mask:number,frame:number){
    const {source}=item;
    if(!source||item.cancel)return this.leave(Err.NotReady);
    const dst=this.bitmaps.bitmapSource(bitmap)?.identity;
    const plane=mask?this.bitmaps.bitmapSource(mask)?.identity:undefined;
    return this.queue(item,item.observer,2,()=>{
      if(!dst||!this.bitmaps.bitmapTarget(bitmap,dst)||
          (mask&&(!plane||!this.bitmaps.bitmapTarget(mask,plane))))return Err.BadHandle;
      const current=item.cancel;
      return this.images.convert(source,bitmap,mask,frame,()=>item.cancel===current);
    });
  }

  call(library:string,n:number,scheduler:ActiveScheduler):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    if(library==='mediaclientimage.dll'){
      if(n===29)return this.create(reader,scheduler,a);
      if(n===31)return this.create(fileReader,scheduler,a);
      if(n===3)return this.create(scaler,scheduler,0);
    }else if(library!==reader&&library!==fileReader&&library!==scaler)return;
    const item=this.objects.get(a);
    if(!item||item.scheduler!==scheduler)return;
    if(library!=='mediaclientimage.dll'){
      if(item.kind!==library)return;
      if(n===0||n===1)return this.destroy(a,item,n===1);
      if(n===2)return Err.NotSupported; // CBase::Extension_
      if(library===scaler)return;
      // DoCancel, RunL, RunError precede CMdaImageUtility's virtual methods.
      if(n===3)return this.cancel(item);
      n=[9,20,19,18,42,41][n-6];
    }
    if(item.kind===scaler){
      switch(n){
        case 2:return this.cancel(item);
        case 5:
          this.cancel(item);
          return this.queue(item,b,2,prepareBitmapScale(this.bitmaps,c,d,!!cpu.argument(4)));
        case 6:case 7:case 8:return this.destroy(a,item,n===6);
      }
      return;
    }
    switch(n){
      case 9:return this.close(item);
      case 18:return this.cancel(item);
      case 19:return this.convert(item,b,c,d);
      case 20:return this.convert(item,b,0,c);
      case 30:return item.kind===reader?this.open(item,b,c):undefined;
      case 32:return item.kind===fileReader?this.openFile(item,b,c):undefined;
      case 41:return item.source?1:0;
      case 42:
        if(!item.source||b)throw Error('S60 图像帧索引越界');
        this.images.writeFrame(c,item.source,true);
        return 0;
    }
  }
}
