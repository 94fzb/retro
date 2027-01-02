import {createTextCanvas,browserFontFamily,canvasFont} from '../handset/font';
import type {ScreenFrame,Rect} from './display';
import {moveTextCaret,validHandsetText,type TextInputRequest} from '../handset/text-input';

function lineAt(lines:{start:number}[],cursor:number){
  let i=0,end=lines.length;
  while(i+1<end){
    const mid=(i+end)>>>1;
    if(lines[mid].start<=cursor)i=mid;else end=mid;
  }
  return i;
}

export class Editor {
  readonly options=new Map<number,number>();
  fontHeight=14;
  limit=0;
  flags=0;
  mode=0;
  cursor=0;
  cursorXor?:number;
  cursorWeight=1;
  anchor=0;
  text='';
  constructor(readonly secret:boolean,readonly rich=false){}
  private layout?:{text:string;width:number;fontHeight:number;lines:{text:string;start:number}[];page:number};
  wrap(width:number,page:number,measure:(text:string)=>number){
    if(this.layout?.text===this.text&&this.layout.width===width&&this.layout.fontHeight===this.fontHeight){
      this.layout.page=page;
      return this.layout.lines;
    }
    const lines:{text:string;start:number}[]=[];
    let start=0,used=0,line='';
    const flush=()=>{lines.push({text:line,start});start+=line.length;line='';used=0;};
    // Retain UTF-16 document offsets even when a glyph spans two units.
    const advances=new Map<string,number>();
    for(const ch of this.text){
      if(/[\u2028\u2029\n]/.test(ch)){flush();start++;continue;}
      const w=advances.get(ch)??measure(ch);
      advances.set(ch,w);
      if(line&&used+w>width)flush();
      line+=ch;used+=w;
    }
    flush();
    this.layout={text:this.text,width,fontHeight:this.fontHeight,lines,page};
    return lines;
  }
  // FRMTLAY.H TCursorPosition::TMovementType, operating on the same
  // wrapped lines as the LCD. Preserve the anchor for selection movement.
  move(type:number,select:boolean){
    if(type>8)return;
    if(type===1||type===2)this.cursor=moveTextCaret(this.text,this.cursor,type===1?-1:1);
    if(type>=3){
      const layout=this.layout?.text===this.text&&this.layout.fontHeight===this.fontHeight?this.layout:undefined;
      const page=layout?.page??Math.max(1,Math.floor(320/(this.fontHeight+2)));
      const lines=layout?.lines??this.wrap(240,page,ch=>ch.charCodeAt(0)<128?this.fontHeight/2:this.fontHeight);
      const row=lineAt(lines,this.cursor);
      const delta=type===3?-1:type===4?1:type===5?-page:type===6?page:0;
      const target=lines[Math.max(0,Math.min(lines.length-1,row+delta))];
      const column=type===7?0:type===8?target.text.length:this.cursor-lines[row].start;
      let offset=Math.min(column,target.text.length);
      if(/[\udc00-\udfff]/.test(target.text.charAt(offset)))offset--;
      this.cursor=target.start+offset;
    }
    if(!select)this.anchor=this.cursor;
    return 0;
  }
  get readOnly(){return !!this.options.get(961);}
  private get constraints(){
    // EAknEditorNumericInputMode = 2. A zero limit denotes no SDK limit.
    return {maxLength:Math.min(65535,this.limit||65535),
      inputMode:this.mode===2?'numeric' as const:'text' as const};
  }
  request(id:number):TextInputRequest{
    // A secret can be replaced or left unchanged. Never copy it to the host.
    return {id,title:this.secret?'重新输入密码':'',text:this.secret?'':this.text,
      password:this.secret,multiline:false,...this.constraints};
  }
  commit(value:string,caret?:number){
    if(this.readOnly||!validHandsetText(value,this.constraints)||/[\r\n]/.test(value))return false;
    this.setText(value);
    if(caret!==undefined)this.cursor=this.anchor=caret;
    return true;
  }
  offer(code:number,scan:number){
    let start=Math.min(this.cursor,this.anchor),end=Math.max(this.cursor,this.anchor);
    if(end>this.text.length)return 0;
    if(code===0xf807||code===0xf808){
      if(this.secret)return 0;
      const left=code===0xf807;
      const next=start!==end?(left?start:end):moveTextCaret(this.text,this.cursor,left?-1:1);
      if(next===this.cursor&&start===end)return 0;
      this.cursor=this.anchor=next;
      return 1;
    }
    if(this.readOnly||this.secret&&scan===0x7f)return 0;
    let insert='';
    if(code===8||code===127){
      if(start===end){
        if(code===8&&start>0)start=moveTextCaret(this.text,start,-1);
        else if(code===127&&end<this.text.length)end=moveTextCaret(this.text,end,1);
        else return 0;
      }
    }else if(code>=32&&code<127)insert=String.fromCharCode(code);
    else return 0;
    return Number(this.commit(this.text.slice(0,start)+insert+this.text.slice(end),start+insert.length));
  }
  setText(value:string){
    this.text=this.limit?value.slice(0,this.limit):value;
    this.anchor=this.cursor=this.text.length;
  }
}

// Paint native child controls over the current window's copy.
// Keeping the backing bitmap intact lets MakeVisible(false) expose it again.
export class EditorDisplay {
  private ctx?:OffscreenCanvasRenderingContext2D|null;
  draw(frame:ScreenFrame,rect:Rect,editor:Editor,focused:boolean,foreground?:Uint8Array){
    const {left,top,right,bottom}=rect;
    // Control geometry, text advances and the popup mask stay in guest
    // coordinates. Only the glyph raster and destination pixels are scaled.
    const scale=Math.max(1,frame.width/240),stride=Math.min(240,frame.width);
    const x0=Math.max(Math.ceil(left*scale),0),y0=Math.max(Math.ceil(top*scale),0);
    const w=Math.min(Math.ceil(right*scale),frame.width)-x0;
    const h=Math.min(Math.ceil(bottom*scale),frame.height)-y0;
    if(w<=0||h<=0)return;
    const text=editor.secret?'•'.repeat(editor.text.length):editor.text;
    const bg=editor.options.get(1034)??0xffffffff,fg=editor.options.get(299)??0xff000000;
    let advance=0,caretTop=top,caretBottom=bottom,pixels:Uint8ClampedArray|undefined;
    if(text&&typeof OffscreenCanvas!=='undefined'){
      if(!this.ctx||this.ctx.canvas.width<w||this.ctx.canvas.height<h)
        this.ctx=createTextCanvas(w,h,'zh-CN').getContext('2d');
      const ctx=this.ctx;
      if(ctx){
        ctx.setTransform(scale,0,0,scale,0,0);
        ctx.clearRect(0,0,w/scale,h/scale);
        ctx.font=canvasFont(Math.max(1,Math.min(bottom-top-2,editor.fontHeight)),browserFontFamily,0);
        ctx.textBaseline='middle';
        const lineHeight=editor.rich?editor.fontHeight+2:bottom-top;
        const page=Math.max(1,Math.floor((bottom-top)/lineHeight));
        const lines=editor.rich?editor.wrap(right-left-4,page,ch=>ctx.measureText(ch).width):[{text,start:0}];
        const row=lineAt(lines,editor.cursor);
        const first=Math.max(0,row+1-page);
        caretTop=top+(row-first)*lineHeight;
        caretBottom=Math.min(bottom,caretTop+lineHeight);
        advance=Math.round(ctx.measureText(lines[row].text.slice(0,editor.cursor-lines[row].start)).width);
        const scroll=Math.max(0,advance+5-(right-left));
        for(let i=first;i<lines.length&&top+(i-first)*lineHeight<bottom;i++){
          ctx.fillText(lines[i].text,left+2-x0/scale-(i===row?scroll:0),top+(i-first+0.5)*lineHeight-y0/scale);
        }
        advance-=scroll;
        pixels=ctx.getImageData(0,0,w,h).data;
      }
    }
    for(let y=0;y<h;y++){
      const row=Math.floor((y0+y)/scale);
      for(let x=0;x<w;x++){
        const col=Math.floor((x0+x)/scale);
        if(foreground?.[row*stride+col])continue;
        const p=4*((y0+y)*frame.width+x0+x);
        const caretX=col-(left+2+advance);
        const caret=focused&&caretX>=0&&caretX<editor.cursorWeight&&row>=caretTop+2&&row<caretBottom-2;
        const alpha=caret&&editor.cursorXor===undefined?1:(pixels?.[4*(y*w+x)+3]??0)/255;
        for(let i=0;i<3;i++){
          const shift=16-i*8;
          const channel=Math.round((fg>>>shift&255)*alpha+(bg>>>shift&255)*(1-alpha));
          frame.rgba[p+i]=caret&&editor.cursorXor!==undefined?channel^(editor.cursorXor>>>shift&255):channel;
        }
      }
    }
  }
}
