import {FrameSizeProbe} from '../../core/handset/frame-size';
import {imagePosition} from '../drawing';
import {phoneResolutions} from './settings';

export type JavaDraw={target?:number;fixedCanvas?:{width:number;height:number};homeWidget?:boolean;deviceClip?:boolean;op:string;args:any[];tx:number;ty:number;clip:number[]};

// A compact LCD may have an arbitrary client height after header/softkey
// reservations. Exclude small sprites and thin progress/status strips.
function compactSize(w:number,h:number,width:number,height:number){
  return Number.isInteger(w)&&Number.isInteger(h)&&w>=96&&h>=96&&
    w<=width&&h<=height&&(w<width||h<height)&&Math.max(w,h)<=2*Math.min(w,h);
}

function translateFrame(commands:JavaDraw[],left:number,top:number){
  for(let i=0;i<commands.length;i++){
    const c=commands[i];
    if(c.target)continue;
    const [x,y,w,h]=c.clip;
    commands[i]={...c,tx:c.tx-left,ty:c.ty-top,clip:[x-left,y-top,w,h]};
  }
}

// Observe only actual screen submissions. A decoded image (even one at the
// origin) is artwork, not a writable framebuffer. No pixel reads or VM reset.
export class JavaFrameProbe {
  private readonly probe:FrameSizeProbe;
  private remaining=30;
  private sawDeviceFrame=false;
  private selected?:{width:number;height:number};

  constructor(width:number,height:number){
    this.probe=new FrameSizeProbe(width,height,(w,h)=>{
      if((w===640 && h===360) || (w===360 && h===360))return true;
      return compactSize(w,h,width,height) ||
        (w===height && h===width && w!==h && phoneResolutions.j2me.includes(w+'x'+h));
    });
  }

  showForm(){
    // An initial LCDUI form does not consume the Canvas sampling budget.
    if(this.selected || this.sidebar)return this.stop();
    return this.probe.reset();
  }

  private pendingOrigin?:string;
  private centeredFrame?:{left:number;top:number};
  get offsetX(){return this.centeredFrame?.left??0;}
  get offsetY(){return this.centeredFrame?.top??this.sidebar?.top??0;}

  stop(){
    this.centeredFrame=undefined;
    if(this.sidebar){
      this.sidebar=undefined;
      this.remaining=0;
      return {width:this.probe.width,height:this.probe.height};
    }
    this.remaining=0;
    if(!this.selected)return;
    this.selected=undefined;
    return this.probe.present(this.probe.width,this.probe.height);
  }

  // A transition can clear the whole device more than once while its
  // message or progress bar still uses the compact scene's coordinates.
  // Retain that viewport only for bounded content centered on its axis.
  private compactOverlay(commands:JavaDraw[],width:number,height:number){
    if(commands.length>64 || width>=this.probe.width || height>=this.probe.height)return false;
    let centered=false;
    for(const {target,op,args:a,tx,ty} of commands){
      if(target)continue;
      if(op==='fillRect' && a[0]+tx===0 && a[1]+ty===0 &&
          a[2]===this.probe.width && a[3]===this.probe.height){
        centered=false;
        continue;
      }
      let x=a[0]+tx,y=a[1]+ty,w=a[2],h=a[3];
      if(op==='drawString'){
        if(typeof a[0]!=='string'||!a[0].length||a[0].length>12)return false;
        const span=a[0].length*16;
        const [left,top]=imagePosition(a[1]+tx,a[2]+ty,span,20,a[3]);
        x=left;y=top;w=span;h=20;
      }else if(op==='drawLine'){
        x=Math.min(a[0],a[2])+tx;y=Math.min(a[1],a[3])+ty;
        w=Math.abs(a[0]-a[2])+1;h=Math.abs(a[1]-a[3])+1;
      }else if(op==='drawImage'){
        w=a[1];h=a[2];[x,y]=imagePosition(a[3]+tx,a[4]+ty,w,h,a[5]);
      }else if(op==='drawRegion'){
        w=a[5]>=4?a[4]:a[3];h=a[5]>=4?a[3]:a[4];
        [x,y]=imagePosition(a[6]+tx,a[7]+ty,w,h,a[8]);
      }else if(op!=='fillRect' && op!=='drawRect')return false;
      if(x<0||y<0||x+w>width||y+h>height)return false;
      if(Math.abs(2*x+w-width)<=6 &&
          ((op==='drawString' && Math.abs(y-height/2)<=height/8) ||
           (op==='fillRect' && w>=width/3 && h>0 && h<=height/8)))centered=true;
    }
    return centered;
  }

  // Some pages compose a scrollable surface with separate header/footer
  // strips. No single blit spans the LCD. Require a visible, full-width
  // backbuffer plus a bar reaching the original bottom edge.
  private composedPage(commands:JavaDraw[],mutable:ReadonlySet<number>){
    const {width,height}=this.probe;
    let body=false,footer=false;
    for(const c of commands){
      if(c.target || (c.op!=='drawImage' && c.op!=='fillRect'))continue;
      const [cx,cy,cw,ch]=c.clip;
      if(cx!==0 || cw<width || ch<=0)continue;
      const a=c.args;
      const image=c.op==='drawImage';
      const w=image?a[1]:a[2],h=image?a[2]:a[3];
      if(w!==width || h<=0)continue;
      const [x,y]=image?imagePosition(a[3]+c.tx,a[4]+c.ty,w,h,a[5]):[a[0]+c.tx,a[1]+c.ty];
      if(x!==0 || y<0 || y+h>height || y<cy || y+h>cy+ch)continue;
      if(image && mutable.has(a[0]) && h>=height/2 && h<height)body=true;
      if(y>0 && y+h===height && h<height/2)footer=true;
      if(body&&footer)return true;
    }
    return false;
  }

  // A Sony Ericsson standby widget can consist solely of a clipped
  // sidebar. Keep the sprite-sheet clips intact and move the entire group.
  private sidebar?:{top:number;width:number;height:number};
  private fitSidebar(commands:JavaDraw[],first:JavaDraw){
    const [left,top,width,height]=first.clip;
    if(first.op!=='drawImage'||left!==0||top<=0||width<16||width>this.probe.width/4||
       height<width*2||top+height>this.probe.height||first.args[3]+first.tx!==-width||
       first.args[1]!==2*width||first.args[2]!==height)return false;
    let count=0;
    for(const c of commands){
      if(c.target)continue;
      if(c.op!=='drawImage'||c.args[5]!==0)return false;
      const [x,y,w,h]=c.clip,a=c.args;
      if(Math.min(x+w,a[3]+c.tx+a[1])>width || Math.min(y+h,a[4]+c.ty+a[2])>top+height ||
         Math.max(y,a[4]+c.ty)<top)return false;
      count++;
    }
    if(count<3)return false;
    if(this.sidebar && (this.sidebar.width!==width||this.sidebar.height!==height))return false;
    translateFrame(commands,0,top);
    this.sidebar={top,width,height};
    return true;
  }

  // A centered writable surface must be fully visible. Do not trim a
  // separate HUD, softkey row or unbounded overlay outside that surface.
  private centeredSurface(commands:JavaDraw[],first:JavaDraw,x:number,y:number,w:number,h:number){
    const {width,height}=this.probe;
    if(!compactSize(w,h,width,height)||x<0||y<0||Math.abs(2*x+w-width)>1||
       Math.abs(2*y+h-height)>1)return false;
    const [l,t,cw,ch]=first.clip;
    if(l>x||t>y||l+cw<x+w||t+ch<y+h)return false;
    const start=commands.indexOf(first);
    return commands.every((c,i)=>{
      if(c===first||c.target)return true;
      if(c.op==='fillRect' && c.args[0]+c.tx===0 && c.args[1]+c.ty===0 &&
         c.args[2]===width && c.args[3]===height && i<start)return true;
      const [cx,cy,sw,sh]=c.clip;
      return cx>=x&&cy>=y&&cx+sw<=x+w&&cy+sh<=y+h;
    });
  }

  private centered(commands:JavaDraw[],x:number,y:number,w:number,h:number){
    if(this.centeredFrame){
      if(w!==this.selected?.width||h!==this.selected.height||x!==this.offsetX||y!==this.offsetY)
        return this.stop();
      translateFrame(commands,x,y);
      return;
    }
    const origin=x+','+y;
    if(this.pendingOrigin!==origin){this.probe.reset();this.pendingOrigin=origin;}
    this.remaining--;
    this.selected=this.probe.present(w,h);
    if(!this.selected)return;
    this.centeredFrame={left:x,top:y};
    translateFrame(commands,x,y);
    return this.selected;
  }

  frame(commands:JavaDraw[],mutable:ReadonlySet<number>){
    if(!this.remaining&&!this.selected)return;
    if(commands.length>2048)return this.sidebar||this.centeredFrame?this.stop():this.probe.reset();
    const first=commands.find(c=>!c.target);
    if(!first)return;
    if(!this.sidebar && !this.selected && first.fixedCanvas && this.probe.accepts(first.fixedCanvas.width,first.fixedCanvas.height)){
      this.selected=this.probe.present(first.fixedCanvas.width,first.fixedCanvas.height,true);
      return this.selected;
    }
    const previous=this.sidebar;
    if(!this.selected && first.homeWidget && this.fitSidebar(commands,first)){
      if(!previous)return {width:first.clip[2],height:first.clip[3]};
      return;
    }
    if(previous)return this.stop();
    // Skip a device clear only when it is followed by a complete centered
    // backbuffer. Otherwise the original full-screen evidence still wins.
    if((!this.selected||this.centeredFrame) && first.op==='fillRect' &&
       first.args[0]+first.tx===0 && first.args[1]+first.ty===0 &&
       first.args[2]===this.probe.width && first.args[3]===this.probe.height){
      const next=commands.find(c=>!c.target&&c!==first);
      if(next?.op==='drawImage' && mutable.has(next.args[0])){
        const b=next.args;
        const [left,top]=imagePosition(b[3]+next.tx,b[4]+next.ty,b[1],b[2],b[5]);
        if((left>0||top>0) && this.centeredSurface(commands,next,left,top,b[1],b[2]))
          return this.centered(commands,left,top,b[1],b[2]);
      }
    }
    const {op,args:a,tx,ty,clip}=first;
    let x=0,y=0,w=0,h=0;
    if(op==='drawImage' && mutable.has(a[0])){
      w=a[1];h=a[2];
      [x,y]=imagePosition(a[3]+tx,a[4]+ty,w,h,a[5]);
    }else if(op==='drawRGB'){
      x=a[1]+tx;y=a[2]+ty;w=a[3];h=a[4];
    }else if(op==='fillRect'){
      x=a[0]+tx;y=a[1]+ty;w=a[2];h=a[3];
    }
    if((x>0||y>0) && (!this.selected||this.centeredFrame) &&
       (op==='drawImage'||op==='drawRGB') && this.centeredSurface(commands,first,x,y,w,h)){
      return this.centered(commands,x,y,w,h);
    }
    if(this.pendingOrigin){this.probe.reset();this.pendingOrigin=undefined;}
    if(this.centeredFrame)return this.stop();
    const origin=x===0 && y===0 && clip[0]===0 && clip[1]===0;
    const full=origin && clip[2]>=w && clip[3]>=h;
    if(this.selected){
      if(full && op==='fillRect' && w===this.probe.width && h===this.probe.height &&
          this.compactOverlay(commands,this.selected.width,this.selected.height))return;
      if(full && w>=this.selected.width && h>=this.selected.height &&
          (w>this.selected.width || h>this.selected.height) && (compactSize(w,h,this.probe.width,this.probe.height) || phoneResolutions.j2me.includes(w+'x'+h)))
        return this.stop();
      if(full && w===this.probe.width && h===this.probe.height)return this.stop();
      if(w===this.probe.width && this.composedPage(commands,mutable))return this.stop();
      return;
    }
    // One bounded second window for launchers that first draw a full
    // device screen, then switch to a compact game surface.
    if(!this.sawDeviceFrame && full && w===this.probe.width && h===this.probe.height){
      this.sawDeviceFrame=true;
      this.remaining=150;
    }
    this.remaining--;
    if(!origin || !this.probe.accepts(w,h))return this.probe.reset();
    const exact=clip[2]===w && clip[3]===h;
    // Small unbounded fills can be panels. Require a matching clip or
    // corroborating artwork when less than a third of the LCD is painted.
    const small=3*w*h<this.probe.width*this.probe.height;
    const landscape=w===this.probe.height && h===this.probe.width;
    // A default portrait clip can truncate a landscape port. An explicit
    // clip must never grow. Look for independent centered or full-width art.
    const centered=op==='fillRect' && commands.some(c=>{
      if(c.target || c.op!=='drawImage')return false;
      const b=c.args;
      return (b[5]&3)===3 && (b[3]+c.tx)*2===w && (b[4]+c.ty)*2===h;
    });
    const centeredPrompt=small && op==='fillRect' && commands.some(c=>
      !c.target && c.op==='drawString' && c.args[0]?.length && (c.args[3]&1) &&
      Math.abs(2*(c.args[1]+c.tx)-w)<=1 && Math.abs(2*(c.args[2]+c.ty)-h)<=1);
    const wide=landscape && first.deviceClip && (centered || commands.some(c=>!c.target &&
      ((c.clip[0]===0 && c.clip[2]===w && c.clip[3]>0) ||
       (c.op==='drawImage' && c.args[1]===w && c.args[2]===h))));
    const rotated=w>this.probe.width||h>this.probe.height;
    if(!wide && (!full || (rotated && !exact)))return this.probe.reset();
    let content=false,matchingArt=false;
    for(const c of commands){
      if(c.target||c===first)continue;
      const [left,top]=c.clip;
      if(left>=w||top>=h)return this.probe.reset();
      const b=c.args;
      let px=b[0],py=b[1];
      if(c.op==='drawImage'){
        [px,py]=imagePosition(b[3],b[4],b[1],b[2],b[5]);
        if(op==='fillRect' && b[1]===w && b[2]===h && Math.abs(px+c.tx)<=2 && Math.abs(py+c.ty)<=2)
          matchingArt=true;
      }else if(c.op==='drawRegion'){px=b[6];py=b[7];}
      else if(c.op==='drawString'||c.op==='drawRGB'){px=b[1];py=b[2];}
      else if(c.op==='fillRect' && px+c.tx===0 && py+c.ty===0 && (b[2]>w||b[3]>h))return this.probe.reset();
      if(px+c.tx>=w||py+c.ty>=h){
        if(exact && left===0 && top===0 && c.clip[2]===w && c.clip[3]===h)continue;
        return this.probe.reset();
      }
      if(c.op!=='fillRect'&&c.op!=='clearRect')content=true;
    }
    if(op==='fillRect' && (!content || (small && !rotated && !exact && !matchingArt && !centered && !centeredPrompt)))
      return this.probe.reset();
    // An explicit matching clip plus a written, full-size backbuffer is
    // enough on the first frame. Otherwise require repeated submissions.
    const confirmed=matchingArt || (centered && (exact || wide)) || op==='drawImage' && clip[2]===w && clip[3]===h &&
      commands.some(c=>c.target===a[0]);
    this.selected=this.probe.present(w,h,confirmed);
    return this.selected;
  }
}
