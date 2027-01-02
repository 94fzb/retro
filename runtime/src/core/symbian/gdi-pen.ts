import type {PenSize,Point,Rect} from './display';

// BitGDI MAIN.CPP, CFbsBitGc::SetPenStyle. The least significant bit
// comes first. DotDash and DotDotDash differ from the examples in GDI.H.
const patterns=[
  {mask:0,length:1},   // ENullPen
  {mask:1,length:1},   // ESolidPen
  {mask:1,length:4},   // EDottedPen
  {mask:7,length:6},   // EDashedPen
  {mask:113,length:10},
  {mask:1809,length:14},
];

/** The dash position belongs to a single graphics context, not its bitmap. */
export class GdiPen {
  // CFbsBitGc keeps the last line end in logical coordinates, before
  // clipping or adding the graphics context's current origin.
  position:Point={x:0,y:0};
  move(p:Point,relative:boolean){
    const {x,y}=this.position;
    return this.position=relative?{x:(x+p.x)|0,y:(y+p.y)|0}:p;
  }
  private pattern=patterns[1];
  private phase=0;
  private scale=1;
  size:PenSize={width:1,height:1};
  get enabled(){return !!this.pattern.mask;}
  get patterned(){return this.pattern.length>1;}

  setStyle(style:number){
    this.pattern=patterns[style]??patterns[1];
    this.phase=0;
  }
  setSize(size:PenSize){
    this.size=size;
    this.scale=Math.max(1,size.width,size.height);
    this.phase=0;
  }
  ink(step:number){
    return !!(this.pattern.mask&(1<<(Math.floor(step/this.scale)%this.pattern.length)));
  }
  // Advance in constant time even when a line starts far outside the clip.
  segment(length:number){
    const start=this.phase;
    this.phase=(start+length)%(this.pattern.length*this.scale);
    return start;
  }

  // RECT.CPP restarts a thin outline clockwise at the top left and
  // counts corners only once. Wide rectangles use solid filled strips.
  rectangle({left,top,right,bottom}:Rect){
    const w=right-left,h=bottom-top;
    this.phase=0;
    this.segment(w===1||h===1?w*h:2*(w+h)-4);
    return (x:number,y:number)=>{
      if(y===top)return this.ink(x-left);
      if(y===bottom-1)return this.ink(w+(w>1?h-2:0)+right-1-x);
      if(x===right-1&&w>1)return this.ink(w+y-top-1);
      return this.ink(2*w+(w>1?h-2:0)+bottom-2-y);
    };
  }

  // ELLIPSE.CPP and ROUNDREC.CPP mirror four quadrants without advancing
  // the line phase. Estimate the major-axis step on the existing raster
  // outline from the tangent switch, independent of clipping or radius.
  curve({left,top,right,bottom}:Rect,rx:number,ry:number){
    const width=right-left,height=bottom-top;
    const dx=Math.min(2*rx,width),dy=Math.min(2*ry,height);
    const spanX=width-dx,spanY=height-dy;
    const a=Math.floor((dx-1)/2),b=Math.floor((dy-1)/2);
    const length=Math.round(Math.hypot(a,b)),offset=this.scale>>1;
    return (x:number,y:number)=>{
      const u=a-Math.min(x-left,right-1-x),v=b-Math.min(y-top,bottom-1-y);
      if(u<0)return this.ink(offset+x-left-a-1);
      if(v<0)return this.ink(offset+spanX+length+y-top-b);
      if(!spanX&&!spanY&&this.scale===1&&v===0&&height%2)return true;
      const step=b*b*u<=a*a*v?u:length-v;
      return this.ink(offset+spanX+Math.max(0,step));
    };
  }
}
