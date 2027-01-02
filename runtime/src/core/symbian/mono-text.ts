import type {PixelSource} from './display';
import type {GlyphRun} from './text-layer';

// Some clients cache CFont::GetCharacterData and paint a single binary
// glyph between LockHeap and UnlockHeap. Keep the font and origin alongside
// the exact set of ink positions. Nothing is inferred from screen content.
interface Glyph {
  text:string;
  font:string;
  width:number;
  height:number;
  firstX:number;
  firstY:number;
  bearing:number;
  ascent:number;
}

// Positions relative to the first ink pixel, in scanline order. A stride
// twice the maximum width distinguishes an offset to the left on a later row.
const extent=64;
const position=(x:number,y:number)=>String.fromCharCode(y*2*extent+x);

export class MonoGlyphs {
  private readonly shapes=new Map<string,Glyph|null>();
  private remaining=2*1024*1024;
  get available(){return this.shapes.size>0;}

  remember(text:string,font:string,width:number,height:number,bearing:number,ascent:number,data:Uint8ClampedArray){
    if(width>extent||height>extent)return;
    let firstX=0,firstY=0,key='',left=width,right=0,bottom=0;
    for(let y=0,i=3;y<height;y++)for(let x=0;x<width;x++,i+=4){
      if(data[i]<128)continue;
      if(!key){firstX=x;firstY=y;}
      left=Math.min(left,x);right=Math.max(right,x);bottom=y;
      key+=position(x-firstX,y-firstY);
    }
    // A filled rectangle cannot be distinguished from a rule or a cursor.
    if(key.length<4||key.length===(right-left+1)*(bottom-firstY+1))return;
    const prior=this.shapes.get(key);
    if(prior!==undefined){
      // Several fonts or characters can have an identical 1-bit mask.
      if(prior&&(prior.text!==text||prior.font!==font))this.shapes.set(key,null);
      return;
    }
    const bytes=256+key.length*2;
    if(bytes>this.remaining)return;
    this.remaining-=bytes;
    this.shapes.set(key,{text,font,width,height,firstX,firstY,bearing,ascent});
  }

  match(source:PixelSource,background:PixelSource,writes:Uint8Array,words:number):Omit<GlyphRun,'background'>|undefined{
    let key='',firstX=0,firstY=0,ink=0,changed=false;
    for(let i=writes.indexOf(1);i>=0;){
      const pixel=Math.floor(i/words),x=pixel%source.width,y=Math.floor(pixel/source.width);
      const color=source.read(x,y);
      if(!key){firstX=x;firstY=y;ink=color;}
      if(Math.abs(x-firstX)>=extent||y-firstY>=extent||key.length>=extent*extent)return;
      // Integer blending against a gradient can vary the pen by a few levels.
      for(let shift=0;shift<=16;shift+=8)
        if(Math.abs((color>>>shift&255)-(ink>>>shift&255))>3)return;
      if(!changed&&color!==background.read(x,y))changed=true;
      key+=position(x-firstX,y-firstY);
      i=writes.indexOf(1,(pixel+1)*words);
    }
    if(!changed)return;
    const glyph=this.shapes.get(key);
    if(!glyph)return;
    const {width,height,text,font,bearing,ascent}=glyph;
    const left=firstX-glyph.firstX,top=firstY-glyph.firstY;
    if(left<0||top<0||left+width>source.width||top+height>source.height)return;
    return {kind:'text',mono:true,text,font,baseline:'alphabetic',x:left-bearing,y:top+ascent,
      color:'#'+(ink&0xffffff).toString(16).padStart(6,'0'),rect:[left,top,width,height]};
  }
}
