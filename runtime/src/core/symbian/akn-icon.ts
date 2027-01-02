// SymbianSource mw.uiresources, AknIcon/EABI/AknIconU.DEF,
// AknIconUtils.cpp and AknIconManager.cpp. Bitmap-backed icons only.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import type {AppUi} from './ui';
import {transferPixels} from './display';

const mifFirst=16384;
const avkonFile='Z:\\Resource\\Apps\\avkon2.mbm';
interface Icon {
  path:string;
  bitmap:number;
  mask:number;
  bitmapId:number;
  maskId:number;
  width:number;
  height:number;
  size?:string;
}

export class AknIcons {
  // Key by the current server bitmap, not by a guest address that can be
  // reused after destruction. A duplicate CFbsBitmap is not a CAknBitmap.
  private readonly icons=new WeakMap<object,Icon>();
  private avkon=0;
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly fs:FileServer,private readonly ui:AppUi,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly push:(ptr:number)=>void,private readonly leave:(reason:number)=>never){}

  private managed(ptr:number){
    const source=this.ui.bitmaps.bitmapSource(ptr);
    const icon=source&&this.icons.get(source.identity);
    return icon&&(ptr===icon.bitmap||ptr===icon.mask)?icon:undefined;
  }

  private register(icon:Icon){
    for(const ptr of [icon.bitmap,icon.mask]){
      if(ptr)this.icons.set(this.ui.bitmaps.bitmapSource(ptr)!.identity,icon);
    }
  }

  private create(n:number,a:number,b:number){
    const {cpu,ui}=this,single=n===10;
    const name=single?a:cpu.reg(2),id=(single?b:cpu.reg(3))|0,maskId=single?-1:cpu.argument(4)|0;
    if(!single){cpu.range(a,4);cpu.range(b,4);}
    if(id<0||id>32767||maskId>32767||(maskId>=0&&(id>=mifFirst)!==(maskId>=mifFirst)))return this.leave(-6);
    const file=this.fs.readResource(name);
    if(typeof file==='number')return this.leave(file);
    if(id>=mifFirst)return this.leave(-5); // No runtime MIF vector renderer.
    const path=this.des.read16(name);
    const bitmap=ui.createBitmap(file,id,path,'akn');
    if(bitmap<0)return this.leave(bitmap);
    let mask=0;
    try{
      if(maskId>=0){
        const result=ui.createBitmap(file,maskId,path,'akn');
        if(result<0)return this.leave(result);
        mask=result;
      }
      const {width,height}=ui.bitmaps.bitmapSource(bitmap)!;
      this.register({path,bitmap,mask,bitmapId:id,maskId,width,height});
      if(single)return bitmap;
      cpu.u32(a,bitmap);cpu.u32(b,mask);
      // CreateIconLC pushes the mask slot even for a null mask.
      if(n===13){this.push(bitmap);this.push(mask);}
      return 0;
    }catch(error){
      ui.releasePicture({bitmap,mask,external:false});
      throw error;
    }
  }

  private setSize(icon:Icon,size:number,mode:number){
    const {cpu,ui}=this;
    const w=cpu.u32(size)|0,h=cpu.u32(size+4)|0;
    if(w<=0||h<=0||mode>3)return -6;
    if(this.managed(icon.bitmap)!==icon)return -20;
    if(this.managed(icon.mask)!==icon)icon.mask=0;
    const key=w+'x'+h+'@'+mode;
    if(icon.size===key||(!icon.size&&w===icon.width&&h===icon.height))return 0;
    const ratio=(mode===3?Math.max:Math.min)(w/icon.width,h/icon.height);
    const dw=mode===2?w:Math.max(1,Math.round(icon.width*ratio));
    const dh=mode===2?h:Math.max(1,Math.round(icon.height*ratio));
    const width=mode===1?dw:w,height=mode===1?dh:h;
    if(width*height>4*1024*1024)return -40;
    const parts=icon.mask?[icon.bitmap,icon.mask]:[icon.bitmap];
    const inputs:number[]=[];
    try{
      // Subsequent resizes use the original resource, not a scaled copy.
      // Do not retain whole MBM archives or borrowed WASM views in a cache.
      if(icon.size){
        const name=this.allocate(8+icon.path.length*2);
        try{
          this.des.initBuf16(name,icon.path.length);this.des.write16(name,icon.path);
          const bytes=this.fs.readResource(name);
          if(typeof bytes==='number')return bytes;
          for(const part of parts){
            const ptr=ui.createBitmap(bytes,part===icon.bitmap?icon.bitmapId:icon.maskId,icon.path,'akn');
            if(ptr<0)return ptr;
            inputs.push(ptr);
          }
        }finally{this.free(name);}
      }
      const sources=(inputs.length?inputs:parts).map(ptr=>ui.bitmaps.bitmapSource(ptr)!);
      const targets=ui.bitmaps.replacementSurfaces(parts,width,height,sources.map(s=>s.mode!));
      if(typeof targets==='number')return targets;
      const dx=Math.floor((width-dw)/2),dy=Math.floor((height-dh)/2);
      targets.forEach((target,i)=>{
        const src=sources[i];
        // Empty padding is white for a one-bit inverted mask, transparent
        // for an EGray256 alpha mask. FBS initializes each surface to white.
        if((i&&src.mode===4)||src.mode===12||src.mode===13){
          target.charge(width*height);
          for(let y=0;y<height;y++)for(let x=0;x<width;x++)target.write(x,y,0);
        }
        target.writeAlpha=true;
        transferPixels(target,undefined,src,{left:0,top:0,right:src.width,bottom:src.height},dx,dy,dw,dh,false);
      });
      icon.size=key;
      this.register(icon);
      return 0;
    }finally{ui.releasePicture({bitmap:inputs[0]??0,mask:inputs[1]??0,external:false});}
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    switch(n){
      case 10:case 11:case 13:return this.create(n,a,b);
      case 17:
        if(!this.avkon){
          this.avkon=this.allocate(4+2*avkonFile.length);
          cpu.u32(this.avkon,avkonFile.length);
          for(let i=0;i<avkonFile.length;i++)cpu.u16(this.avkon+4+2*i,avkonFile.charCodeAt(i));
        }
        return this.avkon;
      case 19:{
        const source=this.managed(a)??this.ui.bitmaps.bitmapSource(a);
        if(!source)return -8;
        cpu.range(b,8);cpu.u32(b,source.width);cpu.u32(b+4,source.height);
        return 0;
      }
      case 20:case 22:{
        const mif=/\.mif$/i.test(this.des.read16(a));
        if(n===22)return Number(mif);
        if(mif)for(const p of [b,c])cpu.u32(p,cpu.u32(p)+mifFirst);
        return 0;
      }
      case 21:{
        const icon=this.managed(a);
        return icon?this.setSize(icon,b,c):0; // SetSize ignores ordinary CFbsBitmaps.
      }
      case 23:return 0; // All currently supported instances are MBM-backed.
    }
  }
}
