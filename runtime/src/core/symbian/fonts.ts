import {browserFontFamily,canvasFont,createTextCanvas,drawHandsetText,monoFontFamily} from '../handset/font';
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import {MonoGlyphs} from './mono-text';

// GDI.H, FONT.CPP, GDI2U.def. 6120c profile: 400 px across a 2" diagonal.
// TFontSpec = TBufC<24>, typeface flags, twip height and TFontStyle.
const specBytes=72;
const pixels=(twips:number)=>Math.round((twips|0)*200/1440);
export {pixels as pixelsFromTwips};
const twips=(pixels:number)=>Math.round((pixels|0)*1440/200);
const scalar=(code:number)=>code<=0x10ffff&&(code<0xd800||code>0xdfff);

// FBSCLI2U.DEF. Direct CFbsFont exports share the same EABI and browser
// font handles as CFont. FontSpecInTwips has a hidden result pointer in r0.
const fbsToGdi=new Map([
  [171,310],[173,311],[174,312],[176,225],[177,313],[180,315],[183,317],[186,319],[187,320],
]);

// GDI/FontArabic.cpp: CharactersJoin takes *visual* left and right.
// Unicode letters with contextual forms in Arabic Presentation Forms A/B.
// The right character needs an initial form, the left a final form.
const dual=/[\u0626\u0628\u062a-\u062e\u0633-\u063a\u0641-\u0647\u0649\u064a\u0679-\u067b\u067e-\u0680\u0683\u0684\u0686\u0687\u06a4\u06a6\u06a9\u06ad\u06af\u06b1\u06b3\u06bb\u06be\u06c1\u06cc\u06d0]/;
const finalOnly=/[\u0622-\u0625\u0627\u0629\u062f-\u0632\u0648\u0671\u0688\u068c-\u068e\u0691\u0698\u06ba\u06c0\u06c5-\u06c9\u06cb\u06d2\u06d3]/;
function charactersJoin(left:number,right:number){
  const fixedLeft=left===0x640||left===0x200d,fixedRight=right===0x640||right===0x200d;
  if(!fixedLeft){
    if(left<0x621||left>0x6d3)return false;
    const letter=String.fromCharCode(left);
    if(!dual.test(letter)&&!finalOnly.test(letter))return false;
  }
  if(fixedRight)return !fixedLeft;
  return right>=0x621&&right<=0x6d3&&dual.test(String.fromCharCode(right));
}

export interface ScreenFont {readonly height:number;readonly css:string}

// Monochrome Symbian glyphs use an LSB-first bitstream. A 1 bit and a
// four-bit count introduce up to 15 literal scanlines, without row padding.
function monoGlyph(data:Uint8ClampedArray,width:number,height:number){
  const bytes=new Uint8Array(Math.ceil((width*height+5*Math.ceil(height/15))/8)+1);
  let pos=0;
  for(let y=0;y<height;y++){
    if(y%15===0){
      const tag=1|(Math.min(15,height-y)<<1),offset=pos>>>3;
      bytes[offset]|=tag<<(pos&7);
      bytes[offset+1]=tag>>>(8-(pos&7));
      pos+=5;
    }
    for(let x=0;x<width;x++,pos++){
      if(data[4*(y*width+x)+3]>=128)bytes[pos>>>3]|=1<<(pos&7);
    }
  }
  return bytes;
}

const glyphBudget=16*1024*1024;
// Layout caches can hold every weight and posture for a range of sizes
// simultaneously. Bound live CFont handles separately from glyph pixels.
const maxClientFonts=256;
const maxCachedTwips=32; // GDI.H KMaxFontCacheEntries
export class ScreenFonts{
  readonly mono=new MonoGlyphs();
  private readonly fonts=new Map<number,ScreenFont>();
  private readonly systemFonts=new Map<number,number>();
  private readonly twipsFonts=new Map<string,number>();
  private readonly clients=new Map<number,{key?:string;refs:number}>();
  private holds=0;
  private table=0;
  private ctx?:OffscreenCanvasRenderingContext2D|null;
  private glyphContext?:OffscreenCanvasRenderingContext2D|null;
  private readonly glyphs=new Map<number,{ptr:number;capacity:number}>();
  private remaining=glyphBudget;
  private zoomTable=0;
  private mapTable=0;
  deviceMapTable(){
    if(!this.mapTable){
      this.mapTable=this.allocate(40);
      for(let i=0;i<10;i++)this.cpu.u32(this.mapTable+4*i,this.virtual('MGraphicsDeviceMap',i));
    }
    return this.mapTable;
  }
  nextSlice(){this.remaining=glyphBudget;}
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly allocate:(n:number)=>number,private readonly free:(ptr:number)=>void,
    private readonly virtual:S60Link['virtual']){}

  fromSpec(spec:number,inPixels=false){
    const {cpu}=this;
    cpu.range(spec,specBytes);
    const height=inPixels?cpu.u32(spec+56)|0:pixels(cpu.u32(spec+56));
    if(height<=0||height>512||cpu.u32(spec)>24)return -6;
    if(this.holds>=maxClientFonts)return -4;
    // CFbsTypefaceStore::GetNearestFontInTwipsAndCreateFont (TFSTORE.CPP)
    // matches the requested spec, before rounding. Controls can share a
    // CFont after the temporary client that requested it has released it.
    // CFontCache::Search promotes a hit. The cache owns a separate
    // reference even after the last client calls ReleaseFont.
    let key:string|undefined;
    if(!inPixels){
      key=String.fromCharCode(...cpu.read(spec,4+cpu.u32(spec)*2),...cpu.read(spec+52,20));
      const ptr=this.twipsFonts.get(key);
      if(ptr!==undefined){
        this.twipsFonts.delete(key);
        this.twipsFonts.set(key,ptr);
        this.clients.get(ptr)!.refs++;
        this.holds++;
        return ptr;
      }
    }
    const font=this.createFont(height,spec);
    this.clients.set(font,{key,refs:1});
    if(key!==undefined){
      this.twipsFonts.set(key,font);
      if(this.twipsFonts.size>maxCachedTwips){
        const oldest=this.twipsFonts.entries().next().value!;
        this.twipsFonts.delete(oldest[0]);
        const client=this.clients.get(oldest[1])!;
        client.key=undefined;
        if(!client.refs)this.destroyFont(oldest[1]);
      }
    }
    this.holds++;
    return font;
  }
  private destroyFont(ptr:number){
    this.clients.delete(ptr);
    this.fonts.delete(ptr);
    this.releaseGlyph(ptr);
    this.free(ptr);
  }
  private releaseGlyph(ptr:number){
    const buffer=this.glyphs.get(ptr);
    if(buffer){this.free(buffer.ptr);this.glyphs.delete(ptr);}
  }
  private nearest(out:number,spec:number,inPixels=false){
    this.cpu.range(out,4);
    const font=this.fromSpec(spec,inPixels);
    if(font<0){
      // The twips lookup writes a null cache miss before asking FBS to
      // match an invalid spec. Never leave a stray stack value to release.
      if(!inPixels&&font===-6)this.cpu.u32(out,0);
      return font;
    }
    this.cpu.u32(out,font);
    return 0;
  }

  // AknFontAccess::DoGetFont (aknfontaccess.cpp). TFontStyle is passed by
  // value in r1-r3. Only weight and posture affect the requested face.
  avkonFont(ordinal:number){
    const {cpu}=this;
    const height=pixels(cpu.argument(4)),family=cpu.argument(5);
    if(height<1||height>512||this.holds>=maxClientFonts)return 0;
    let name='';
    if(ordinal&1){
      const {ptr,length}=this.des.source(family,2);
      name=this.des.readKey(ptr,2,false,Math.min(length,24));
    }else name=['','SansSerif','Serif','Monospace'][family]??'';
    // Never put a guest-supplied face name into CSS or enumerate host fonts.
    const index=['','sansserif','serif','monospace'].indexOf(name.toLowerCase().replace(/ /g,''));
    if(index<0&&ordinal>=4072)return 0; // GetFont requires an exact match.
    const face=index===2?'Serif':index===3?'Monospace':'Sans Serif';
    const font=this.createFont(height,undefined,cpu.reg(1)&3,
      index===2?'serif':index===3?monoFontFamily:browserFontFamily);
    this.clients.set(font,{refs:1});
    this.holds++;
    cpu.u32(font+4,face.length);
    for(let i=0;i<face.length;i++)cpu.u16(font+8+i*2,face.charCodeAt(i));
    cpu.u32(font+56,index===3?0:index===2?3:1);
    return font;
  }

  private createFont(height:number,spec?:number,flags=0,family=browserFontFamily){
    const {cpu}=this;
    if(!this.table){
      this.table=this.allocate(80);
      for(let i=0;i<20;i++)cpu.u32(this.table+4*i,this.virtual('CFont',i));
    }
    const font=this.allocate(4+specBytes);
    cpu.u32(font,this.table);
    if(spec===undefined){
      cpu.fill(font+4,0,specBytes);
      cpu.u32(font+64,flags);
    }else cpu.write(font+4,cpu.read(spec,specBytes));
    cpu.u32(font+4+56,twips(height));
    const bits=cpu.u32(font+64),style=((bits&1)<<1)|((bits&2)>>1);
    this.fonts.set(font,{height,css:canvasFont(height,family,style)});
    return font;
  }

  // UseFont duplicates the font. A context may keep the immutable browser
  // face after ReleaseFont frees the original guest CFont object.
  fontAt(address:number){return this.fonts.get(address);}

  systemFont(height:number,style=0){
    const key=height+style*1024;
    const existing=this.systemFonts.get(key);
    if(existing)return existing;
    if(!Number.isInteger(height)||height<1||height>512||this.systemFonts.size>=64)
      throw Error('S60 系统字体不可用');
    const ptr=this.createFont(height,undefined,((style&1)<<1)|((style&2)>>1));
    this.systemFonts.set(key,ptr);
    return ptr;
  }

  // GULFONT.H, GULFONT.CPP. TLogicalFont stores the zoom by value.
  logicalFont(n:number){
    const {cpu}=this,ptr=cpu.reg(0),kind=(n-49)%4;
    const uid=kind<=1?cpu.reg(1):0;
    const category=kind===1?cpu.reg(2):kind===2?cpu.reg(1):0;
    const style=kind===1?cpu.reg(3):kind===2?cpu.reg(2):0;
    const source=kind===1?cpu.argument(4):kind===2?cpu.reg(3):0;
    cpu.range(ptr,24);
    const zoom=source?cpu.u32(source+4):1000,map=source?cpu.u32(source+8):0;
    cpu.u32(ptr,uid);cpu.u32(ptr+4,category);cpu.u32(ptr+8,style);
    this.initZoom(ptr+12,zoom,map);
    return ptr;
  }

  private initZoom(a:number,scale:number,device:number){
    const {cpu}=this;
    cpu.range(a,12);
    if(!this.zoomTable){
      this.zoomTable=this.allocate(40);
      [38,37,193,191,192,190,33,290,289,31].forEach((ordinal,i)=>
        cpu.u32(this.zoomTable+4*i,this.virtual('gdi.dll',ordinal)));
    }
    cpu.u32(a,this.zoomTable);cpu.u32(a+4,scale);cpu.u32(a+8,device);
    return a;
  }

  readText(address:number){
    if((this.cpu.u32(address)&0x0fffffff)>8192)throw Error('S60 字体测量长度超限');
    return this.des.read16(address);
  }

  // AknTextUtils::WrapToStringAndClipL appends LF after every row,
  // including the final one. Limit work to the supplied line widths.
  wrapAndClip(input:number,widths:{data:number;count:number},face:number,out:number){
    const {cpu,des}=this,font=this.fontAt(face);
    if(!font||!widths.count||widths.count>1024)return;
    const capacity=cpu.u32(out+4);
    if(des.source(input,2).length>capacity)return -9;
    const text=this.readText(input).replace(/\r\n?|\u2028|\u2029/g,'\n');
    const chars=Array.from(text),advances=new Map<string,number>();
    const width=(ch:string)=>{
      let w=advances.get(ch);
      if(w===undefined){
        w=this.measure(font,ch).width;
        advances.set(ch,w);
      }
      return w;
    };
    let pos=0,result='';
    for(let i=0;i<widths.count&&pos<chars.length;i++){
      const max=cpu.u32(widths.data+4*i)|0;
      if(max<=0)return;
      const start=pos;
      let used=0,space=-1;
      while(pos<chars.length&&chars[pos]!=='\n'){
        const w=width(chars[pos]);
        if(used+w>max)break;
        used+=w;
        if(chars[pos]===' ')space=pos;
        pos++;
      }
      const hard=chars[pos]==='\n';
      const clipped=i+1===widths.count&&pos+Number(hard)<chars.length;
      if(clipped){
        while(pos>start&&used+width('…')>max)used-=width(chars[--pos]);
      }else if(!hard&&pos<chars.length&&space>start&&chars[pos]!==' ')pos=space;
      result+=chars.slice(start,pos).join('');
      if(clipped&&width('…')<=max)result+='…';
      result+='\n';
      if(result.length>capacity)return -9;
      if(hard)pos++;
      else if(pos===start&&!clipped)return;
      else while(chars[pos]===' ')pos++;
    }
    des.write16(out,result);
    return 0;
  }

  measure(font:ScreenFont,text:string):Partial<TextMetrics>&{width:number}{
    if(this.ctx===undefined)this.ctx=typeof OffscreenCanvas==='undefined'?null:
      createTextCanvas(1,1,'zh-CN').getContext('2d');
    if(this.ctx){
      this.ctx.font=font.css;
      this.ctx.textAlign='left';
      this.ctx.textBaseline='alphabetic';
      return this.ctx.measureText(text);
    }
    // Command-line diagnostics have no browser font service.
    let width=0;
    for(const char of text)width+=char.charCodeAt(0)<128?font.height/2:font.height;
    return {width};
  }

  // OPENFONT.H TOpenFontCharMetrics is ten 16-bit fields, including
  // signed bearings. In the base CFont implementation (GDI/FONT.CPP)
  // only metrics are available. A rasterizing device can also return a
  // borrowed bitmap, valid until the next lookup on this font.
  private characterData(font:ScreenFont,base:boolean){
    const {cpu}=this,ptr=cpu.reg(0),code=cpu.reg(1);
    const metrics=cpu.reg(2),bitmap=cpu.reg(3),size=cpu.argument(4);
    cpu.range(metrics,20);cpu.range(bitmap,4);cpu.range(size,8);
    cpu.u32(bitmap,0);cpu.fill(size,0,8);
    if(!scalar(code))return 0;
    const char=String.fromCodePoint(code),bounds=this.measure(font,char);
    const advance=Math.round(bounds.width);
    const write=(w:number,h:number,x:number,y:number,type:number)=>{
      [w,h,x,y,advance,0,0,font.height,type,0].forEach((v,i)=>cpu.u16(metrics+2*i,v));
    };
    const type=cpu.u32(ptr+64)>>>16; // TFontStyle::BitmapType()
    if(!base&&this.ctx&&type<=2){
      const x=-Math.ceil(bounds.actualBoundingBoxLeft??0);
      const y=Math.ceil(bounds.actualBoundingBoxAscent??font.height);
      const w=Math.max(0,Math.ceil(bounds.actualBoundingBoxRight??advance)-x);
      const h=Math.max(0,Math.ceil(bounds.actualBoundingBoxDescent??0)+y);
      if(w>2048||h>2048||w*h>this.remaining)throw Error('S60 字形绘制超过预算');
      this.remaining-=w*h;
      if(!w||!h){
        write(0,0,0,0,type||2);
        return 2;
      }
      if(!this.glyphContext||this.glyphContext.canvas.width<w||this.glyphContext.canvas.height<h)
        this.glyphContext=createTextCanvas(w,h,'zh-CN',{willReadFrequently:true}).getContext('2d');
      const ctx=this.glyphContext;
      if(ctx){
        ctx.clearRect(0,0,w,h);
        ctx.font=font.css;
        drawHandsetText(ctx,char,-x,y,'alphabetic');
        const {data}=ctx.getImageData(0,0,w,h);
        const bytes=type===1?monoGlyph(data,w,h):new Uint8Array(w*h);
        if(type===1)this.mono.remember(char,font.css,w,h,x,y,data);
        else for(let i=0;i<bytes.length;i++)bytes[i]=data[i*4+3];
        let buffer=this.glyphs.get(ptr);
        if(!buffer||buffer.capacity<bytes.length){
          const capacity=2**Math.ceil(Math.log2(bytes.length));
          const address=this.allocate(capacity);
          if(buffer)this.free(buffer.ptr);
          this.glyphs.set(ptr,buffer={ptr:address,capacity});
        }
        cpu.write(buffer.ptr,bytes);
        cpu.u32(bitmap,buffer.ptr);cpu.u32(size,w);cpu.u32(size+4,h);
        write(w,h,x,y,type||2);
        return 2; // EAllCharacterData
      }
    }
    write(advance,font.height,0,Math.round(font.height*0.8),0);
    return 1; // ECharacterWidthOnly
  }

  call(library:string,n:number):number|undefined{
    const {cpu,des}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='fbscli.dll'){
      const alias=fbsToGdi.get(n);
      if(alias!==undefined)return this.call('gdi.dll',alias);
      const font=this.fonts.get(a);
      if(!font)return;
      // FBSFONT.CPP: font metrics are also available on bitmap fonts.
      // Screen glyphs come from our own rasterizer, not a Symbian OpenFont plug-in.
      if(n===168||n===170)return 0;
      // Browser fallback does not expose individual font cmap tables.
      // Advertise assigned Unicode characters, excluding control codes.
      if(n===169)return Number(scalar(b)&&!/[\p{Cc}\p{Cn}]/u.test(String.fromCodePoint(b)));
      if(n===178||n===181||n===222){
        // CFbsFont takes the larger of advance and ink bounds. RawTextWidth
        // returns only the advance. Measure the whole shaped UTF-16 string.
        const metrics=this.measure(font,this.readText(b));
        const ink=(metrics.actualBoundingBoxLeft??0)+(metrics.actualBoundingBoxRight??0);
        return Math.round(n===181?metrics.width:Math.max(metrics.width,ink));
      }
      if(n===182)return 0; // No superscript/subscript shift on screen faces.
      if(n===172){
        const height=font.height,ascent=Math.round(height*0.8),descent=height-ascent;
        cpu.range(b,16);
        [height,ascent,descent,ascent,descent,height,0,0].forEach((v,i)=>cpu.u16(b+2*i,v));
        return 1;
      }
      return;
    }
    if(library==='CGraphicsDevice'){
      // GDI.H: one proportional browser face. Advertise the same scalable
      // 1..512 px range as GetNearestFont, without probing host fonts.
      if(n===7)return 1;
      if(n===8&&c===0){
        const name='Sans Serif';
        cpu.range(b,72);
        cpu.u32(b,name.length);
        for(let i=0;i<name.length;i++)cpu.u16(b+4+i*2,name.charCodeAt(i));
        cpu.u32(b+52,1);
        cpu.u32(b+56,512);cpu.u32(b+60,twips(1));cpu.u32(b+64,twips(512));
        cpu.u32(b+68,1);
        return 0;
      }
      if(n===9&&b===0&&c<512)return twips(c+1);
      if(n===17)return this.nearest(b,c,true);
      return;
    }
    if(library==='MGraphicsDeviceMap'){
      if(n===2||n===3)return pixels(b);
      if(n===4||n===5)return twips(b);
      if(n===6||n===7)return this.nearest(b,c);
      // Replacing a cached font can release a null initial pointer.
      if(n===9&&!b)return 0;
      if(n===9){
        const client=this.clients.get(b);
        if(!client?.refs)return;
        this.holds--;
        if(--client.refs===0){
          // Cache only the small face, not its last rasterized glyph.
          if(client.key===undefined)this.destroyFont(b);
          else this.releaseGlyph(b);
        }
        return 0;
      }
      return;
    }
    if(library==='CFont'){
      const ordinal=({3:318,4:311,5:310,6:224,7:313,8:314,10:319,11:320,12:315,13:317,14:312,15:225} as Record<number,number>)[n];
      if(ordinal===undefined)return;
      n=ordinal;
    }
    else if(library!=='gdi.dll')return;
    // sgdi/BidiText.cpp, TBidiText::ScriptDirectionality(TLanguage).
    // Only Arabic, Farsi, Hebrew and Urdu select ERightToLeft.
    if(n===164)return Number(a===37||a===50||a===57||a===94);
    // sgdi/ZOOMFAC.CPP. The default map is unbound. Do not assume the
    // device's DPI for virtual conversions through a guest-supplied map.
    if(n===35||n===36)return this.initZoom(a,1000,0);
    if(n===32){cpu.u32(a+4,b);return 0;}
    if(n===189)return cpu.u32(a+4);
    if(n===37){this.free(a);return 0;}
    if(n===38||n===39)return a;
    if(n>=203&&n<=206){
      // MGraphicsDeviceMap returns TPoint / TRect through the hidden r0.
      const words=n%2?4:2,convert=n<205?twips:pixels;
      cpu.range(a,4*words);cpu.range(c,4*words);
      const values=Array.from({length:words},(_,i)=>convert(cpu.u32(c+i*4)));
      values.forEach((v,i)=>cpu.u32(a+i*4,v));
      return a;
    }
    if(n===250){
      if(cpu.u32(a)>24||cpu.u32(b)>24)return;
      if(des.read16(a)!==des.read16(b))return 0;
      for(let offset=52;offset<specBytes;offset+=4)
        if(cpu.u32(a+offset)!==cpu.u32(b+offset))return 0;
      return 1;
    }
    if(n>=169&&n<=172){
      const name=n&1?des.read16(b):'';
      if(name.length>24)throw Error('S60 字体名称过长');
      cpu.fill(a,0,specBytes);cpu.u32(a,name.length);
      for(let i=0;i<name.length;i++)cpu.u16(a+4+i*2,name.charCodeAt(i));
      if(n&1)cpu.u32(a+56,c);
      return a;
    }
    if(n===178||n===179||n===182){ // TTypeface attributes, GDI.H
      const mask=n===178?2:n===179?4:1;
      const flags=cpu.u32(a+52);
      cpu.u32(a+52,b?flags|mask:flags&~mask);
      return 0;
    }
    if(n===181){cpu.u32(a+52,b);return 0;}
    if(n===255)return cpu.u32(a+52);
    if(n>=257&&n<=259)return Number(!!(cpu.u32(a+52)&(1<<(n-257))));
    if(n===183||n===184){ // TTypeface: empty TBufC<24> and no attributes.
      cpu.range(a,56);
      cpu.u32(a,0);cpu.u32(a+52,0);
      return a;
    }
    if(n>=16&&n<=19){
      cpu.fill(a,0,12);
      if(!(n&1))cpu.u32(a,(b&1)|((c&1)<<1)|((cpu.reg(3)&3)<<2));
      return a;
    }
    if(n===15){cpu.u32(a,(cpu.u32(a)&~12)|((b&3)<<2));return 0;}
    // FONT.CPP: the middle 12 bits hold the requested font effects. Preserve
    // them in TFontSpec even when the browser lacks the raster effect.
    if(n===325)return a&b;
    if(n===326||n===327){
      const ptr=n===326?c:a,mask=n===326?a:b,on=n===326?b:c;
      cpu.u32(ptr,on?cpu.u32(ptr)|mask:cpu.u32(ptr)&~mask);
      return 0;
    }
    if(n===328){cpu.u32(a,(cpu.u32(a)&~0xfff0)|(b&0xfff0));return 0;}
    if(n===329)return cpu.u32(a)&b;
    if(n===330)return cpu.u32(a)&0xfff0;
    if(n===337)return Number(cpu.u32(a)===cpu.u32(b));
    if(n===186)return (cpu.u32(a)>>>1)&1; // TFontStyle::StrokeWeight
    if(n===187)return (cpu.u32(a)>>>2)&3; // TFontStyle::PrintPosition
    if(n===188)return cpu.u32(a)&1; // TFontStyle::Posture
    if(n===12||n===14){
      const bit=n===12?1:2;
      cpu.u32(a,b?cpu.u32(a)|bit:cpu.u32(a)&~bit);
      return 0;
    }
    if(n===134)return Number(charactersJoin(a,b));
    const font=this.fonts.get(n===312?b:a);
    if(!font)return;
    const {height}=font;
    switch(n){
      case 135: // CFont::DoExtendedFunction fallback for screen fonts.
        switch(b){
          case 0x1020498e:case 0x10204b10:return Math.round(height*0.8);
          case 0x10204b11:case 0x10205afc:return height-Math.round(height*0.8);
          case 0x10204b12:return Math.round(height*1.2);
          default:return -1;
        }
      case 318:return 0x1000003e; // FBS.H: KCFbsFontUid for screen fonts
      case 311:case 315:case 317:return height;
      case 310:return Math.round(height*0.8);
      case 224:case 321:return height-Math.round(height*0.8);
      case 225:case 323:return this.characterData(font,n===323);
      case 226:return Math.round(this.measure(font,'0').width);
      case 312:cpu.write(a,cpu.read(b+4,specBytes));return a;
      case 313:return scalar(b)?Math.round(this.measure(font,String.fromCodePoint(b)).width):0;
      case 314:return Math.round(this.measure(font,this.readText(b)).width);
      case 223:case 319:case 320:{
        // Count UTF-16 units that fit, measuring whole prefixes so shaping
        // and kerning agree with TextWidthInPixels. Never split a pair.
        const value=this.readText(b);
        let start=0,endIndex=value.length,width=n===223?0x7fffffff:c|0;
        if(n===223&&c){
          cpu.range(c,36);
          // Horizontal text. No vertical layout, RTL pen or justification.
          if(cpu.u16(c+8)||cpu.u16(c+10)&2||cpu.u32(c+24)||cpu.u32(c+32))return;
          start=cpu.u32(c);endIndex=Math.min(endIndex,cpu.u32(c+4));
          if(start>value.length)return;
          width=Math.min(cpu.u32(c+12)|0,cpu.u32(c+16)|0);
          if(endIndex<value.length&&value.codePointAt(endIndex-1)!>0xffff)endIndex--;
        }
        const text=value.slice(start,endIndex);
        let left=0,right=text.length,used=0;
        while(left<right){
          let end=(left+right+1)>>>1;
          if(end<right&&text.codePointAt(end-1)!>0xffff)end++;
          const pixels=Math.round(this.measure(font,text.slice(0,end)).width);
          if(pixels<=width){left=end;used=pixels;}
          else right=end-(end>1&&text.codePointAt(end-2)!>0xffff?2:1);
        }
        const out=cpu.reg(3);
        if(n===223){
          if(out){
            cpu.fill(out,0,40);
            cpu.u32(out,start+left);
            if(left){
              const accepted=text.slice(0,left),glyphs=Array.from(accepted);
              const m=this.measure(font,accepted);
              const ascent=Math.round(m.actualBoundingBoxAscent??height*0.8);
              const descent=Math.round(m.actualBoundingBoxDescent??height-ascent);
              let maxWidth=0,spaces=0;
              for(const glyph of new Set(glyphs))maxWidth=Math.max(maxWidth,this.measure(font,glyph).width);
              for(const glyph of glyphs)if(glyph===' ')spaces++;
              [glyphs.length,glyphs.length,spaces,-(m.actualBoundingBoxLeft??0),-ascent,
                m.actualBoundingBoxRight??used,descent,maxWidth,ascent+descent]
                .forEach((v,i)=>cpu.u32(out+4+i*4,Math.round(v)));
            }
          }
          return used;
        }
        if(n===320)cpu.u32(out,width-used);
        return left;
      }
    }
  }
}
