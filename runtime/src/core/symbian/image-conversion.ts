// SymbianSource/oss.FCL.sf.os.mmimaging imaging/imagingfws:
// eabi/ImageConversionU.def, inc_pub/{ImageConversion.h,icl/ImageData.h}
// and imagingplugins/codecs/PNGCodec/PNGCodec.cpp.
import {pending,setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import {handsetImageInfo,type HandsetImageInfo,type HandsetPixelDecoder} from '../handset/image';
import type {ActiveScheduler} from './active';
import type {Bitmaps} from './bitmaps';
import type {Descriptors} from './descriptors';
import type {FileServer} from './file-server';
import type {S60Link} from './linker';

const enum Err {NotFound=-1,Cancel=-3,NoMemory=-4,NotSupported=-5,Argument=-6,BadHandle=-8,
  InUse=-14,Corrupt=-20,Underflow=-22,TooBig=-40}
const maxSource=8*1024*1024,maxPixels=4*1024*1024,workPerSlice=64*1024*1024;
const typeUid={bmp:0x101f45b0,gif:0x101f45b3,png:0x101f45c9,jpeg:0x101f45d8};
// Local CImageDecoder, six virtual entries (including CBase::Extension_),
// and an aligned TFrameInfo whose reference remains valid until destruction.
const frameOffset=32,frameSize=88;
const enum Flag {Color=1,Transparent=2,Dither=16,Alpha=32}
export interface DecodedSource {
  bytes:Uint8Array<ArrayBuffer>;
  info:HandsetImageInfo;
  flags:number;
  mode:number;
  bits:number;
}
export interface ImageJob {
  scheduler:ActiveScheduler;
  request?:{status:number;unschedule:()=>void;finish:()=>Promise<void>};
}
interface Decoder extends ImageJob {buffered:boolean;source?:DecodedSource}

function description(bytes:Uint8Array,info:HandsetImageInfo){
  let flags=Flag.Color|Flag.Dither,mode=8,bits=24;
  if(info.format==='png'){
    if(bytes.length<33)return Err.Underflow;
    const depth=bytes[24],type=bytes[25];
    if(![1,2,4,8,16].includes(depth)||![0,2,3,4,6].includes(type)||
       (type===3&&depth===16)||(type!==0&&type!==3&&depth<8))return Err.Corrupt;
    const gray=type===0||type===4;
    bits=depth*(gray||type===3?1:3);
    if(gray){flags=Flag.Dither;mode=depth===1?1:depth===2?2:depth===4?3:4;}
    if(type===4||type===6)flags|=Flag.Transparent|Flag.Alpha;
    // Detect tRNS only among complete chunks preceding IDAT. Never search
    // raw compressed pixel data for chunk names.
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    for(let p=33;p+8<=bytes.length;){
      const size=view.getUint32(p),tag=view.getUint32(p+4);
      if(tag===0x49444154||tag===0x49454e44)break;
      if(p+12+size>bytes.length)return Err.Underflow;
      if(tag===0x74524e53){flags|=Flag.Transparent;break;}
      p+=size+12;
    }
  }else if(info.format==='gif'){
    bits=1+(bytes[10]&7);
    let p=13+(bytes[10]&128?3*(1<<bits):0);
    while(p+2<=bytes.length&&bytes[p]===0x21){
      if(bytes[p+1]===0xf9&&bytes[p+2]===4&&(bytes[p+3]&1))flags|=Flag.Transparent;
      p+=2;
      while(p<bytes.length&&bytes[p])p+=1+bytes[p];
      p++;
    }
  }else if(info.format==='bmp'){
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
    bits=view.getUint16(view.getUint32(14,true)===12?24:28,true);
  }
  return {flags,mode,bits};
}

/** Static first-frame ICL and legacy MDA share input budgets and FBS storage.
 * Browser decoding is supplied by the worker. No URL or guest pointer leaves
 * the process, and header queries alone do not allocate a canvas. */
export class ImageConversion {
  private readonly decoders=new Map<number,Decoder>();
  private readonly requests=new Set<ImageJob>();
  private readonly sources=new Set<DecodedSource>();
  private live=0;
  private remaining=workPerSlice;
  nextSlice(){this.remaining=workPerSlice;}
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly fs:Pick<FileServer,'session'|'readResource'>,private readonly bitmaps:Bitmaps,
    private readonly allocate:(size:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual'],private readonly leave:(reason:number)=>never,
    private readonly decode?:HandsetPixelDecoder){}

  readFile(name:number,session=0){
    return this.fs.readResource(name,session,maxSource);
  }

  open(bytes:Uint8Array):DecodedSource|number{
    if(bytes.length>maxSource)return Err.TooBig;
    if(bytes.length>this.remaining||this.live+bytes.length>16*1024*1024||this.sources.size>=256)return Err.NoMemory;
    this.remaining-=bytes.length;
    const info=handsetImageInfo(bytes);
    if(!info)return bytes.length<10?Err.Underflow:Err.NotFound;
    if(info.width>8192||info.height>8192||info.width*info.height>maxPixels)return Err.TooBig;
    const header=description(bytes,info);
    if(typeof header==='number')return header;
    const source={...header,info,bytes:new Uint8Array(bytes)};
    this.live+=bytes.length;
    this.sources.add(source);
    return source;
  }

  release(source:DecodedSource){
    if(this.sources.delete(source))this.live-=source.bytes.length;
  }

  writeFrame(ptr:number,source:DecodedSource,legacy=false){
    const {cpu}=this,{info:{width,height},flags,bits,mode}=source;
    // MDA's TFrameInfo ends at iOverallSizeInPixels.
    cpu.fill(ptr,0,legacy?52:frameSize);
    cpu.u32(ptr+8,width);cpu.u32(ptr+12,height);
    cpu.u32(ptr+24,bits);cpu.u32(ptr+40,flags);
    cpu.u32(ptr+44,width);cpu.u32(ptr+48,height);
    if(legacy)return;
    cpu.u32(ptr+52,mode);cpu.u32(ptr+56,0xffffffff);
    cpu.u32(ptr+68,3); // EFrameInfoProcessingComplete
    cpu.u32(ptr+72,width);cpu.u32(ptr+76,height);
  }

  async convert(source:DecodedSource,bitmap:number,mask:number,frame:number,active=()=>true):Promise<number>{
    if(frame)return Err.Argument;
    const dst=this.bitmaps.bitmapSource(bitmap),alpha=mask?this.bitmaps.bitmapSource(mask):undefined;
    if(!dst||(mask&&!alpha))return Err.BadHandle;
    const {width,height}=dst;
    if(!width||!height||width>8192||height>8192||width*height>maxPixels)return Err.Argument;
    if(alpha&&(alpha.identity===dst.identity||alpha.width!==width||alpha.height!==height||
       (alpha.mode!==4&&(alpha.mode!==1||source.flags&Flag.Alpha))))return Err.Argument;
    if(!this.decode)return Err.NotSupported;
    if(!active()||!this.sources.has(source))return Err.Cancel;
    const {info,bytes}=source;
    const cost=bytes.length+4*(info.width*info.height+width*height);
    if(cost>this.remaining)return Err.NoMemory;
    this.remaining-=cost;
    let pixels;
    try{pixels=await this.decode(bytes,info,width,height);}
    catch{return Err.Corrupt;}
    if(!pixels||pixels.length!==width*height*4)return Err.Corrupt;
    if(!active()||!this.sources.has(source))return Err.Cancel;
    const target=this.bitmaps.bitmapTarget(bitmap,dst.identity);
    const plane=alpha&&this.bitmaps.bitmapTarget(mask,alpha.identity);
    if(!target||(mask&&!plane))return Err.BadHandle;
    target.charge(width*height*(plane?2:1));
    let p=0;
    for(let y=0;y<height;y++)for(let x=0;x<width;x++,p+=4){
      const a=pixels[p+3];
      target.write(x,y,(plane?255:a)<<24|pixels[p]<<16|pixels[p+1]<<8|pixels[p+2]);
      plane?.write(x,y,0xff000000|a*0x010101);
    }
    return 0;
  }

  private allocateDecoder(buffered:boolean){
    if(this.decoders.size>=256)return 0;
    const address=this.allocate(frameOffset+frameSize);
    if(!address)return 0;
    this.cpu.u32(address,address+8);
    // CBufferedImageDecoder derives directly from CBase. Only the two
    // destructors and Extension_ are virtual, unlike CImageDecoder.
    for(let slot=0;slot<(buffered?3:6);slot++)
      this.cpu.u32(address+8+4*slot,this.virtual('CImageDecoder',slot));
    return address;
  }

  private create(n:number,scheduler:ActiveScheduler,buffered?:Decoder){
    const {cpu,des}=this,arg=cpu.reg(1);
    const session=buffered?0:this.fs.session(cpu.reg(0));
    if(!buffered&&!session)return this.leave(Err.BadHandle);
    if(buffered?.source)return this.leave(Err.InUse);
    let bytes;
    if(n===33||n===34||buffered){
      const {ptr,length}=des.source(arg,1);
      if(!length)return this.leave(Err.Underflow);
      if(length>maxSource)return this.leave(Err.TooBig);
      bytes=cpu.read(ptr,length);
    }else bytes=this.readFile(arg,session);
    if(typeof bytes==='number')return this.leave(bytes);
    const byMime=n===34||n===38||n===231;
    if(byMime&&des.source(cpu.reg(2),1).length>256)return this.leave(Err.Argument);
    const mime=byMime?des.read8(cpu.reg(2)).toLowerCase():undefined;
    const source=this.open(bytes);
    if(typeof source==='number')return this.leave(source);
    const {format}=source.info;
    if(mime!==undefined?mime!=='image/'+format&&!(format==='jpeg'&&mime==='image/jpg'):
       cpu.reg(3)&&cpu.reg(3)!==typeUid[format]){
      this.release(source);return this.leave(Err.NotFound);
    }
    const address=buffered?cpu.reg(0):this.allocateDecoder(false);
    if(!address){this.release(source);return this.leave(Err.NoMemory);}
    this.writeFrame(address+frameOffset,source);
    if(buffered){buffered.source=source;return 0;}
    this.decoders.set(address,{source,scheduler,buffered:false});
    return address;
  }

  cancel(job:ImageJob,discard=false){
    const request=job.request;
    if(!request)return 0;
    request.unschedule();
    job.request=undefined;
    this.requests.delete(job);
    if(!discard&&this.cpu.u32(request.status)===pending)
      setRequestStatus(this.cpu,request.status,Err.Cancel,job.scheduler.signals);
    return 0;
  }
  // Image decoders and bitmap transforms both complete a TRequestStatus
  // through the issuing scheduler or an explicit User::WaitForRequest.
  queue(job:ImageJob,status:number,work:(active:()=>boolean)=>number|Promise<number>){
    const {cpu}=this;
    for(const d of this.requests){
      if(d.request?.status===status)throw Error('S60 图像请求状态重复使用');
    }
    if(job.request)return setRequestStatus(cpu,status,Err.InUse,job.scheduler.signals);
    setRequestStatus(cpu,status,pending,job.scheduler.signals);
    const finish=async()=>{
      if(job.request?.finish!==finish)return;
      job.request.unschedule();
      if(cpu.u32(status)!==pending){this.cancel(job,true);return;}
      const result=await work(()=>job.request?.finish===finish&&cpu.u32(status)===pending);
      if(job.request?.finish!==finish)return;
      this.cancel(job,true);
      if(cpu.u32(status)===pending)setRequestStatus(cpu,status,result,job.scheduler.signals);
    };
    // Let a completed nested wait return first. Startup decoders can also
    // be driven by a zero-time poll before the first frame is presented.
    job.request={status,finish,unschedule:job.scheduler.scheduleWork(finish)};
    this.requests.add(job);
    return 0;
  }
  private start(decoder:Decoder,status:number,bitmap:number,mask:number,frame:number){
    const {bitmaps}=this;
    const {source}=decoder;
    if(!source)return;
    const original=bitmaps.bitmapSource(bitmap)?.identity;
    const plane=mask?bitmaps.bitmapSource(mask)?.identity:undefined;
    return this.queue(decoder,status,active=>{
      const stale=original!==bitmaps.bitmapSource(bitmap)?.identity||
        (mask&&plane!==bitmaps.bitmapSource(mask)?.identity);
      return stale?Err.BadHandle:this.convert(source,bitmap,mask,frame,active);
    });
  }

  async wait(scheduler:ActiveScheduler,status:number,other?:number){
    for(const decoder of this.requests){
      const r=decoder.request;
      if(r&&decoder.scheduler===scheduler&&(r.status===status||r.status===other)){
        await r.finish();return true;
      }
    }
    return false;
  }
  closeThread(scheduler:ActiveScheduler){
    for(const [ptr,d] of this.decoders)if(d.scheduler===scheduler){
      this.cancel(d,true);if(d.source)this.release(d.source);
      this.decoders.delete(ptr);this.free(ptr);
    }
  }

  call(library:string,n:number,scheduler:ActiveScheduler):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    if(library==='CImageDecoder')n=[46,45,0,32,31,17][n];
    else if(library!=='imageconversion.dll')return;
    if(n===33||n===34||n===36||n===38)return this.create(n,scheduler);
    // Buffered ICL for complete descriptors. AppendDataL/ContinueOpenL
    // and continuation of partially decoded frames remain unsupported.
    if(n===229){
      if(!this.fs.session(a))return this.leave(Err.BadHandle);
      const address=this.allocateDecoder(true);
      if(!address)return this.leave(Err.NoMemory);
      this.decoders.set(address,{scheduler,buffered:true});
      return address;
    }
    const decoder=this.decoders.get(a);
    if(!decoder||decoder.scheduler!==scheduler)return;
    if(decoder.buffered){
      switch(n){
        case 230:case 231:return this.create(n,scheduler,decoder);
        case 232:
          this.cancel(decoder);
          if(decoder.source)this.release(decoder.source);
          decoder.source=undefined;
          return 0;
        case 233:return this.cancel(decoder);
        case 234:n=31;break; // Convert with mask
        case 235:n=32;break; // Convert without mask
        case 236:case 237:case 238:n=n===236?45:46;break;
        case 358:case 359:case 365:return Number(!!decoder.source);
        case 367:n=298;break;
        default:if(library!=='CImageDecoder')return;
      }
    }
    switch(n){
      case 30:return this.cancel(decoder);
      case 31:return this.start(decoder,b,c,d,cpu.argument(4));
      case 32:return this.start(decoder,b,c,0,d);
      case 45:case 46:case 47:
        this.cancel(decoder);if(decoder.source)this.release(decoder.source);
        this.decoders.delete(a);
        if(n===45)this.free(a);
        return 0;
      case 287:case 295:return 1; // FrameCount, IsImageHeaderProcessingComplete
      case 298:case 299:
        if(!decoder.source)return;
        if(b)throw Error('S60 图像帧索引越界');
        if(n===298)return a+frameOffset;
        cpu.u32(c,typeUid[decoder.source.info.format]);cpu.u32(d,0);return 0;
    }
  }
}
