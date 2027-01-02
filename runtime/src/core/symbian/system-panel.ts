import {browserFontFamily,canvasFont,createTextCanvas} from '../handset/font';
import type {ScreenFrame} from './display';
import type {KeyChange} from './input';
import type {MessagePreview} from './send-ui';

const visibleRows=10;
export interface PanelActions {
  left:string;
  right:string;
  reply:(key:'left'|'right'|'cancel')=>void;
}
const clean=(value:string)=>value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u202a-\u202e\u2066-\u2069]/g,'');

// Guest system UI rendered in the same LCD as the application, including in
// fullscreen and local diagnostics. Keep message text inside the guest worker.
export class SystemPanel {
  private model?:MessagePreview;
  private actions?:PanelActions;
  private noticeOwner?:object;
  private lines:string[]=[];
  private top=0;
  private dirty=false;
  private ctx?:OffscreenCanvasRenderingContext2D|null;
  private scale=1;
  private notice?:{scale:number;text:string;pixels:Uint8ClampedArray};
  private busy?:{text:string;start:number};
  private until=0;
  private message='';
  constructor(readonly online=false){}

  get active(){return !!this.model;}

  // A service can be unavailable even when ESock HTTP is enabled.
  // Preserve the guest's own Cancel / Refresh keys.
  unavailable(nowUs:number){this.infoPrint(this.online?'当前服务暂时不可用':'离线运行，无法连接网络',nowUs);}
  infoPrint(text:string,nowUs:number,owner?:object){
    this.noticeOwner=owner;
    this.message=clean(text.slice(0,256));
    this.until=nowUs+3500000;
  }
  dismissNotice(owner?:object){
    if(owner&&owner!==this.noticeOwner)return;
    this.until=0;this.message='';this.noticeOwner=undefined;
  }
  noticeVisible(nowUs:number){return nowUs<this.until;}
  // EIKMSG.CPP and lafmsg.cpp. The default initial delay is one second.
  // Drive the flash from guest time, with no timer or modal input capture.
  showBusy(text:string,nowUs:number,delayUs=1000000){
    this.busy={text:clean(text.slice(0,256)),start:nowUs+Math.max(0,delayUs)};
    this.notice=undefined;
  }
  cancelBusy(){
    this.busy=undefined;
    this.notice=undefined;
  }
  overlay(nowUs:number){
    if(this.noticeVisible(nowUs))return true;
    if(!this.busy||nowUs<this.busy.start)return false;
    return (nowUs-this.busy.start)%1000000<500000?'busy':false;
  }
  decorate(frame:ScreenFrame|undefined,nowUs:number){
    const overlay=this.overlay(nowUs);
    if(!frame||!overlay||typeof OffscreenCanvas==='undefined')return frame;
    const busy=overlay==='busy';
    const text=busy?this.busy!.text:this.message;
    const scale=Math.max(1,frame.width/240);
    const x=Math.round((busy?24:14)*scale),y=Math.round((busy?280:225)*scale);
    const width=Math.round(212*scale),height=Math.round(36*scale);
    if(x+width>frame.width||y+height>frame.height)return frame;
    if(this.notice?.scale!==scale||this.notice.text!==text){
      const ctx=createTextCanvas(width,height,'zh-CN').getContext('2d');
      if(!ctx)return frame;
      if(scale!==1)ctx.setTransform(scale,0,0,scale,0,0);
      ctx.fillStyle='#123d68';ctx.fillRect(0,0,212,36);
      ctx.fillStyle='white';ctx.font=canvasFont(15,browserFontFamily);
      ctx.textBaseline='middle';ctx.textAlign='center';
      ctx.fillText(text,106,18,198);
      this.notice={scale,text,pixels:ctx.getImageData(0,0,width,height).data};
    }
    const {pixels}=this.notice,stride=width*4;
    for(let i=0;i<height;i++)
      frame.rgba.set(pixels.subarray(stride*i,stride*(i+1)),4*((y+i)*frame.width+x));
    return frame;
  }

  alert(first:string,second?:string){
    this.show({title:'提示',content:second?first+'\n'+second:first,note:''});
  }

  private close(key:'left'|'right'|'cancel'){
    const actions=this.actions;
    this.model=undefined;
    this.actions=undefined;
    this.lines=[];
    actions?.reply(key);
  }

  cancel(actions:PanelActions){
    if(this.actions===actions)this.close('cancel');
  }

  update(actions:PanelActions,left:string,right:string){
    if(this.actions!==actions)return;
    actions.left=left;actions.right=right;
    this.dirty=true;
  }

  show(model:MessagePreview,actions?:PanelActions){
    if(this.model)this.close('cancel');
    this.dismissNotice();
    this.model=model;
    this.actions=actions;
    this.top=0;
    this.dirty=true;
    this.lines=[];
    if(typeof OffscreenCanvas!=='undefined'&&!this.ctx)this.ctx=createTextCanvas(240,320,'zh-CN').getContext('2d');
    const {ctx}=this;
    if(ctx)ctx.font=canvasFont(16,browserFontFamily);
    let line='',width=0;
    for(const ch of clean(model.content.slice(0,4096)).replace(/\r\n?|[\u2028\u2029]/g,'\n')){
      if(ch==='\n'){this.lines.push(line);line='';width=0;continue;}
      const size=ctx?.measureText(ch).width??16;
      if(line&&width+size>210){this.lines.push(line);line='';width=0;}
      line+=ch;
      width+=size;
    }
    if(line)this.lines.push(line);
    if(model.content.length>4096)this.lines.push('…');
  }

  input(changes:KeyChange[]){
    if(!this.model)return;
    for(const {key,down} of changes){
      if(!down)continue;
      if(key==='SoftLeft'||key==='SoftRight'||key==='Enter'){
        const side=key==='SoftRight'?'right':'left';
        if(this.actions&&!this.actions[side])continue;
        this.close(side);
        return;
      }
      const next=this.top+(key==='ArrowDown'?1:key==='ArrowUp'?-1:0);
      const top=Math.max(0,Math.min(this.lines.length-visibleRows,next));
      if(top!==this.top){this.top=top;this.dirty=true;}
    }
  }

  frame(scale=1):ScreenFrame|undefined{
    const {model,top,lines}=this;
    if(!model||!this.ctx)return;
    if(!Number.isFinite(scale)||scale<1)scale=1;
    const width=Math.round(240*scale),height=Math.round(320*scale);
    if(this.scale!==scale){
      // Repaint a stationary panel on a display change. Keep the line breaks
      // and scroll position measured in logical units when it was opened.
      const next=createTextCanvas(width,height,'zh-CN').getContext('2d');
      if(!next)return;
      if(scale!==1)next.setTransform(scale,0,0,scale,0,0);
      this.ctx=next;
      this.scale=scale;
    }else if(!this.dirty)return;
    const ctx=this.ctx;
    this.dirty=false;
    ctx.textBaseline='middle';
    ctx.textAlign='left';
    ctx.fillStyle='#f5faff';ctx.fillRect(0,0,240,320);
    const band=ctx.createLinearGradient(0,0,0,38);
    band.addColorStop(0,'#3277ab');band.addColorStop(1,'#0a3963');
    ctx.fillStyle=band;ctx.fillRect(0,0,240,38);
    ctx.font=canvasFont(18,browserFontFamily,1);ctx.fillStyle='white';
    ctx.fillText(model.title,10,19,218);
    ctx.font=canvasFont(16,browserFontFamily);ctx.fillStyle='#163451';
    lines.slice(top,top+visibleRows).forEach((line,i)=>ctx.fillText(line,11,55+i*21,210));
    if(lines.length>visibleRows){
      const h=Math.max(10,Math.round(210*visibleRows/lines.length));
      ctx.fillStyle='#cfdeed';ctx.fillRect(231,44,4,210);
      ctx.fillStyle='#185c96';ctx.fillRect(231,44+Math.round((210-h)*top/(lines.length-visibleRows)),4,h);
    }
    ctx.fillStyle='#dbeaf8';ctx.fillRect(0,260,240,30);
    ctx.font=canvasFont(14,browserFontFamily);ctx.fillStyle='#234c75';
    ctx.fillText(model.note,10,275,220);
    ctx.fillStyle='#123d68';ctx.fillRect(0,290,240,30);
    ctx.font=canvasFont(15,browserFontFamily,1);ctx.fillStyle='#fff';
    ctx.fillText(this.actions?.left??'确定',9,305,108);
    ctx.textAlign='right';ctx.fillText(this.actions?.right??'返回',231,305,108);
    const pixels=ctx.getImageData(0,0,width,height).data;
    return {width,height,rgba:new Uint8Array(pixels.buffer,pixels.byteOffset,pixels.byteLength)};
  }
}
