import {FrameSizeProbe} from '../handset/frame-size';
import {phoneResolutions} from '../../platform/handset/settings';
import type {readMrp} from './package';
import {readSplitPak, type SplitPak} from './split-pak';

type Package = Awaited<ReturnType<typeof readMrp>>;
type ScreenMetadata = Pick<Package, 'width' | 'height' | 'files'> &
  Partial<Pick<Package, 'duplicates' | 'packageFilename'>>;
const supported = (w: number, h: number) => phoneResolutions.mrp.includes(w + 'x' + h);

export function mrpScreen(pkg: ScreenMetadata, archive?: SplitPak | null) {
  if (supported(pkg.width, pkg.height)) return {width: pkg.width, height: pkg.height, source: '包头'};
  if (archive === undefined && pkg.packageFilename && pkg.duplicates)
    archive = readSplitPak(pkg.packageFilename, pkg.files, pkg.duplicates);
  const size = archive?.formSize;
  if (size && (supported(size.width, size.height) || (size.width===220 && size.height===176))) return {...size, source: '包内界面布局'};
  const cover = pkg.files.get('cover.png');
  if (!cover || cover.length < 24) return;
  const view = new DataView(cover.buffer, cover.byteOffset, cover.byteLength);
  const png = view.getUint32(0) === 0x89504e47 && view.getUint32(4) === 0x0d0a1a0a;
  if (png && (view.getUint32(8) !== 13 || view.getUint32(12) !== 0x49484452)) return;
  // Some SDKs store a little-endian indexed bitmap under a .png name.
  const width = png ? view.getUint32(16) : view.getUint16(0, true);
  const height = png ? view.getUint32(20) : view.getUint16(2, true);
  if (!supported(width, height)) return;
  if (!png && (cover[4] > 1 || cover.length !== 7 + 2 * view.getUint16(5, true) + width * height)) return;
  return {width, height, source: 'cover.png'};
}

// Some SDKs switch from a device-sized launcher to a fixed-pitch game.
// A small dirty rectangle alone says nothing about the framebuffer pitch.
// Require three independently cleared and presented RGB565 frames. Keep the
// original allocation, and permit one return to the original device size.
export class MrpScreenProbe {
  private cleared = 0;
  private emptyUpdates = 0;
  centeredOrigin = false;
  private centered = 0;
  private bottomRight = 0;
  private innerFill = 0;
  private repeatedFill = false;
  private fillWidth = 0;
  private fillHeight = 0;

  // Only origin-aligned LCD fills can describe the whole submitted surface.
  fill(x:number,y:number,w:number,h:number){
    if(x || y || w<=0 || h<=0)return;
    if(w<this.width && h<this.height){
      this.repeatedFill=this.innerFill===w*65536+h;
      this.innerFill=w*65536+h;
    }
    if(w*h>this.fillWidth*this.fillHeight){
      this.fillWidth=w;
      this.fillHeight=h;
    }
  }
  // A device-sized clear alone is ambiguous. Require a second layout
  // signal in the submitted rectangle on each of three presentations.
  bitmap(x:number,y:number,w:number,h:number){
    // A zero-sized LCD descriptor can leave the origin at the center
    // of the screen. Only translate a full, exactly centered background
    // after repeated empty updates and a physical clear in this frame.
    if(this.emptyUpdates>=3 && this.fillWidth===this.width && this.fillHeight===this.height &&
        w===this.width && h>=this.height && supported(w,h) && 2*x===-w && 2*y===-h)
      this.centeredOrigin=true;
    if(x<0 || y<0 || w<=0 || h<=0)return;
    if(w>=64 && h>=64)this.centered=(2*x+w)*65536+2*y+h;
    if(x>0 && y>0 && x+w<this.width && y+h<this.height)
      this.bottomRight=Math.max(this.bottomRight,(x+w)*65536+y+h);
  }
  private readonly frames:FrameSizeProbe;

  constructor(readonly width:number,readonly height:number){
    this.frames=new FrameSizeProbe(width,height,(w,h)=>w<width && h<height && supported(w,h));
  }

  clear(bytes:number){this.cleared=bytes;}

  // A script may paint only once. Require its origin fill AND update
  // rectangle to agree. Script drawing continues to use the device pitch.
  scriptFrame(x:number,y:number,w:number,h:number){
    const matches=!x && !y && w===this.fillWidth && h===this.fillHeight && !this.cleared;
    this.fillWidth=this.fillHeight=this.innerFill=this.centered=this.bottomRight=this.cleared=0;
    this.repeatedFill=false;
    if(matches && this.frames.accepts(w,h))return this.frames.present(w,h,true);
  }

  present(x:number,y:number,width:number,height:number,records?:readonly {kind:string;rect:number[]}[]){
    this.centeredOrigin=false;
    this.emptyUpdates=!x && !y && !width && !height?Math.min(3,this.emptyUpdates+1):0;
    const cleared=this.cleared;
    // Some ports submit the device height but center the same square
    // surface inside the narrower game canvas on every frame.
    if(!cleared && width<this.width && height===this.height &&
        Math.floor(this.centered/65536)===width)height=this.centered%65536;
    const key=width*65536+height;
    const deviceClear=this.fillWidth===this.width && this.fillHeight===this.height;
    const layout=this.centered===key || this.bottomRight===key || (this.repeatedFill && this.innerFill===key) ||
      (deviceClear && !x && !y && width<this.width && height<this.height && this.frames.accepts(width,height) &&
        records && centeredTextPage(records,width,height,this.width,this.height));
    this.repeatedFill=false;
    const sdkFill=!cleared && ((this.fillWidth===width && this.fillHeight===height) ||
      (deviceClear && layout && width<this.width && height<this.height));
    this.centered=this.bottomRight=this.innerFill=0;
    this.fillWidth=this.fillHeight=this.cleared=0;
    if(x!==0 || y!==0 || !supported(width,height) || !this.frames.accepts(width,height) ||
        (cleared && cleared!==width*height*2)){
      this.frames.reset();
      return;
    }
    if(!cleared && !sdkFill)return this.frames.reset();
    const size=this.frames.present(width,height);
    if(size)return {...size,sdkFill,keepStride:sdkFill && deviceClear && width<this.width};
  }
}

// Some SDK prompts clear the physical display, then present a smaller
// LCD. Check the complete text row, including individually drawn glyphs.
// Reject other artwork, outlying labels and unrelated dirty updates.
function centeredTextPage(records:readonly {kind:string;rect:number[]}[],w:number,h:number,lcdW:number,lcdH:number){
  if(records.length<2 || records.length>64)return false;
  let left=w,right=0,background=false;
  for(const {kind,rect:[x,y,width,height]} of records){
    if(kind==='rect' && x===0 && y===0 && width===lcdW && height===lcdH){background=true;continue;}
    if(kind!=='text' || x+width>w+2 || y+height>h+6)return false;
    if(Math.abs(2*y+height-h)<=12){
      left=Math.min(left,x);
      right=Math.max(right,x+width);
    }
  }
  return background && right-left>=w/3 && Math.abs(left+right-w)<=4;
}

// Raw RGB565 UI strips can suggest a width, never a height. Only use
// independent strips to decide whether a first-presentation probe is worth it.
export function mrpStripWidths(files:Map<string,Uint8Array>,width:number){
  const widths=new Set<number>();
  for(const candidate of new Set(phoneResolutions.mrp.map(s=>Number(s.split('x')[0])))){
    if(candidate>=width)continue;
    const heights=new Set<number>();
    for(const [name,bytes] of files){
      if(!/\.bmp$/i.test(name))continue;
      const rows=bytes.length/(candidate*2);
      if(Number.isInteger(rows) && rows>=12 && rows<=48)heights.add(rows);
    }
    if(heights.size>=2)widths.add(candidate);
  }
  return widths;
}

export class MrpStartupScreen {
  private clears=0;
  private width=0;
  private height=0;
  constructor(private readonly widths:Set<number>,private readonly limit:number){}
  fill(x:number,y:number,w:number,h:number){
    if(x || y || w<=0 || h<=0)return;
    if(w!==this.width || h!==this.height)this.clears=0;
    this.width=w;this.height=h;
    this.clears++;
  }
  present(x:number,y:number,w:number,h:number){
    if(this.clears>=2 && !x && !y && this.width===w && this.height===h &&
        h<this.limit && this.widths.has(w) && supported(w,h))return {width:w,height:h};
  }
}
