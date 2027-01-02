import type {ArmCpu} from '../handset/arm';
import {intersectRects,readPoint,readRect,type Rect} from './display';

// e32std.h, us_regn.cpp: TRegionFix holds the list inline after TRegion,
// RRegionBuf after RRegion. A nonnegative capacity means a heap list.
const inline=0x40000000,limit=4096;
const valid=(r:Rect)=>r.left<r.right&&r.top<r.bottom;
function subtract(rect:Rect,cut:Rect){
  const overlap=intersectRects(rect,cut);
  if(!valid(overlap))return [rect];
  const {top,bottom,left,right}=overlap;
  return [{...rect,bottom:top},{...rect,top:bottom},
    {left:rect.left,right:left,top,bottom},{left:right,right:rect.right,top,bottom}].filter(valid);
}

export class Regions {
  private remaining=4*1024*1024;
  constructor(private readonly cpu:ArmCpu,private readonly alloc:(size:number)=>number,
    private readonly free:(p:number)=>void){}
  private list(address:number){
    const {cpu}=this,capacity=cpu.u32(address+8)|0,count=cpu.u32(address);
    const ptr=capacity<0?address+(capacity&inline?12:20):cpu.u32(address+16);
    const size=capacity<0?-(capacity|inline):capacity;
    if(count>limit||count>size)throw Error('S60 区域矩形数量无效');
    if(count)cpu.range(ptr,count*16);
    return {count,ptr,capacity,size};
  }
  private read(address:number){
    const {ptr,count}=this.list(address);
    this.remaining-=count;
    if(this.remaining<0)throw Error('S60 区域计算超过预算');
    return Array.from({length:count},(_,i)=>readRect(this.cpu,ptr+16*i));
  }
  private write(ptr:number,r:Rect){
    const {cpu}=this;
    cpu.u32(ptr,r.left);cpu.u32(ptr+4,r.top);cpu.u32(ptr+8,r.right);cpu.u32(ptr+12,r.bottom);
  }
  private clear(a:number,error=false){
    const {cpu}=this;
    if((cpu.u32(a+8)|0)>=0){
      const ptr=cpu.u32(a+16);
      if(ptr)this.free(ptr);
      cpu.u32(a+16,0);cpu.u32(a+8,0);
    }
    cpu.u32(a,0);cpu.u32(a+4,Number(error));
    return 0;
  }
  private replace(a:number,rects:Rect[]){
    const {cpu}=this,info=this.list(a);
    let ptr=info.ptr;
    if(rects.length>limit)return this.clear(a,true);
    if(rects.length>info.size){
      if(info.capacity<0&&(info.capacity&inline))return this.clear(a,true);
      const grain=Math.max(1,Math.min(256,cpu.u32(a+12)));
      const size=Math.ceil(rects.length/grain)*grain;
      ptr=this.alloc(16*size);
      if(!ptr)return this.clear(a,true);
      if(info.capacity>=0&&info.ptr)this.free(info.ptr);
      cpu.u32(a+8,size);cpu.u32(a+16,ptr);
    }
    cpu.u32(a,rects.length);cpu.u32(a+4,0);
    rects.forEach((r,i)=>this.write(ptr+i*16,r));
    return 0;
  }
  // TRegion::Tidy merges whole shared edges, never the bounding box of
  // an L shape. A column merge can expose a new horizontal edge.
  private tidy(a:number){
    const {cpu}=this;
    if(cpu.u32(a+4))return 0;
    let list=this.read(a),horizontal=true,idle=0;
    while(list.length>1&&idle<2){
      this.remaining-=list.length*Math.ceil(Math.log2(list.length));
      if(this.remaining<0)throw Error('S60 区域计算超过预算');
      const start=horizontal?'left':'top',end=horizontal?'right':'bottom';
      const low=horizontal?'top':'left',high=horizontal?'bottom':'right';
      const sorted=list.slice().sort((x,y)=>x[low]-y[low]||x[high]-y[high]||x[start]-y[start]);
      const merged=new Set<Rect>();
      let prev=sorted[0];
      for(let i=1;i<sorted.length;i++){
        const next=sorted[i];
        if(prev[low]===next[low]&&prev[high]===next[high]&&prev[end]===next[start]){
          prev[end]=next[end];
          merged.add(next);
        }else prev=next;
      }
      if(merged.size)list=list.filter(r=>!merged.has(r));
      idle=merged.size?0:idle+1;
      horizontal=!horizontal;
    }
    const {capacity,ptr}=this.list(a);
    if(capacity>0){
      if(!list.length)return this.clear(a);
      const grain=Math.max(1,Math.min(256,cpu.u32(a+12)));
      const size=Math.ceil(list.length/grain)*grain;
      if(size<capacity){
        const smaller=this.alloc(size*16);
        if(smaller){
          this.free(ptr);
          cpu.u32(a+8,size);cpu.u32(a+16,smaller);cpu.u32(a,list.length);
        }
      }
    }
    return this.replace(a,list);
  }
  call(n:number){
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(n>=1141&&n<=1152){
      const op=(n-1141)%6;
      if(op===1){cpu.write(a,cpu.read(b,20));return a;}
      cpu.fill(a,0,20);cpu.u32(a+12,op===0||op===4?c:op===2?b:op===3?cpu.reg(3):5);
      if(op===0)this.replace(a,[readRect(cpu,b)].filter(valid));
      if(op===4)cpu.u32(a+8,b);
      if(op===3){cpu.u32(a,b);cpu.u32(a+8,b);cpu.u32(a+16,c);this.list(a);}
      return a;
    }
    switch(n){
      case 1139:case 1184:return this.clear(a);
      case 1140:this.clear(a);this.free(a);return 0;
      case 1177:return this.clear(a,true);
      case 1179:return this.list(a).ptr;
      case 1180:return cpu.u32(b+4)?this.clear(a,true):this.replace(a,this.read(b));
      case 1183:return this.tidy(a);
      case 1186:case 1187:{
        const {x,y}=n===1186?readPoint(cpu,b):{x:b|0,y:c|0};
        if(cpu.u32(a+4))return 0;
        return this.replace(a,this.read(a).map(r=>({left:r.left+x,right:r.right+x,top:r.top+y,bottom:r.bottom+y})));
      }
      case 1188:case 1189:case 1190:{
        if(cpu.u32(a+4))return 0;
        const rect=readRect(cpu,b),old=this.read(a);
        if(n===1190)return this.replace(a,old.map(r=>intersectRects(r,rect)).filter(valid));
        if(n===1189&&c)return; // optional removed-region output
        if(!valid(rect))return 0;
        const next=old.flatMap(r=>subtract(r,rect));
        if(n===1188)next.push(rect);
        return this.replace(a,next);
      }
      case 1193:case 1194:cpu.fill(a,0,8);cpu.u32(a+8,b);return a;
      case 1829:{
        const rects=this.read(b);
        if(!rects.length)cpu.fill(a,0,16);
        else this.write(a,rects.reduce((r,t)=>({left:Math.min(r.left,t.left),top:Math.min(r.top,t.top),
          right:Math.max(r.right,t.right),bottom:Math.max(r.bottom,t.bottom)})));
        return a;
      }
      case 1830:{
        const r=readRect(cpu,b);
        return Number(this.read(a).every(p=>p.left>=r.left&&p.top>=r.top&&p.right<=r.right&&p.bottom<=r.bottom));
      }
      case 1831:return Number(!cpu.u32(a)&&!cpu.u32(a+4));
      case 1832:{
        const {x,y}=readPoint(cpu,b);
        return Number(this.read(a).some(r=>x>=r.left&&x<r.right&&y>=r.top&&y<r.bottom));
      }
      case 1833:{
        const {ptr,count}=this.list(a);
        if(b>=count)throw Error('S60 区域下标越界');
        return ptr+b*16;
      }
      case 2195:{
        const rect=readRect(cpu,b);
        return Number(this.read(a).some(r=>valid(intersectRects(r,rect))));
      }
    }
  }
}
