// SymbianSource os.graphics, windowserver/inc/W32STD.H, CLIENT/RSPRITE.CPP
// and SERVER/SPRITE.CPP. Sprites are overlays, never part of the backing LCD.
import type {ArmCpu} from '../handset/arm';
import type {Bitmaps} from './bitmaps';
import {drawModeTarget,readPoint,rgbaSource,transferPixels,validDrawMode,
  type PixelTarget,type Point,type Rect,type ScreenFrame} from './display';

type Plane=ReturnType<Bitmaps['retainBitmap']>;
interface Member {bitmap?:Plane;mask?:Plane;invert:boolean;mode:number;offset:Point;duration:number}
interface Sprite {
  parent:number;session:number;position:Point;flash:boolean;members:Member[];start?:number;
}
interface Visible {clip:Rect;position:Point;member:Member}
function release(member:Member){member.bitmap?.release();member.mask?.release();}

export class WindowSprites {
  private readonly items=new Map<number,Sprite>();
  private revision=0;
  constructor(private readonly cpu:ArmCpu,private readonly bitmaps:Bitmaps,private readonly now:()=>number,
    private readonly bounds:(parent:number)=>Rect|undefined){}

  construct(ptr:number,parent:number,session:number,next:()=>number){
    if(this.cpu.u32(ptr+4))return -11;
    if(this.items.size>=64)return -4;
    const position=readPoint(this.cpu,this.cpu.reg(2)),flash=!!(this.cpu.reg(3)&1);
    const handle=next();
    this.items.set(handle,{parent,session,position,flash,members:[]});
    this.cpu.u32(ptr+4,handle);
    return 0;
  }

  private close(handle:number,item:Sprite){
    for(const member of item.members)release(member);
    this.items.delete(handle);
  }
  remove(parent?:number,session?:number){
    for(const [handle,item] of this.items){
      if(item.parent===parent||item.session===session)this.close(handle,item);
    }
  }

  private readMember(ptr:number):Member|number{
    const {cpu,bitmaps}=this;
    cpu.range(ptr,28);
    const address=cpu.u32(ptr),maskPtr=cpu.u32(ptr+4);
    const duration=Math.max(1,cpu.u32(ptr+24)|0);
    if(!address)return {invert:false,mode:0x20,duration,offset:{x:0,y:0}};
    const mode=maskPtr?0x20:cpu.u32(ptr+12);
    if(!validDrawMode(mode))return -5;
    const src=bitmaps.bitmapSource(address),alpha=maskPtr?bitmaps.bitmapSource(maskPtr):undefined;
    if(!src||maskPtr&&!alpha)return -8;
    if(alpha&&(alpha.width<src.width||alpha.height<src.height))return -6;
    return {bitmap:bitmaps.retainBitmap(address),mask:maskPtr?bitmaps.retainBitmap(maskPtr):undefined,
      duration,invert:!!cpu.u32(ptr+8),mode,offset:readPoint(cpu,ptr+16)};
  }

  call(n:number,a:number,b:number){
    const {cpu}=this,handle=cpu.u32(a+4),item=this.items.get(handle);
    if(n===165){
      if(item)this.close(handle,item);
      cpu.u32(a+4,0);
      return 0;
    }
    if(!item||item.session!==cpu.u32(a))return -8;
    const {members}=item;
    switch(n){
      case 162:case 164:{
        if(n===164&&b>=members.length)return -6;
        if(n===162&&members.length>=64)return -4;
        const member=this.readMember(n===162?b:cpu.reg(2));
        if(typeof member==='number')return member;
        if(n===162)members.push(member);
        else{
          release(members[b]);members[b]=member;
          if(item.start!==undefined)item.start=this.now();
        }
        break;
      }
      case 163:if(b>=members.length)return -6;break;
      case 166:
        if(!members.length)return -6;
        item.start??=this.now();break;
      case 368:item.position=readPoint(cpu,b);break;
      default:return;
    }
    this.revision++;
    return 0;
  }

  visible(){
    if(!this.items.size)return;
    const now=this.now(),draws:Visible[]=[],stamp:number[]=[this.revision];
    for(const [handle,{parent,position,flash,members,start}] of this.items){
      if(start===undefined||flash&&Math.floor(now/500000)%2)continue;
      const clip=this.bounds(parent);
      if(!clip)continue;
      let index=0;
      if(members.length>1){
        const cycle=members.reduce((sum,m)=>sum+m.duration,0);
        let elapsed=Math.max(0,now-start)%cycle;
        while(index+1<members.length&&elapsed>=members[index].duration)elapsed-=members[index++].duration;
      }
      const member=members[index];
      if(!member.bitmap)continue;
      stamp.push(handle,index,clip.left,clip.top,clip.right,clip.bottom);
      draws.push({clip,position,member});
    }
    if(draws.length)return {stamp,draws};
  }

  paint(frame:ScreenFrame,draws:Visible[]){
    const base=rgbaSource(frame),scale=frame.width/240;
    let budget=16*1024*1024;
    const target:PixelTarget={
      width:240,height:320,identity:base.identity,
      read:(x,y)=>base.read(x*scale,y*scale),
      charge(area){
        budget-=area*scale*scale;
        if(budget<0)throw Error('S60 精灵绘制超过预算');
      },
      write(x,y,color){
        const {rgba,width}=frame;
        for(let dy=0;dy<scale;dy++){
          let p=((y*scale+dy)*width+x*scale)*4;
          for(let dx=0;dx<scale;dx++){
            rgba[p++]=color>>>16;rgba[p++]=color>>>8;rgba[p++]=color;rgba[p++]=255;
          }
        }
      },
    };
    for(const {member,clip,position} of draws){
      const src=member.bitmap!.source(),mask=member.mask?.source();
      const x=clip.left+position.x+member.offset.x,y=clip.top+position.y+member.offset.y;
      const {width,height}=src;
      transferPixels(drawModeTarget({...target},member.mode),clip,src,{left:0,top:0,right:width,bottom:height},
        x,y,width,height,false,mask,member.invert&&mask?.mode!==4);
    }
  }
}
