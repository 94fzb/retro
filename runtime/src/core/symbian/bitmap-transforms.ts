// SymbianSource os.mmimaging / BitmapTransform/eabi/BitmapTransformsU.def
// and inc_pub/BitmapTransforms.h. No plug-in discovery or custom filters.
import type {ArmCpu} from '../handset/arm';
import type {ActiveScheduler} from './active';
import type {Bitmaps} from './bitmaps';
import type {ImageConversion,ImageJob} from './image-conversion';
import type {S60Link} from './linker';
import {prepareBitmapScale} from './media-client-image';

interface Transform extends ImageJob {rotate:boolean}

export class BitmapTransforms {
  private readonly items=new Map<number,Transform>();
  constructor(private readonly cpu:ArmCpu,private readonly bitmaps:Bitmaps,
    private readonly images:ImageConversion,private readonly allocate:(n:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly leave:(reason:number)=>never){}

  private create(rotate:boolean,scheduler:ActiveScheduler){
    if(this.items.size>=256)return this.leave(-4);
    const ptr=this.allocate(20);
    if(!ptr)return this.leave(-4);
    const deleting=rotate?13:6;
    this.cpu.u32(ptr,ptr+8);
    this.cpu.u32(ptr+4,0);
    this.cpu.u32(ptr+8,this.virtual('bitmaptransforms.dll',deleting+1));
    this.cpu.u32(ptr+12,this.virtual('bitmaptransforms.dll',deleting));
    this.cpu.u32(ptr+16,this.virtual('euser.dll',2129));
    this.items.set(ptr,{rotate,scheduler});
    return ptr;
  }

  private destroy(ptr:number,job:Transform,deleting:boolean,discard=false){
    this.images.cancel(job,discard);
    this.items.delete(ptr);
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  closeThread(scheduler:ActiveScheduler){
    for(const [ptr,job] of this.items)if(job.scheduler===scheduler)this.destroy(ptr,job,true,true);
  }

  private rotation(src:number,dst:number,angle:number){
    const {bitmaps}=this;
    const input=bitmaps.bitmapSource(src)?.identity,output=bitmaps.bitmapSource(dst)?.identity;
    return ()=>{
      if(angle>4)return -6;
      const source=bitmaps.bitmapSource(src);
      let target=output&&bitmaps.bitmapTarget(dst,output);
      if(!source||source.identity!==input||!target)return -8;
      const {width:w,height:h}=source;
      const swap=angle===0||angle===2,width=swap?h:w,height=swap?w:h;
      if(!width||!height)return -6;
      if(width*height>4*1024*1024)return -40;
      target.charge(width*height);
      // The original rows must survive all reads, including square and
      // mirrored transforms onto this bitmap or a duplicate handle.
      if(input===output||target.width!==width||target.height!==height){
        const resized=bitmaps.replacementSurfaces([dst],width,height,[target.mode!]);
        if(typeof resized==='number')return resized;
        target=resized[0];
      }
      for(let y=0;y<h;y++)for(let x=0;x<w;x++){
        const pixel=source.read(x,y);
        switch(angle){
          case 0:target.write(h-1-y,x,pixel);break;
          case 1:target.write(w-1-x,h-1-y,pixel);break;
          case 2:target.write(y,w-1-x,pixel);break;
          case 3:target.write(x,h-1-y,pixel);break;
          case 4:target.write(w-1-x,y,pixel);break;
        }
      }
      return 0;
    };
  }

  call(n:number,scheduler:ActiveScheduler):number|undefined{
    if(n===2||n===9)return this.create(n===9,scheduler);
    const {cpu}=this,a=cpu.reg(0),status=cpu.reg(1),src=cpu.reg(2),d=cpu.reg(3);
    const job=this.items.get(a);
    if(!job||job.scheduler!==scheduler||job.rotate!==(n>=9))return;
    switch(n){
      case 1:case 26:return -5; // CustomCommand: KErrNotSupported
      case 3:case 4:{
        const size=n===3?{width:cpu.u32(d)|0,height:cpu.u32(d+4)|0}:undefined;
        return this.images.queue(job,status,prepareBitmapScale(this.bitmaps,src,n===3?src:d,!!cpu.argument(4),size));
      }
      case 11:case 12:return this.images.queue(job,status,this.rotation(src,n===11?src:d,n===11?d:cpu.argument(4)));
      case 5:case 10:return this.images.cancel(job);
      case 6:case 7:case 8:case 13:case 14:case 15:return this.destroy(a,job,n===6||n===13);
    }
  }
}
