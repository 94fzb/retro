// S60 EABI ordinals: SymbianSource/oss.FCL.sf.os.graphics, FBSCLI2U.DEF
// and BITGDI2U.DEF. FBS.H and GDI.INL define the client and TRgb layouts.
import type {ArmCpu} from '../handset/arm';
import {Descriptors} from './descriptors';
import {bitmapHeader,bitmapRgba,depths,mbmFile,mbmRecord,readColor,stride} from './mbm';
import {drawModeTarget,validDrawMode,drawStroke,drawPolygon,paintShape,readPenSize,readPoint,readRect,transferBitmap,tiledBrush,
  type PixelSource,type PixelTarget,type Point,type Rect} from './display';
import {GdiPen} from './gdi-pen';
import {BitmapText,type TextState} from './bitmap-text';
import {TextLayer,TextPool} from './text-layer';
import {ImageLayer,ImagePool} from './image-layer';
import type {ScreenFonts} from './fonts';

const enum Err { General=-2, NoMemory=-4, Argument=-6, BadHandle=-8, Unknown=-19, Corrupt=-20, TooBig=-40 }
const maxBytes=16*1024*1024, maxObjects=4096;
const expansionBudget=64*1024*1024;
// A lock can cover the entire back buffer. Cap optional presentation work
// per scheduler slice even if a client repeatedly locks an idle surface.
const captureBudget=192*1024*1024;
export interface BitmapMemory {
  allocate:(length:number)=>number;
  free:(address:number)=>void;
}
interface Bitmap {
  identity:object;
  initialMode:number;
  capacity:number;
  textLayer?:TextLayer;
  imageLayer?:ImageLayer;
  handle:number;
  width:number;
  height:number;
  mode:number;
  stride:number;
  refs:number;
  storage:Uint8Array | number;
}
interface Client {bitmap?:Bitmap; locks:number}
interface Context extends TextState {
  device:number;
  drawMode?:number;
  origin?:Point;
  brush:number;
  stroke:GdiPen;
  fill:number; // ENullBrush, ESolidBrush, EPatternedBrush
  pattern?:Bitmap;
  brushX:number;
  brushY:number;
}
function defaults(device:number):Context {
  return {device,pen:0xff000000,brush:0xffffffff,stroke:new GdiPen(),fill:0,brushX:0,brushY:0};
}
// CGraphicsContext and CBitmapContext slots (GDI.H) mapped to the equivalent
// BITGDI2U.DEF entry. Direct imports and virtual calls share state and checks.
const gcMethods=new Map([
  [0,162],[1,162],[3,201],[4,160],[5,89],[6,105],[7,117],[8,136],[9,146],[10,84],[11,116],[12,127],
  [15,90],[16,91],[17,82],[18,99],[19,100],[20,103],[21,107],[22,120],[25,133],[34,151],
  [23,142],[24,141],[27,150],[28,81],[29,80],[31,94],[33,85],[35,98],[37,86],[43,156],[44,154],[54,135],[55,134],
]);
// BITDEV.H adds DrawingBegin/End after the four device-map font
// overrides. FBS writes are already visible without a server flush.
const deviceMethods=new Map([[0,48],[1,48],[3,164],[4,167],[6,14],[13,183],[25,43],[26,41]]);
// The two direct CFbsBitGc overloads (#139/140) take another graphics
// context as their source and are not present on CBitmapContext.
const transferMethods=new Map([
  [38,79],[39,77],[40,78],[41,246],[56,149],[57,137],[58,138],[59,92],[62,231],[63,265],
]);
for (const [slot,ordinal] of transferMethods) gcMethods.set(slot,ordinal);
export const gcSlots=new Map([...gcMethods].map(([slot,ordinal])=>[ordinal,slot]));
const transferSlots=new Map([...transferMethods].map(([slot,ordinal])=>[ordinal,slot]));
transferSlots.set(139,57);
transferSlots.set(140,58);

function writeColor(bytes:Uint8Array, mode:number, x:number, row:number, color:number) {
  const alpha=color>>>24, bits=depths[mode];
  const scale=mode===13 ? alpha/255 : 1;
  const r=Math.round(((color>>>16)&255)*scale), g=Math.round(((color>>>8)&255)*scale), b=Math.round((color&255)*scale);
  if (bits<=8) {
    const bit=x*bits, shift=bit&7, p=row+(bit>>>3);
    const level=(r*2+g*5+b) >>> (11-bits);
    bytes[p]=(bytes[p]&~(((1<<bits)-1)<<shift)) | (level<<shift);
    return;
  }
  const p=row+x*(bits/8);
  if (bits===16) {
    const value=mode===10 ? ((r&240)<<4)|(g&240)|(b>>>4)
      : ((r&248)<<8)|((g&252)<<3)|(b>>>3);
    bytes[p]=value; bytes[p+1]=value>>>8;
  } else {
    bytes[p]=b; bytes[p+1]=g; bytes[p+2]=r;
    if (bits===32) bytes[p+3]=mode===11 ? 255 : alpha;
  }
}

/** Per-process font/bitmap server subset. Bitmap objects and off-screen
 * devices own references to shared pixels. Contexts borrow their device. */
export class Bitmaps {
  private readonly textPool=new TextPool();
  private imagePool?:ImagePool;
  private watched?:Bitmap;
  private capture?:Client;
  private background=new Uint8Array();
  private captureRemaining=captureBudget;
  private readonly clients=new Map<number,Client>();
  private readonly handles=new Map<number,Bitmap>();
  private readonly devices=new Map<number,Bitmap>();
  private readonly contexts=new Map<number,Context>();
  private readonly text?:BitmapText;
  private readonly tables=new Map<string,number>();
  private nextHandle=0x42000001;
  private live=0;
  private remaining=expansionBudget;
  private drawBudget=16*1024*1024;
  nextSlice(){
    // Temporary surfaces are often recreated every frame. Reset the cost
    // of expanding them only at a host yield, never the live storage cap.
    this.remaining=expansionBudget;
    this.drawBudget=16*1024*1024;
    this.captureRemaining=captureBudget;
  }
  get trackingImages(){return !!this.imagePool;}
  hasDevice(ptr:number){return this.devices.has(ptr);}
  trackImages(pool?:ImagePool){
    if(pool===this.imagePool)return;
    this.imagePool=pool;
    for(const bitmap of this.handles.values()){
      bitmap.imageLayer?.clear();
      bitmap.imageLayer=undefined;
    }
  }

  constructor(private readonly cpu:ArmCpu,private readonly allocate:(n:number)=>number,
              private readonly virtual?:(type:string,slot:number)=>number,
              private readonly fonts?:ScreenFonts,private readonly mappings?:BitmapMemory,
              private readonly des=new Descriptors(cpu)) {
    if(fonts)this.text=new BitmapText(cpu,fonts);
  }

  private table(type:'OffscreenDevice'|'OffscreenGc') {
    if (!this.virtual) return 0;
    let table=this.tables.get(type);
    if (!table) {
      const slots=type==='OffscreenGc' ? 80 : 48;
      table=this.allocate(4*slots);
      if (!table) throw Error('S60 离屏绘图虚表内存不足');
      for (let i=0;i<slots;i++) this.cpu.u32(table+i*4,this.virtual(type,i));
      this.tables.set(type,table);
    }
    return table;
  }

  private release(bitmap:Bitmap) {
    if (--bitmap.refs===0) {
      this.dropStorage(bitmap);
      this.handles.delete(bitmap.handle);
      this.live-=bitmap.capacity;
    }
  }

  private dropStorage(bitmap:Bitmap){
    this.dropLayers(bitmap);
    if(typeof bitmap.storage==='number')this.mappings?.free(bitmap.storage);
  }

  private dropLayers(bitmap:Bitmap) {
    if(this.watched===bitmap)this.watched=undefined;
    if(this.capture?.bitmap===bitmap)this.capture=undefined;
    bitmap.textLayer?.watch(undefined);
    if(bitmap.textLayer)this.textPool.release(bitmap.textLayer);
    bitmap.imageLayer?.clear();
  }

  private bind(address:number, client:Client, bitmap?:Bitmap) {
    if(this.capture===client)this.capture=undefined;
    if (bitmap) bitmap.refs++;
    if (client.bitmap) this.release(client.bitmap);
    client.bitmap=bitmap;
    client.locks=0;
    this.cpu.u16(address+14,0);
    this.cpu.u32(address+16,bitmap?.handle??0);
    this.cpu.u32(address+20,bitmap?.handle??0);
  }

  private create(address:number, client:Client, size:number, mode:number) {
    const width=this.cpu.u32(size)|0, height=this.cpu.u32(size+4)|0;
    return this.createBitmap(address,client,width,height,mode);
  }

  createSurface(address:number,width:number,height:number,mode:number):PixelTarget|number {
    const client=this.clients.get(address);
    if(!client)return Err.BadHandle;
    const result=this.createBitmap(address,client,width,height,mode);
    if(result!==0)return result??Err.Argument;
    return this.surface(client.bitmap!);
  }

  /** Validate all planes before replacing any FBS binding. Keep
   * enough room for the original rows while their pixels are transferred. */
  replacementSurfaces(parts:number[],width:number,height:number,modes:number[]):PixelTarget[]|number {
    if(parts.length<1||parts.length>2||parts.length!==modes.length||width<=0||height<=0)return Err.Argument;
    // CFbsBitGc cannot draw into the indexed colour modes. Resolve the
    // system palette through PixelSource and write full colour instead.
    const formats=modes.map(m=>m===5||m===6?11:m===13?12:m);
    let bytes=0;
    for(const [index,ptr] of parts.entries()){
      const client=this.clients.get(ptr),mode=formats[index];
      if(!client?.bitmap||client.locks)return Err.BadHandle;
      if(!mode||mode===9||!depths[mode])return Err.Argument;
      bytes+=stride(width,mode)*height;
    }
    if(bytes>maxBytes)return Err.TooBig;
    if(this.live+bytes>maxBytes||bytes>this.remaining)return Err.NoMemory;
    const targets:PixelTarget[]=[];
    for(const [index,ptr] of parts.entries()){
      const target=this.createSurface(ptr,width,height,formats[index]);
      if(typeof target==='number')return target;
      targets.push(target);
    }
    return targets;
  }

  private createBitmap(address:number,client:Client,width:number,height:number,mode:number) {
    if (width<0 || height<0 || !mode || mode===9 || mode>=depths.length) return Err.Argument;
    // Indexed color and premultiplied alpha require different conversions.
    if (mode===5 || mode===6 || mode===13) return;
    const pitch=stride(width,mode);
    if (pitch>maxBytes || height>maxBytes || pitch*height>maxBytes) return Err.TooBig;
    this.bind(address,client);
    return this.install(address,client,width,height,mode);
  }

  /** FBSCLI #24. Resolve the current rows, including direct DataAddress edits. */
  save(address:number){
    const bitmap=this.clients.get(address)?.bitmap;
    if(!bitmap)return Err.BadHandle;
    if(!bitmap.width||!bitmap.height)return Err.Argument;
    return mbmFile(bitmap,this.storage(bitmap))??Err.TooBig;
  }

  /** FBSCLI #22. The caller resolves the descriptor on the process drives. */
  load(address:number,bytes:Uint8Array,index:number,path='',source:'fbs'|'akn'='fbs'):number {
    const client=this.clients.get(address);
    if (!client) return Err.BadHandle;
    this.bind(address,client); // Load resets this client even on failure.
    let frame;
    try { frame=mbmRecord(bytes,index,source); }
    catch (err) { return err instanceof RangeError ? Err.Argument : Err.Corrupt; }
    const result=this.install(address,client,frame.width,frame.height,frame.mode,frame.decode);
    const bitmap=client.bitmap;
    if(!result&&bitmap?.imageLayer&&this.imagePool?.fitsOriginal(bitmap.width*bitmap.height)){
      bitmap.imageLayer.original({...bitmapRgba(bitmap,this.storage(bitmap)),path,index});
    }
    return result;
  }

  private install(address:number,client:Client,width:number,height:number,mode:number,decode?:()=>Uint8Array) {
    const pitch=stride(width,mode), length=pitch*height;
    if (this.live+length>maxBytes || length>this.remaining) return Err.NoMemory;
    // Charge attempted expansion even when a malformed RLE stream fails.
    this.remaining-=length;
    let storage;
    try { storage=decode ? decode() : new Uint8Array(length).fill(255); }
    catch { return Err.Corrupt; }
    this.live+=length;
    const bitmap:Bitmap={width,height,mode,stride:pitch,handle:this.nextHandle++,identity:{},initialMode:mode,capacity:length,
      refs:0,storage,...this.layers(width,height,mode,!!decode)};
    this.handles.set(bitmap.handle,bitmap);
    this.bind(address,client,bitmap);
    return 0;
  }

  private layers(width:number,height:number,mode:number,decode=false){
    const textLayer=this.text&&mode>=7&&mode<=11&&width*height<=512*512?
      new TextLayer(width,height,this.textPool):undefined;
    // Larger static atlases can still supply small cropped sprites. Keep
    // mutable backing surfaces within the same budget as text replay.
    const imageLayer=this.imagePool&&(width*height<=512*512||decode&&width<=2048&&height<=2048)?
      new ImageLayer(width,height,this.imagePool):undefined;
    return {textLayer,imageLayer};
  }

  // FBSBMP.CPP CFbsBitmap::Resize preserves the top-left intersection
  // without scaling. New pixels are zero, including partial packed bytes.
  private resize(bitmap:Bitmap|undefined,size:number){
    const width=this.cpu.u32(size)|0,height=this.cpu.u32(size+4)|0;
    if(width<0||height<0)return Err.Argument;
    if(width>0x1fffffff||height>0x1fffffff)return Err.TooBig;
    if(!bitmap)return Err.General;
    if(bitmap.width===width&&bitmap.height===height)return 0;
    const {mode}=bitmap,pitch=stride(width,mode);
    const reserved=Math.max(pitch,stride(width,bitmap.initialMode)),length=reserved*height;
    if(reserved>maxBytes||height>maxBytes||length>maxBytes)return Err.TooBig;
    const live=this.live-bitmap.capacity+length;
    if(live>maxBytes||length>this.remaining)return Err.NoMemory;
    const src=this.storage(bitmap),storage=new Uint8Array(length);
    const bits=Math.min(width,bitmap.width)*depths[mode],bytes=bits>>>3,tail=bits&7;
    const rows=Math.min(height,bitmap.height);
    if(bits)for(let y=0;y<rows;y++){
      const from=y*bitmap.stride,to=y*pitch;
      storage.set(src.subarray(from,from+bytes),to);
      if(tail)storage[to+bytes]=src[from+bytes]&((1<<tail)-1);
    }
    this.remaining-=length;
    this.live=live;
    this.dropStorage(bitmap);
    // Duplicates and drawing devices share the resized server bitmap.
    // Reject in-flight conversions prepared for its previous dimensions.
    Object.assign(bitmap,{width,height,stride:pitch,storage,identity:{},capacity:length},this.layers(width,height,mode));
    return 0;
  }

  // FBSBMP.CPP / BITBMP.CPP SetDisplayMode converts existing rows in
  // place. InitialDisplayMode limits subsequent expansion after a shrink.
  private setDisplayMode(bitmap:Bitmap|undefined,mode:number){
    if(!bitmap)return Err.General;
    if(bitmap.mode===mode)return 0;
    const {width,height,initialMode}=bitmap;
    if(!width||!height)return Err.General;
    if(!depths[mode]||mode===9||depths[mode]>depths[initialMode]||initialMode===10&&mode===7)
      return Err.Argument;
    if(mode===5||mode===6)return; // no indexed-colour encoder
    const pitch=stride(width,mode);
    if(pitch*height>bitmap.capacity)return Err.Argument;
    this.charge(width*height);
    const bytes=typeof bitmap.storage==='number'?this.cpu.read(bitmap.storage,bitmap.capacity):bitmap.storage;
    const expand=depths[mode]>depths[bitmap.mode];
    for(let j=0;j<height;j++){
      const y=expand?height-j-1:j;
      for(let i=0;i<width;i++){
        const x=expand?width-i-1:i;
        writeColor(bytes,mode,x,y*pitch,readColor(bytes,bitmap.mode,x,y*bitmap.stride));
      }
    }
    this.dropLayers(bitmap);
    Object.assign(bitmap,{stride:pitch,mode,identity:{}},this.layers(width,height,mode));
    if(typeof bitmap.storage==='number')this.trackAddress(bitmap,bitmap.storage,bytes);
    return 0;
  }

  bitmapPixels(address:number):{width:number;height:number;rgba:Uint8Array}|undefined {
    const bitmap=this.clients.get(address)?.bitmap;
    if (bitmap) return bitmapRgba(bitmap,this.storage(bitmap));
  }

  // Read only the sampled pixels during a synchronous drawing call. No
  // full-size RGBA conversion for a sprite cut from a large bitmap.
  private view(bitmap:Bitmap,bytes=this.storage(bitmap)):PixelSource {
    const {width,height,mode,stride}=bitmap;
    return {width,height,mode,identity:bitmap.identity,textLayer:bitmap.textLayer,imageLayer:bitmap.imageLayer,
      rgb565:mode===7?{bytes,stride}:undefined,
      read:(x,y)=>readColor(bytes,mode,x,y*stride)};
  }

  bitmapSource(address:number):PixelSource|undefined {
    const bitmap=this.clients.get(address)?.bitmap;
    if(bitmap)return this.view(bitmap);
  }

  /** WSERV owns a duplicate handle per sprite plane. Resolve its bytes at
   * paint time so DataAddress edits and WASM growth remain visible. */
  retainBitmap(address:number){
    const bitmap=this.clients.get(address)?.bitmap;
    if(!bitmap)return;
    bitmap.refs++;
    return {source:()=>this.view(bitmap),release:()=>this.release(bitmap)};
  }

  emptyClient(address:number):boolean {
    const client=this.clients.get(address);
    return !!client&&!client.bitmap;
  }

  /** An asynchronous conversion must not write to a replacement bitmap or
   * retain a WASM view across a yield. Resolve the target again at commit. */
  bitmapTarget(address:number,identity:object):PixelTarget|undefined {
    const bitmap=this.clients.get(address)?.bitmap;
    if(bitmap?.identity===identity&&bitmap.mode!==5&&bitmap.mode!==6)return this.surface(bitmap);
  }

  private storage(bitmap:Bitmap) {
    const {storage,stride,height}=bitmap;
    return typeof storage==='number' ? this.cpu.read(storage,stride*height) : storage.subarray(0,stride*height);
  }

  private dataAddress(bitmap:Bitmap) {
    // Only DataAddress callers need a guest allocation. Share one mapping
    // across duplicates and never cache a potentially detached WASM view.
    if (typeof bitmap.storage==='number') return bitmap.storage;
    if (!bitmap.storage.length) return 0;
    const address=this.mappings?this.mappings.allocate(bitmap.storage.length):this.allocate(bitmap.storage.length);
    if (!address) return 0;
    this.cpu.write(address,bitmap.storage);
    this.trackAddress(bitmap,address,bitmap.storage);
    bitmap.storage=address;
    return address;
  }

  private trackAddress(bitmap:Bitmap,address:number,bytes:Uint8Array){
    // Share the MRP ARM write tracker. DataAddress is also used just to read
    // icons and borders. Retain untouched text on opaque back buffers.
    // Only one contiguous range can be watched, so prefer a full LCD over
    // a sprite, and fall back to original pixels on other direct surfaces.
    const untrack=(other:Bitmap)=>{
      other.textLayer?.watch(undefined);
      if(other.textLayer)this.textPool.release(other.textLayer);
      other.textLayer=undefined;
      other.imageLayer?.clear();
      other.imageLayer=undefined;
    };
    const words=depths[bitmap.mode]/16;
    // A scrollable document can be larger than the display. Keep tracking
    // the LCD buffer that contains the window chrome when both are mapped.
    const priority=(b:Bitmap)=>b.width===240&&b.height===320?2:b.width>=240&&b.height>=320?1:0;
    if((bitmap.textLayer||bitmap.imageLayer)&&bitmap.width*bitmap.height<=512*512&&bytes.length<=640*640*2&&
        (words===1||bitmap.mode===11)&&bitmap.stride===2*words*bitmap.width&&!(address&1)&&
        (!this.watched||priority(bitmap)>0&&priority(bitmap)>=priority(this.watched))){
      this.capture=undefined;
      if(this.watched)untrack(this.watched);
      this.cpu.watchWrites(address,bitmap.stride*bitmap.height);
      this.watched=bitmap;
      // ARM supplies one dirty byte per halfword. A write to either half
      // invalidates the whole EColor16MU pixel, even for an identical RGB.
      const pixels=words===2?new Uint8Array(bitmap.width*bitmap.height):undefined;
      // Both layers must observe a direct write before the shared mask
      // is consumed, regardless of which layer is consulted first.
      const writes=()=>{
        this.capture=undefined;
        const raw=this.cpu.dirtyPixels;
        if(!raw.includes(1))return;
        const dirty=pixels??raw;
        if(pixels){
          for(let i=0;i<pixels.length;i++)pixels[i]=raw[i*2]|raw[i*2+1];
          raw.fill(0);
        }
        bitmap.imageLayer?.dirty(dirty);
        return dirty;
      };
      bitmap.textLayer?.watch(writes);
      bitmap.imageLayer?.watch(()=>{
        if(bitmap.textLayer)bitmap.textLayer.snapshot();
        else writes()?.fill(0);
      });
    }else untrack(bitmap);
  }

  private beginText(client:Client,bitmap:Bitmap){
    this.capture=undefined;
    if(!bitmap.textLayer||!this.fonts?.mono.available)return;
    const bytes=this.storage(bitmap);
    this.captureRemaining-=Math.max(bytes.length,65536);
    if(this.captureRemaining<0)return;
    bitmap.textLayer.snapshot();
    if(this.background.length<bytes.length)this.background=new Uint8Array(bytes.length);
    this.background.set(bytes);
    this.capture=client;
  }

  private endText(client:Client,bitmap:Bitmap){
    if(this.capture!==client)return;
    this.capture=undefined;
    const writes=this.cpu.dirtyPixels;
    const background=this.view(bitmap,this.background);
    const glyph=this.fonts!.mono.match(this.view(bitmap),background,writes,depths[bitmap.mode]/16);
    // Unknown, clipped or mixed drawings stay on the normal dirty path.
    // For an exact glyph, retain what lay underneath, just as DrawText does.
    if(!glyph)return;
    writes.fill(0);
    bitmap.textLayer!.record(background,glyph);
  }

  private size(out:number, bitmap?:Bitmap) {
    this.cpu.range(out,8);
    this.cpu.u32(out,bitmap?.width??0);
    this.cpu.u32(out+4,bitmap?.height??0);
    return out;
  }

  private pixel(bitmap:Bitmap, out:number, point:number) {
    const x=this.cpu.u32(point), y=this.cpu.u32(point+4);
    if (x<bitmap.width && y<bitmap.height)
      this.cpu.u32(out,readColor(this.storage(bitmap),bitmap.mode,x,y*bitmap.stride));
    return 0;
  }

  // FBSBMP.CPP / BITBMP.CPP / BITBMPEX.CPP: GetScanLine wraps the
  // starting point, then clips at the row edge and descriptor capacity.
  // The TDes8 contains whole pixels, not ScanLineLength's word padding.
  private scanLine(bitmap:Bitmap,out:number,point:number,length:number,mode:number){
    const {width,height}=bitmap,bits=depths[mode];
    if(!width||!height)return 0;
    if(!bits||length<=0){this.des.setLength8(out,0);return 0;}
    if((mode===5||mode===6)&&mode!==bitmap.mode)return;
    const start=readPoint(this.cpu,point);
    const x=(start.x%width+width)%width,y=(start.y%height+height)%height;
    const count=Math.min(length,width-x,Math.floor(this.des.capacity8(out)*8/bits));
    this.charge(count);
    const size=Math.ceil(count*bits/8),src=this.storage(bitmap),row=y*bitmap.stride;
    if(size>maxBytes)throw Error('S60 扫描行超过预算');
    if(bitmap.mode===mode&&bits>=8){
      const from=row+x*bits/8;
      this.des.writeBytes(out,[src.subarray(from,from+size)]);
      return 0;
    }
    const bytes=new Uint8Array(size);
    for(let i=0;i<count;i++){
      if(bitmap.mode===mode){
        const from=(x+i)*bits,to=i*bits;
        bytes[to>>3]|=((src[row+(from>>3)]>>(from&7))&((1<<bits)-1))<<(to&7);
        continue;
      }
      const rgb=readColor(src,bitmap.mode,x+i,row);
      if(mode===1||mode===2&&bitmap.mode===3){
        // Dither origin for the four-argument overload is (0,0).
        const gray=(((rgb>>16)&255)*2+((rgb>>8)&255)*5+(rgb&255))>>3;
        if(mode===1)bytes[i>>3]|=Number(gray>=(i%2?128:64))<<(i&7);
        else bytes[i>>2]|=(i%2?Math.floor((gray>>4)/5):Math.ceil((gray>>4)/5))<<((i&3)*2);
      }else writeColor(bytes,mode,i,0,rgb);
    }
    this.des.writeBytes(out,[bytes]);
    return 0;
  }

  private charge(area:number) {
    this.drawBudget-=area;
    if (this.drawBudget<0) throw Error('S60 离屏绘制超过预算');
  }

  private surface(target:Bitmap,gc?:Context):PixelTarget {
    if(target===this.watched)this.capture=undefined;
    const bytes=this.storage(target);
    const surface:PixelTarget={
      ...this.view(target,bytes),origin:gc?.origin,
      put565:target.mode===7?(src,p,stride,x,y,w,h)=>{
        let dst=y*target.stride+x*2;
        if(stride===w*2&&target.stride===stride){
          bytes.set(src.subarray(p,p+h*stride),dst);
          return;
        }
        for(let row=0;row<h;row++,dst+=target.stride,p+=stride)
          bytes.set(src.subarray(p,p+2*w),dst);
      }:undefined,
      write:(x,y,color,text,unchanged)=>{
        if(!text)target.textLayer?.mark(x,y);
        if(!unchanged)target.imageLayer?.mark(x,y);
        writeColor(bytes,target.mode,x,y*target.stride,color);
      },
      charge:area=>this.charge(area),
    };
    const mode=gc?.drawMode;
    return !mode||mode===0x40&&depths[target.mode]<24?surface:drawModeTarget(surface,mode);
  }

  contextSource(address:number){
    const gc=this.contexts.get(address);
    const bitmap=gc&&this.devices.get(gc.device);
    if(bitmap)return this.view(bitmap);
  }

  private transfer(gc:Context,target:Bitmap,slot:number,fromContext:boolean) {
    if (target.mode===5 || target.mode===6) return;
    return transferBitmap(this.cpu,slot,this.surface(target,gc),gc.clip,address=>{
      if (!fromContext) return this.bitmapSource(address);
      return this.contextSource(address);
    });
  }

  private setPattern(gc:Context,pattern?:Bitmap) {
    if (pattern) pattern.refs++;
    if (gc.pattern) this.release(gc.pattern);
    gc.pattern=pattern;
    if (!pattern && gc.fill===2) gc.fill=0;
  }

  private paint(gc:Context,target:Bitmap,rect:Rect,stroke:boolean,fill:number,rx=0,ry=0) {
    if(target.mode===5||target.mode===6)return;
    const surface=this.surface(target,gc);
    const pen=stroke?gc.pen:undefined;
    if(fill!==2)return paintShape(surface,gc.clip,rect,pen,gc.stroke,fill?gc.brush:undefined,rx,ry);
    if(!gc.pattern)return;
    // Pattern coordinates are anchored to the brush origin. Sample the old
    // pixels when a duplicated bitmap aliases the destination.
    const bytes=this.storage(gc.pattern);
    if(gc.pattern===target)this.charge(bytes.length);
    const tile=this.view(gc.pattern,gc.pattern===target?bytes.slice():bytes);
    return paintShape(surface,gc.clip,rect,pen,gc.stroke,tiledBrush(tile,gc.origin,gc.brushX,gc.brushY),rx,ry);
  }

  // TBitmapUtil operates on the packed native pixel values, not TRgb.
  // Pixel stepping includes scanline padding except in 24-bit mode.
  bitmapUtil(n:number,a:number,b:number):number|undefined {
    const {cpu}=this;
    if(n===56||n===57){
      if(!this.clients.has(b))return;
      cpu.u32(a,b);cpu.u32(a+4,0);cpu.u32(a+8,0);
      return a;
    }
    const bitmap=this.clients.get(cpu.u32(a))?.bitmap;
    if(!bitmap?.width||!bitmap.height)return;
    const {width,height,mode,stride}=bitmap,bits=depths[mode];
    const pitch=bits===24?width:stride*8/bits;
    const wrap=(i:number,len:number)=>(i%len+len)%len;
    const begin=n===47||n===48;
    // Store the shared handle and raw cursor position in the opaque guest
    // object. End releases access but does not clear the cursor in BMPUTIL.
    if(begin)cpu.u32(a+4,bitmap.handle);
    else if(cpu.u32(a+4)!==bitmap.handle)return;
    if(n===46)return 0;
    if(begin||n===49){
      const pos=(p:number,size:number)=>{
        const v=cpu.u32(p)|0;
        return wrap(begin?Math.max(0,Math.min(v,size)):v,size);
      };
      cpu.u32(a+8,pos(b+4,height)*pitch+pos(b,width));
      return 0;
    }
    const cursor=cpu.u32(a+8);
    if(cursor>=pitch*height)throw Error('S60 位图游标越界');
    if(n>=50&&n<=53){
      const step=n&1?pitch:1;
      const next=cursor+(n<52?-step:step),length=height*pitch;
      cpu.u32(a+8,next<0?next+length:next>=length?next-length:next);
      return 0;
    }
    // Only 24-bit rows exclude padding from the pixel cursor.
    const offset=bits===24?Math.floor(cursor/pitch)*stride*8+(cursor%pitch)*bits:cursor*bits;
    const index=offset>>>3,shift=offset&7,bytes=this.storage(bitmap);
    const mask=2**bits-1;
    if(n===136){
      if(bits===16)return bytes[index]|(bytes[index+1]<<8);
      let word=0;
      for(let i=0;i<bits;i+=8)word|=bytes[index+(i>>>3)]<<i;
      return ((word>>>shift)&mask)>>>0;
    }
    const value=n===54?this.bitmapUtil(136,b,0):b;
    if(value===undefined)return;
    if(bitmap===this.watched)this.capture=undefined;
    this.charge(1);
    if(cursor%pitch<width){
      bitmap.textLayer?.mark(cursor%pitch,Math.floor(cursor/pitch));
      bitmap.imageLayer?.mark(cursor%pitch,Math.floor(cursor/pitch));
    }
    if(bits<8)bytes[index]=(bytes[index]&~(mask<<shift))|((value&mask)<<shift);
    else for(let i=0;i<bits;i+=8)bytes[index+(i>>>3)]=value>>>i;
    if(mode===11)bytes[index+3]=255;
    return 0;
  }

  call(library:string, n:number):number|undefined {
    const {cpu}=this;
    const a=cpu.reg(0), b=cpu.reg(1), c=cpu.reg(2);
    if (library==='OffscreenGc' || library==='OffscreenDevice') {
      // CFbsBitmapDevice and the screen share CGraphicsDevice's typeface store.
      if(library==='OffscreenDevice'&&this.devices.has(a)&&((n>=7&&n<=9)||n===17))
        return this.fonts?.call('CGraphicsDevice',n);
      const ordinal=(library==='OffscreenGc' ? gcMethods : deviceMethods).get(n);
      if (ordinal!==undefined) return this.deviceCall(ordinal,a,b,c);
      return;
    }
    if (library==='bitgdi.dll') return this.deviceCall(n,a,b,c);
    if (library!=='fbscli.dll') return;
    if ((n>=46&&n<=57)||n===136) return this.bitmapUtil(n,a,b);
    if (n===14) { // static ScanLineLength
      if (b>=depths.length || stride(a,b)>0x7fffffff) return;
      return stride(a,b);
    }
    if (n===31 || n===32) {
      const prior=this.clients.get(a);
      if (!prior && this.clients.size>=maxObjects) throw Error('S60 位图对象超过预算');
      cpu.fill(a,0,24);
      if (prior?.bitmap) this.release(prior.bitmap);
      this.clients.set(a,{locks:0});
      return a;
    }
    // AAPCS returns TSize and SEpocBitmapHeader via r0, with this in r1.
    const client=this.clients.get(n===117||n===131 ? b : a);
    if (!client) return;
    const bitmap=client.bitmap;
    switch (n) {
      case 15:return this.setDisplayMode(bitmap,b);
      case 25: case 34: case 35:
        this.bind(a,client);
        if (n!==25) this.clients.delete(a);
        return 0;
      case 26:return this.create(a,client,b,c);
      case 27:return this.resize(bitmap,b);
      case 30: { // Duplicate retains the same server bitmap.
        const shared=this.handles.get(b);
        if (!shared) return Err.Unknown;
        this.bind(a,client,shared);
        return 0;
      }
      case 108:{
        if(!bitmap)return 0;
        const mapped=typeof bitmap.storage==='number';
        const address=this.dataAddress(bitmap);
        if(!mapped&&client.locks===1&&bitmap===this.watched)this.beginText(client,bitmap);
        return address;
      }
      case 109:return bitmap?.mode??0;
      case 110:return bitmap?this.scanLine(bitmap,b,c,cpu.reg(3)|0,cpu.argument(4)):0;
      case 121:return bitmap?.initialMode??0;
      case 117:return this.size(a,bitmap);
      case 130:return bitmap?.handle??0;
      case 131:{ // Header describes the decoded rows, including scanline padding.
        cpu.range(a,40);
        if(bitmap)bitmapHeader(bitmap).forEach((v,i)=>cpu.u32(a+4*i,v));
        else cpu.fill(a,0,40);
        return a;
      }
      case 132:if (bitmap) return this.pixel(bitmap,b,c); return 0;
      case 225:return bitmap?.stride??0;
      // #10 is the static cleanup callback. r0 holds the CFbsBitmap*.
      case 10: case 107: case 249: case 133: case 250: {
        if (!bitmap) return;
        const depth=client.locks+((n===133 || n===250) ? 1 : -1);
        if (depth<0 || depth>32767) throw Error('S60 位图访问计数无效');
        if(bitmap===this.watched){
          if(!depth)this.endText(client,bitmap);
          else if(!client.locks)this.beginText(client,bitmap);
          else this.capture=undefined;
        }
        cpu.u16(a+14,depth);
        client.locks=depth;
        return 0;
      }
    }
  }

  private deviceCall(n:number,a:number,b:number,c:number):number|undefined {
    if (n===44 || n===45) { // CFbsBitmapDevice::NewL duplicates the handle.
      const client=this.clients.get(a);
      if (!client) return;
      if (!client.bitmap) throw Error('S60 位图设备缺少位图句柄');
      if (this.devices.size>=maxObjects) throw Error('S60 位图设备超过预算');
      const address=this.allocate(8);
      if (!address) throw Error('S60 位图设备内存不足');
      this.cpu.u32(address,this.table('OffscreenDevice'));
      if(this.fonts)this.cpu.u32(address+4,this.fonts.deviceMapTable());
      client.bitmap.refs++;
      this.devices.set(address,client.bitmap);
      return address;
    }
    const device=this.devices.get(n===167 ? b : a);
    if (device) {
      switch (n) {
        case 41:case 43:return 0;
        case 14: { // CreateContext(CFbsBitGc*&)
          this.cpu.range(b,4);
          if (this.contexts.size>=maxObjects) return Err.NoMemory;
          const address=this.allocate(8);
          if (!address) return Err.NoMemory;
          this.cpu.u32(address,this.table('OffscreenGc'));
          this.contexts.set(address,defaults(a));
          this.cpu.u32(b,address);
          return 0;
        }
        case 48: case 49:
          this.devices.delete(a);
          this.release(device);
          return 0;
        case 164:return device.mode;
        case 167:return this.size(a,device);
        case 183:return this.pixel(device,b,c);
      }
    }
    const gc=this.contexts.get(a);
    if (!gc) return;
    if (n===162 || n===163) {this.setPattern(gc);this.contexts.delete(a);return 0;}
    // SetPenStyle changes only GC state and does not access the device.
    if (n===91) {gc.stroke.setStyle(b);return 0;}
    const target=this.devices.get(gc.device);
    if (!target) return;
    const slot=transferSlots.get(n);
    if (slot!==undefined) return this.transfer(gc,target,slot,n===139 || n===140);
    switch (n) {
      case 201:return gc.device;
      case 146: {
        const font=this.fonts?.fontAt(b);
        if(!font)return;
        gc.font=font;return 0;
      }
      case 84:gc.font=undefined;return 0;
      case 199:return Number(!!gc.font);
      case 116:gc.underline=!!b;return 0;
      case 127:gc.strike=!!b;return 0;
      case 152:case 153:case 154:case 155:case 156:
        if(target.mode===5||target.mode===6)return;
        return this.text?.draw(n,gc,this.surface(target,gc),box=>this.paint(gc,target,box,false,gc.fill));
      case 90:gc.pen=this.cpu.u32(b);return 0;
      case 89:
        if(!validDrawMode(b))return;
        gc.drawMode=b;return 0;
      case 82:gc.stroke.setSize(readPenSize(this.cpu,b,target));return 0;
      case 99:gc.brush=this.cpu.u32(b);return 0;
      // MAIN.CPP only stores the style. A bitmap can be selected afterwards,
      // before RECT.CPP actually needs it to fill pixels.
      case 100:if (b>2) return;gc.fill=b;return 0;
      case 103:gc.brushX=this.cpu.u32(b)|0;gc.brushY=this.cpu.u32(b+4)|0;return 0;
      case 107: case 108: {
        const pattern=n===107 ? this.clients.get(b)?.bitmap : this.handles.get(b);
        if (!pattern?.width || !pattern.height) {
          this.setPattern(gc);
          return n===108 ? Err.Unknown : undefined;
        }
        this.setPattern(gc,pattern);
        return 0;
      }
      case 120:this.setPattern(gc);return 0;
      case 200:return Number(!!gc.pattern);
      // MAIN.CPP stores the user clip in device coordinates when set.
      case 160:gc.origin=readPoint(this.cpu,b);return 0;
      case 105:gc.clip=readRect(this.cpu,b,gc.origin);return 0;
      case 117:gc.clip=undefined;return 0;
      case 134:return this.paint(gc,target,readRect(this.cpu,b,gc.origin),false,1);
      case 135:return this.paint(gc,target,{left:0,top:0,right:target.width,bottom:target.height},false,1);
      case 136:this.setPattern(gc);this.contexts.set(a,defaults(gc.device));return 0;
      case 141:case 142:gc.stroke.move(readPoint(this.cpu,b),n===141);return 0;
      case 80:case 81:case 133:case 150:case 94:case 128:
        return drawStroke(this.cpu,this.surface(target,gc),gc.clip,gc.pen,gc.stroke,
          n===133?'point':n===150?'line':n===81?'lineTo':n===80?'lineBy':n===94?'polyline':'noEnd');
      case 86:return drawPolygon(this.cpu,this.surface(target,gc),gc.clip,gc.pen,gc.stroke,
        gc.fill,box=>this.paint(gc,target,box,false,1));
      case 85:case 98:{
        const rect=readRect(this.cpu,b,gc.origin);
        const rx=n===85?Infinity:this.cpu.u32(c)|0,ry=n===85?Infinity:this.cpu.u32(c+4)|0;
        return this.paint(gc,target,rect,true,gc.fill,rx,ry);
      }
      case 151:return this.paint(gc,target,readRect(this.cpu,b,gc.origin),true,gc.fill);
    }
  }
}
