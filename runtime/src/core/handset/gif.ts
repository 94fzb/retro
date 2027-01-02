// SPDX-License-Identifier: MIT
import {handsetImageInfo} from './image';

export interface HandsetGifFrame {rgba:Uint8ClampedArray;durationUs:number}
interface Region {left:number;top:number;width:number;height:number}
interface Control {disposal:number;transparent?:number;durationUs:number}
const interlaceRows=[0,4,2,1],interlaceSteps=[8,8,4,2];

function check(valid:unknown):asserts valid{
  if(!valid)throw Error('GIF 数据无效或截断');
}

// Read image data directly across GIF sub-block boundaries. A frame needs
// only this 12-bit dictionary and stack in addition to its returned pixels.
class GifReader {
  private pos=13;
  private readonly prefix=new Uint16Array(4096);
  private readonly suffix=new Uint8Array(4096);
  private readonly stack=new Uint8Array(4096);
  constructor(private readonly bytes:Uint8Array){}

  byte(){
    check(this.pos<this.bytes.length);
    return this.bytes[this.pos++];
  }
  word(){return this.byte()|this.byte()<<8;}
  skipBlocks(){
    for(let n=this.byte();n;n=this.byte()){
      this.pos+=n;
      check(this.pos<=this.bytes.length);
    }
  }
  palette(flags:number){
    if(!(flags&128))return;
    const colors=new Uint32Array(2<<(flags&7)),rgba=new Uint8Array(colors.buffer);
    // Canvas and palette use the same native byte order for 32-bit copies.
    for(let i=0;i<rgba.length;i+=4){
      rgba[i]=this.byte();rgba[i+1]=this.byte();rgba[i+2]=this.byte();rgba[i+3]=255;
    }
    return colors;
  }

  image(rect:Region,interlaced:boolean,colors:Uint32Array,transparent:number|undefined,
        pixels:Uint32Array,stride:number){
    const {left,top,width,height}=rect,{prefix,suffix,stack}=this;
    const min=this.byte();
    check(min>=2&&min<=8);
    const clear=1<<min,end=clear+1;
    let bits=0,packed=0,remaining=0,codeWidth=min+1,next=end+1;
    let previous=-1,first=0,x=0,y=0,pass=0,written=0;
    for(;;){
      while(bits<codeWidth){
        if(!remaining){remaining=this.byte();check(remaining);}
        packed|=this.byte()<<bits;
        bits+=8;remaining--;
      }
      const code=packed&((1<<codeWidth)-1);
      packed>>>=codeWidth;bits-=codeWidth;
      if(code===end){
        check(written===width*height);
        this.pos+=remaining;
        this.skipBlocks();
        return;
      }
      if(code===clear){
        next=end+1;codeWidth=min+1;previous=-1;
        continue;
      }
      check(code<next||code===next&&previous>=0);
      let current=code,depth=0;
      // The not-yet-inserted code denotes previous + its first symbol.
      if(current===next){stack[depth++]=first;current=previous;}
      // Each prefix refers only to an earlier code in this dictionary.
      while(current>=clear){
        stack[depth++]=suffix[current];
        current=prefix[current];
      }
      first=current;
      stack[depth++]=first;
      check(written+depth<=width*height);
      written+=depth;
      while(depth){
        const index=stack[--depth];
        if(index!==transparent){
          check(index<colors.length);
          pixels[(top+y)*stride+left+x]=colors[index];
        }
        if(++x===width){
          x=0;
          if(!interlaced)y++;
          else{
            y+=interlaceSteps[pass];
            while(y>=height&&pass<3)y=interlaceRows[++pass];
          }
        }
      }
      if(previous>=0&&next<4096){
        prefix[next]=previous;suffix[next++]=first;
        if(next===1<<codeWidth&&codeWidth<12)codeWidth++;
      }
      previous=code;
    }
  }
}

/** Decode one GIF87a/89a animation cycle into independent full-screen frames.
 * Delays are exact centiseconds converted to microseconds, including zero.
 * The byte limit counts all retained RGBA, even for tiny local updates. */
export function decodeHandsetGif(bytes:Uint8Array,maxDecodedBytes:number){
  const info=handsetImageInfo(bytes);
  check(info?.format==='gif');
  const {width,height}=info,frameBytes=4*width*height;
  if(!Number.isSafeInteger(maxDecodedBytes)||frameBytes>maxDecodedBytes||frameBytes>0x7fffffff)
    throw new RangeError('GIF 画面超过解码预算');
  const reader=new GifReader(bytes),global=reader.palette(bytes[10]);
  const background=global?.[bytes[11]]??0;
  const frames:HandsetGifFrame[]=[];
  let control:Control|undefined,base:Uint32Array|undefined,reset:(Region&{color:number})|undefined,initial=0;
  for(;;){
    const marker=reader.byte();
    if(marker===0x3b){
      check(frames.length&&!control);
      return {width,height,frames};
    }
    if(marker===0x21){
      const label=reader.byte();
      if(label===0xf9){
        check(!control&&reader.byte()===4);
        const flags=reader.byte(),disposal=(flags>>2)&7;
        const durationUs=reader.word()*10000,index=reader.byte();
        check(disposal<=3&&reader.byte()===0);
        control={durationUs,disposal,transparent:flags&1?index:undefined};
      }else{
        // Comments and application metadata (including loop count) are
        // not drawing instructions. Plain-text rendering is unsupported.
        check(label!==1);
        reader.skipBlocks();
      }
      continue;
    }
    check(marker===0x2c);
    // Also bound per-frame object overhead for pathological 1x1 animations.
    if(frames.length>=4096||(frames.length+1)*frameBytes>maxDecodedBytes)
      throw new RangeError('GIF 动画超过解码预算');
    const rect={left:reader.word(),top:reader.word(),width:reader.word(),height:reader.word()};
    check(rect.width&&rect.height&&rect.left+rect.width<=width&&rect.top+rect.height<=height);
    const flags=reader.byte(),colors=reader.palette(flags)??global;
    check(colors);
    const {disposal,transparent,durationUs}=control??{disposal:0,durationUs:0};
    control=undefined;
    const color=transparent===undefined?background:0;
    if(!frames.length)initial=color;
    const rgba=new Uint8ClampedArray(frameBytes),pixels=new Uint32Array(rgba.buffer);
    if(base)pixels.set(base);
    else if(initial)pixels.fill(initial);
    if(reset){
      for(let y=reset.top;y<reset.top+reset.height;y++){
        const start=y*width+reset.left;
        pixels.fill(reset.color,start,start+reset.width);
      }
    }
    reader.image(rect,!!(flags&64),colors,transparent,pixels,width);
    frames.push({rgba,durationUs});
    // Restore-previous keeps both the prior canvas and its pending reset,
    // so consecutive restores need no extra canvas or copy of the rectangle.
    if(disposal!==3){
      base=pixels;
      reset=disposal===2?{...rect,color}:undefined;
    }
  }
}
