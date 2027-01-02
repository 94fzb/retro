import type {Rect} from './display';

type Box=[number,number,number,number];

/** Original unscaled MBM pixels, independent of the guest's mutable FBS rows. */
export interface ImageSource {
  width:number;
  height:number;
  rgba:Uint8Array<ArrayBuffer>;
  path:string;
  index:number;
}
export interface ImageDraw {
  source:ImageSource;
  /** Source and destination [left, top, width, height] after LCD clipping. */
  src:Box;
  rect:Box;
  /** Initial MBM selection before clipping, including for copied sprites. */
  region?:Box;
  /** Row-major destination coverage, 255 for opaque and zero for native pixels. */
  mask?:Uint8Array;
}
export interface ImagePresenter {
  active(draws:readonly ImageDraw[]):boolean;
  render(ctx:OffscreenCanvasRenderingContext2D,draws:readonly ImageDraw[]):void;
}

// The pool holds only presentation data. If full, future transfers keep
// their native pixels. Several copies of a sprite share one RGBA allocation.
export class ImagePool {
  private readonly refs=new Map<ImageSource,number>();
  private remaining=24*1024*1024;

  // Original RGBA plus the initial Uint16 owner map.
  fitsOriginal(pixels:number){return pixels*6<=this.remaining;}
  reserve(bytes:number){
    if(bytes>this.remaining)return false;
    this.remaining-=bytes;
    return true;
  }
  release(bytes:number){this.remaining+=bytes;}
  retain(source:ImageSource){
    const count=this.refs.get(source)??0;
    if(!count&&!this.reserve(source.rgba.byteLength))return false;
    this.refs.set(source,count+1);
    return true;
  }
  drop(source:ImageSource){
    const count=this.refs.get(source)!;
    if(count>1)this.refs.set(source,count-1);
    else{
      this.refs.delete(source);
      this.release(source.rgba.byteLength);
    }
  }
}

interface Run extends ImageDraw {pixels:number}

// One owner per pixel. A write hides an earlier sprite even if its packed
// colour didn't change. Never infer visibility from an RGB comparison.
export class ImageLayer {
  private readonly runs=new Map<number,Run>();
  private owners?:Uint16Array;
  private serial=0;
  private area=0;
  private sync?:()=>void;
  constructor(private readonly width:number,private readonly height:number,private readonly pool:ImagePool){}

  get tracked(){return this.runs.size>0;}
  watch(sync:()=>void){this.sync=sync;}
  clear(){
    this.sync=undefined;
    for(const run of this.runs.values())this.pool.drop(run.source);
    this.runs.clear();
    this.area=0;
    if(this.owners)this.pool.release(this.owners.byteLength);
    this.owners=undefined;
  }

  private add(draw:ImageDraw){
    const size=this.width*this.height;
    const area=draw.rect[2]*draw.rect[3];
    if(this.runs.size>=256||this.area+area>size*8)return 0;
    if(!this.owners){
      if(!this.pool.reserve(size*2))return 0;
      this.owners=new Uint16Array(size);
    }
    if(!this.pool.retain(draw.source))return 0;
    do{this.serial=this.serial%65535+1;}while(this.runs.has(this.serial));
    this.runs.set(this.serial,{...draw,pixels:0});
    this.area+=area;
    return this.serial;
  }

  original(source:ImageSource){
    const box:Box=[0,0,source.width,source.height];
    const id=this.add({source,src:box,rect:box});
    if(!id)return;
    this.owners!.fill(id);
    this.runs.get(id)!.pixels=this.owners!.length;
  }

  private erase(i:number){
    const id=this.owners?.[i];
    if(!id)return;
    this.owners![i]=0;
    const run=this.runs.get(id)!;
    if(--run.pixels===0){
      this.runs.delete(id);
      this.pool.drop(run.source);
      this.area-=run.rect[2]*run.rect[3];
    }
  }
  mark(x:number,y:number){this.erase(y*this.width+x);}
  dirty(writes:Uint8Array){
    if(!this.runs.size)return;
    for(let i=writes.indexOf(1);i!==-1;i=writes.indexOf(1,i+1))this.erase(i);
  }

  // Sample the same nearest-neighbour source positions as transferBitmap.
  // Stage owner IDs until all writes finish, including overlapping CopyRect.
  transfer(target:ImageLayer,src:Rect,dst:Box,visible:Box){
    this.sync?.();
    if(!this.runs.size)return;
    const [x,y,w,h]=visible;
    if(w*h>512*512)return;
    const [dx,dy,dw,dh]=dst;
    const sw=src.right-src.left,sh=src.bottom-src.top;
    const ids=new Uint16Array(w*h),owners=this.owners!;
    const runs=target===this?new Map(this.runs):this.runs;
    const project=(run:Run):ImageDraw=>{
      const [ox,oy,ow,oh]=run.rect,[sx,sy,rw,rh]=run.src;
      const left=Math.max(x,dx+Math.ceil((ox-src.left)*dw/sw));
      const top=Math.max(y,dy+Math.ceil((oy-src.top)*dh/sh));
      const width=Math.min(x+w,dx+Math.ceil((ox+ow-src.left)*dw/sw))-left;
      const height=Math.min(y+h,dy+Math.ceil((oy+oh-src.top)*dh/sh))-top;
      return {
        source:run.source,region:run.region??[src.left,src.top,sw,sh],
        src:[sx+(src.left+(left-dx)*sw/dw-ox)*rw/ow,
             sy+(src.top+(top-dy)*sh/dh-oy)*rh/oh,width*sw/dw*rw/ow,height*sh/dh*rh/oh],
        rect:[left,top,width,height],
      };
    };
    return {
      sample:(index:number,u:number,v:number)=>{ids[index]=owners[v*this.width+u];},
      commit:()=>{
        target.sync?.();
        const copied=new Map<number,number>();
        let last=0,next=0;
        for(let i=0;i<ids.length;i++){
          const id=ids[i];
          if(!id)continue;
          if(id!==last){
            last=id;
            const prior=copied.get(id);
            if(prior===undefined){
              next=target.add(project(runs.get(id)!));
              copied.set(id,next);
            }else next=prior;
          }
          if(!next)continue;
          target.owners![(y+Math.floor(i/w))*target.width+x+i%w]=next;
          target.runs.get(next)!.pixels++;
        }
      },
    };
  }

  snapshot():ImageDraw[]{
    this.sync?.();
    const draws:ImageDraw[]=[];
    for(const [id,{source,src,rect,region,pixels}] of this.runs){
      const [x,y,w,h]=rect;
      const draw:ImageDraw={source,src,rect,region};
      if(pixels<w*h){
        const mask=new Uint8Array(w*h);
        for(let row=0;row<h;row++)for(let col=0;col<w;col++)
          if(this.owners![(y+row)*this.width+x+col]===id)mask[row*w+col]=255;
        draw.mask=mask;
      }
      draws.push(draw);
    }
    return draws;
  }
}
