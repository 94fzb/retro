import {midpFont,canvasFont,handsetFontFamily} from '../core/handset/font';
import type {UIInput, UIItem, UIScreen} from './ui';

export interface LcdCommand {label:string; type?:number; priority?:number}
interface LcdEvents {
  command(index:number):void;
  input(value:UIInput):void;
  key(code:number,pressed:boolean):void;
  image(id:number):Promise<HTMLCanvasElement|ImageBitmap|undefined>|undefined;
  edit(item:UIItem):void;
}

// All measurements use MIDP logical pixels. CSS scaling belongs to the host.
const theme = {
  title:28, softbar:26, ticker:19, inset:7, line:17,
  paper:'#1d1b1b', ink:'#fffaf3', selected:'#df9049', selectedInk:'#21150b', divider:'#63514a',
  titleTop:'#653732', titleBottom:'#352321', softTop:'#493832', softBottom:'#231d1d',
};
const negativeCommands = new Set([2,3,6,7]); // BACK, CANCEL, STOP, EXIT
type Row = {item:UIItem; option?:number; label:string; top:number; height:number;
  value:string; lines:string[]; font:string; lineHeight:number; underline:boolean; align:CanvasTextAlign; selected:boolean;
  image?:HTMLCanvasElement|ImageBitmap; imageX:number; imageY:number; textX:number; width:number};
type Action = {label:string; priority?:number; type?:number; invoke:()=>void};
type Draft = {id:number;value:string;caret:number;start:number};

function wrap(ctx:CanvasRenderingContext2D,text:string,width:number) {
  const lines:string[]=[];
  for(const paragraph of text.split(/\r?\n/)){
    let line='';
    for(const word of paragraph.match(/\S+|\s+/gu)??[]){
      if(line && ctx.measureText(line+word).width>width){lines.push(line.trimEnd());line='';}
      if(!line && !word.trim())continue;
      for(const char of word){
        if(line && ctx.measureText(line+char).width>width){lines.push(line);line='';}
        line+=char;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

export class LcdUiCanvas {
  private screen?:UIScreen;
  private commands:Action[]=[];
  private pictures=new Map<number,{source:Promise<unknown>;image?:HTMLCanvasElement|ImageBitmap}>();
  private visible=new Map<number,string>();
  private draft?:Draft;
  private choice=0;
  private rows:Row[]=[];
  private menu:number|null=null;
  private offset=0;
  private contentHeight=0;
  private ctx:CanvasRenderingContext2D;
  private order:number[]=[];
  private overflow?:boolean;
  private customRevision?:number;
  private width:number;
  private fullHeight:number;
  private scale=1;
  private readonly fontFamily:string;
  private readonly fontsChanged=()=>{
    if(this.screen)this.layout(false);
  };
  constructor(private canvas:HTMLCanvasElement,private events:LcdEvents,private commandsOnly=false) {
    this.ctx=canvas.getContext('2d')!;
    this.width=canvas.width;
    this.fullHeight=commandsOnly?320:canvas.height;
    this.fontFamily=getComputedStyle(canvas).getPropertyValue('--nokia5310-font').trim() || handsetFontFamily;
    canvas.ownerDocument.fonts.addEventListener('loadingdone',this.fontsChanged);
  }
  get height(){return this.commandsOnly && this.menu===null?theme.softbar:this.fullHeight;}
  resize(width:number,height:number,scale:number){
    scale=Math.max(1,Math.min(8,Math.ceil(scale)));
    if(this.width===width && this.fullHeight===height && this.scale===scale)return;
    this.width=width;this.fullHeight=height;this.scale=scale;
    if(this.screen)this.layout(false);
  }
  private get top(){if(this.commandsOnly&&this.menu===null)return 0;return theme.title+(this.menu===null && this.screen?.ticker?theme.ticker:0);}
  private get bottom(){return this.height-theme.softbar;}
  private get maxOffset(){return Math.max(0,this.contentHeight-(this.bottom-this.top));}

  setDraft(draft?:Draft){
    this.draft=draft;
    if(this.screen)this.layout(false);
  }
  update(screen:UIScreen,screenCommands:LcdCommand[]) {
    const commands:Action[]=screenCommands.map((c,i)=>({...c,invoke:()=>this.events.command(i)}));
    const selected=screen.kind==='form'?screen.items[screen.selected]:undefined;
    selected?.commands?.forEach(c=>commands.push({label:c.label,invoke:()=>this.events.input({
      screenId:screen.id,id:selected.id,activate:true,commandId:c.id,
    })}));
    const changed=screen.id!==this.screen?.id;
    const focusChanged=changed || screen.selected!==this.screen?.selected;
    if(changed){this.menu=null;this.offset=0;this.overflow=undefined;this.visible.clear();this.pictures.clear();}
    if(focusChanged)this.choice=Math.max(0,selected?.selected??0);
    if(this.menu!==null && (commands.length!==this.commands.length || commands.length<3)){
      this.menu=null;this.offset=0;
    }
    this.screen=screen;this.commands=commands;
    this.order=commands.map((_,i)=>i).sort((a,b)=>(commands[a].priority??0)-(commands[b].priority??0));
    // Keep a return/exit action on the right softkey whenever the MIDlet supplies one.
    const back=this.order.find(i=>negativeCommands.has(commands[i].type??0));
    if(back!==undefined)this.order=[...this.order.filter(i=>i!==back),back];
    const focused=selected?.kind==='custom'?selected:undefined;
    const previousRevision=this.customRevision;
    this.customRevision=focused?.traversalRevision;
    this.loadPictures();this.layout(focusChanged || this.customRevision!==previousRevision);
  }

  private layout(follow:boolean){
    const screen=this.screen!;
    const pixelWidth=this.width*this.scale, pixelHeight=this.height*this.scale;
    if(this.canvas.width!==pixelWidth)this.canvas.width=pixelWidth;
    if(this.canvas.height!==pixelHeight)this.canvas.height=pixelHeight;
    this.ctx.setTransform(this.scale,0,0,this.scale,0,0);
    const ctx=this.ctx,rows:Row[]=[];
    let y=1;
    const append=(item:UIItem,text:string,selected:boolean,option?:number)=>{
      const draft=this.draft?.id===item.id?this.draft:undefined;
      const label=option===undefined || option===0 ? item.label:'';
      const metrics=midpFont((option!==undefined && item.fonts?.[option])||item.font,this.fontFamily);
      const style={font:metrics.css,lineHeight:metrics.height,underline:metrics.underline};
      const align:CanvasTextAlign=(item.layout!&3)===2?'right':(item.layout!&3)===3?'center':'left';
      const imageId=option!==undefined?item.images?.[option]:item.image;
      const image=imageId!=null?this.pictures.get(imageId)?.image:undefined;
      const imageWidth=image?.width??(item.kind==='custom'?item.width??0:0);
      const imageHeight=image?.height??(item.kind==='custom'?item.height??0:0);
      const inner=this.width-2*theme.inset-5;
      const width=Math.max(1,Math.min(inner,(item.preferredSize?.[0]??-1)>=0?item.preferredSize![0]:inner));
      const imageX=option!==undefined?theme.inset:theme.inset+(align==='right'?width-imageWidth:align==='center'?Math.floor((width-imageWidth)/2):0);
      const imageY=y+4+(label?theme.line:0);
      const textX=theme.inset+(option!==undefined&&image?imageWidth+4:0);
      const available=Math.max(1,width-(textX-theme.inset));
      ctx.font=style.font;
      let value=draft?.value??text;
      if((item.constraints??0)&65536)value='•'.repeat(value.length);
      const lines=(item.kind==='custom'||item.kind==='image'&&image)?[]:
        item.fitPolicy===2?[value]:wrap(ctx,value,available);
      const body=Math.max(imageHeight,lines.length*style.lineHeight)+(item.kind==='gauge'?9:0);
      const height=Math.max(8+body+(label?theme.line:0),item.preferredSize?.[1]??0);
      rows.push({item,option,label,top:y,height,value,lines,...style,align,selected,image,imageX,imageY,textX,width:available});
      y+=height;
    };
    if(this.menu!==null){
      this.order.slice(0,-1).forEach((cmd,index)=>append({id:cmd,label:'',kind:'string'},this.commands[cmd].label,index===this.menu));
    }else{
      screen.items.forEach((item,index)=>{
        if(item.kind==='spacer'){y+=item.height??0;return;}
        const focused=screen.kind==='form'&&index===screen.selected || screen.kind==='textbox';
        if(item.kind==='choice'){
          item.options?.forEach((s,i)=>{
            const mark=item.type===2?(item.flags?.[i]?'☑ ':'☐ '):item.type===3?'':item.flags?.[i]?'● ':'○ ';
            append(item,mark+s,screen.kind==='list'&&item.type!==2?i===item.selected:(screen.kind==='list'||focused)&&i===this.choice,i);
          });
        }else append(item,item.text||item.alt||'',focused);
      });
    }
    this.rows=rows;this.contentHeight=rows.length?y:0;
    const focused=follow&&rows.find(r=>r.selected);
    if(focused){
      const rect=focused.item.traversalRect;
      const top=rect?focused.imageY+rect[1]:focused.top;
      const height=rect?rect[3]:focused.height;
      if(top<this.offset)this.offset=top;
      else if(top+height>this.offset+this.bottom-this.top)this.offset=Math.min(top,top+height-(this.bottom-this.top));
    }
    this.offset=Math.min(this.offset,this.maxOffset);
    if(screen.kind==='alert'&&this.menu===null&&this.overflow!==(this.maxOffset>0)){
      this.overflow=this.maxOffset>0;
      this.events.input({screenId:screen.id,id:screen.id,overflow:this.overflow});
    }
    this.reportCustomItems();
    this.paint();
  }

  private reportCustomItems(){
    const present=new Map<number,string>();
    if(this.menu===null){
      for(const r of this.rows){
        if(r.item.kind!=='custom')continue;
        const top=this.top+r.imageY-this.offset, width=r.item.width??0, height=r.item.height??0;
        const x=Math.max(0,-r.imageX), y=Math.max(0,this.top-top);
        const rect=[x,y,Math.max(0,Math.min(width-x,this.width-Math.max(0,r.imageX))),
          Math.max(0,Math.min(top+height,this.bottom)-Math.max(top,this.top))];
        const visible=rect[2]>0&&rect[3]>0, signature=rect.join(',');
        present.set(r.item.id,signature);
        if(this.visible.get(r.item.id)!==signature)this.events.input({screenId:this.screen!.id,id:r.item.id,visible,visibleRect:rect});
      }
    }
    for(const id of this.visible.keys())if(!present.has(id))this.events.input({screenId:this.screen!.id,id,visible:false});
    this.visible=present;
  }
  private loadPictures(){
    const used=new Set<number>();
    for(const item of this.screen?.items??[]){
      for(const id of [item.image,...item.images??[]]){
        if(id==null||used.has(id))continue;
        used.add(id);
        const source=this.events.image(id);
        if(!source||this.pictures.get(id)?.source===source)continue;
        this.pictures.set(id,{source});
        void source.then(image=>{
          if(this.pictures.get(id)?.source!==source)return;
          this.pictures.set(id,{source,image});this.layout(false);
        }).catch(()=>{});
      }
    }
    for(const id of this.pictures.keys())if(!used.has(id))this.pictures.delete(id);
  }
  dispose(){
    this.canvas.ownerDocument.fonts.removeEventListener('loadingdone',this.fontsChanged);
    this.pictures.clear();this.screen=undefined;
  }
  private caption(text:string,x:number,y:number,width:number,align:CanvasTextAlign='left'){
    const ctx=this.ctx;
    ctx.save();ctx.beginPath();ctx.rect(x,y,width,24);ctx.clip();
    ctx.textAlign=align;
    ctx.fillText(text,align==='right'?x+width:align==='center'?x+width/2:x,y);
    ctx.restore();
  }
  private bar(top:number,height:number,first:string,last:string){
    const ctx=this.ctx, gradient=ctx.createLinearGradient(0,top,0,top+height);
    gradient.addColorStop(0,first);gradient.addColorStop(1,last);
    ctx.fillStyle=gradient;ctx.fillRect(0,top,this.width,height);
  }
  private paint(){
    const ctx=this.ctx,w=this.width,h=this.height,screen=this.screen!;
    ctx.save();ctx.textBaseline='top';ctx.textAlign='left';
    ctx.fillStyle=theme.paper;ctx.fillRect(0,0,w,h);
    if(!this.commandsOnly||this.menu!==null)this.bar(0,theme.title,theme.titleTop,theme.titleBottom);
    ctx.fillStyle='#fff';ctx.font=canvasFont(17,this.fontFamily,1);
    this.caption(this.menu===null?screen.title:'选项',theme.inset,4,w-theme.inset*2);
    if(this.top>theme.title){
      ctx.fillStyle='#3a3331';ctx.fillRect(0,theme.title,w,theme.ticker);
      ctx.fillStyle=theme.ink;ctx.font=canvasFont(13,this.fontFamily,0);this.caption(screen.ticker!,theme.inset,theme.title+1,w-14);
    }
    ctx.save();ctx.beginPath();ctx.rect(0,this.top,w,this.bottom-this.top);ctx.clip();
    for(const row of this.rows){
      const top=this.top+row.top-this.offset;
      if(top+row.height<=this.top || top>=this.bottom)continue;
      if(row.selected){ctx.fillStyle=theme.selected;ctx.fillRect(0,top,w,row.height);}
      ctx.fillStyle=row.selected?theme.selectedInk:theme.ink;
      let y=top+4;
      const width=row.width;
      if(row.label){ctx.font=canvasFont(14,this.fontFamily,1);this.caption(row.label,theme.inset,y,width,row.align);y+=theme.line;}
      if(row.image)ctx.drawImage(row.image,row.imageX,this.top+row.imageY-this.offset);
      if(row.item.kind==='gauge' && (row.item.maxValue??0)>0){
        ctx.fillStyle=theme.divider;ctx.fillRect(theme.inset,y,width,6);
        ctx.fillStyle=row.selected?theme.selectedInk:theme.selected;
        ctx.fillRect(theme.inset,y,Math.round(width*(row.item.value??0)/row.item.maxValue!),6);
        y+=9;
      }
      ctx.font=row.font;
      let at=0;
      const draft=this.draft?.id===row.item.id?this.draft:undefined;
      for(const [i,line] of row.lines.entries()){
        const start=draft?Math.max(at,row.value.indexOf(line,at)):0;
        at=start+line.length;
        if(y+row.lineHeight>this.top && y<this.bottom){
          if(draft){
            const length=ctx.measureText(line).width;
            const left=row.textX+(row.align==='center'?(width-length)/2:row.align==='right'?width-length:0);
            const position=(pos:number)=>left+ctx.measureText(line.slice(0,Math.max(0,pos-start))).width;
            ctx.save();
            if(draft.start<at && draft.caret>start){
              ctx.fillStyle='#5f779c';ctx.fillRect(position(draft.start),y,position(draft.caret)-position(draft.start),row.lineHeight);
            }
            if(draft.caret>=start && (draft.caret<at || i===row.lines.length-1 || row.value[at]==='\n')){
              ctx.fillStyle=row.selected?theme.selectedInk:theme.ink;ctx.fillRect(position(draft.caret),y,1,row.lineHeight-2);
            }
            ctx.restore();
          }
          this.caption(line,row.textX,y,width,row.align);
          if(row.underline){
            const len=Math.min(width,ctx.measureText(line).width);
            const x=row.align==='center'?(width-len)/2:row.align==='right'?width-len:0;
            ctx.fillRect(theme.inset+x,y+row.lineHeight-4,len,1);
          }
        }
        y+=row.lineHeight;
        if(y>=this.bottom)break;
      }
    }
    if(this.maxOffset>0){
      const view=this.bottom-this.top,size=Math.max(8,Math.round(view*view/this.contentHeight));
      ctx.fillStyle=theme.divider;ctx.fillRect(w-4,this.top,4,view);
      ctx.fillStyle=theme.titleBottom;ctx.fillRect(w-4,this.top+Math.round(this.offset/this.maxOffset*(view-size)),4,size);
    }
    ctx.restore();
    this.bar(this.bottom,theme.softbar,theme.softTop,theme.softBottom);
    ctx.fillStyle=theme.divider;ctx.fillRect(0,this.bottom,w,1);
    ctx.fillStyle=theme.ink;ctx.font=canvasFont(15,this.fontFamily,1);
    const left=this.menu!==null?'选择':this.order.length>2?'选项':this.commands[this.order[0]]?.label;
    const right=this.menu!==null?'返回':this.order.length>1?this.commands[this.order.at(-1)!].label:'';
    this.caption(left??'',theme.inset,this.bottom+4,w/2-theme.inset*2);
    this.caption(right,w/2+theme.inset,this.bottom+4,w/2-theme.inset*2,'right');
    ctx.restore();
  }

  scroll(pixels:number){
    this.offset=Math.max(0,Math.min(this.maxOffset,this.offset+Math.round(pixels)));
    if(this.screen){this.reportCustomItems();this.paint();}
  }
  private soft(right:boolean){
    if(this.menu!==null){
      const cmd=this.order[this.menu];
      this.menu=null;this.offset=0;this.layout(true);
      if(!right)this.commands[cmd]?.invoke();
    }else if(!right && this.order.length>2){
      this.menu=0;this.offset=0;this.layout(true);
    }else{
      const i=right?this.order.length-1:0;
      if(this.order[i]!==undefined && (!right || i>0))this.commands[this.order[i]].invoke();
    }
  }
  key(code:number,pressed:boolean){
    if(!this.screen)return;
    if(code===-6||code===-7){if(pressed)this.soft(code===-7);return;}
    if(this.menu!==null){
      if(!pressed)return;
      if(code===-5)this.soft(false);
      else if(code===-1||code===-2){
        this.menu=Math.max(0,Math.min(this.order.length-2,this.menu+(code===-1?-1:1)));this.layout(true);
      }
      return;
    }
    if(this.screen.kind==='alert' && (code===-1||code===-2)){
      if(pressed)this.scroll(code===-1?-theme.line:theme.line);
      return;
    }
    const row=this.rows.find(r=>r.selected);
    if(pressed&&code===-5&&!this.commandsOnly&&this.screen.kind!=='list' && !row?.item.defaultCommand && !row?.item.interactive
      && row?.option===undefined && row?.item.kind!=='custom' && !(row&&this.editable(row.item))){
      const ok=this.commands.find(cmd=>cmd.type===4);
      if(ok){ok.invoke();return;}
    }
    if(row && pressed){
      if(code===-5 && this.editable(row.item)){this.events.edit(row.item);return;}
      if(row.item.kind==='gauge'&&row.item.interactive&&(code===-3||code===-4)){
        this.gauge(row.item,(row.item.value??0)+(code===-3?-1:1));return;
      }
      if(row.option!==undefined && (this.screen.kind==='form'||row.item.type===2)){
        if(code===-5){this.choose(row);return;}
        if(code===-1||code===-2){
          const next=row.option+(code===-1?-1:1);
          if(next>=0&&next<(row.item.options?.length??0)){this.choice=next;this.layout(true);return;}
        }
      }
    }
    this.events.key(code,pressed);
  }
  private editable(item:UIItem){return item.kind==='date'||item.kind==='text'&&!(item.constraints!&131072);}
  private choose(row:Row){
    this.choice=row.option!;
    this.events.input({screenId:this.screen!.id,id:row.item.id,index:row.option,
      selected:row.item.type!==2||!row.item.flags?.[row.option!],activate:this.screen!.kind==='list'&&row.item.type===3});
  }
  private gauge(item:UIItem,value:number){
    this.events.input({screenId:this.screen!.id,id:item.id,value:Math.max(0,Math.min(item.maxValue??0,value))});
  }
  customAt(x:number,y:number){
    if(this.menu!==null||y<this.top||y>=this.bottom)return;
    const row=this.rows.find(r=>r.item.kind==='custom'&&x>=r.imageX&&x<r.imageX+(r.item.width??0)
      && y>=this.top+r.imageY-this.offset && y<this.top+r.imageY-this.offset+(r.item.height??0));
    if(row)return {id:row.item.id,x:row.imageX,y:this.top+row.imageY-this.offset};
  }
  tap(x:number,y:number){
    if(!this.screen || x<0 || y<0 || x>=this.width || y>=this.height)return;
    if(y>=this.bottom){this.soft(x>=this.width/2);return;}
    if(y<this.top)return;
    const at=y-this.top+this.offset,row=this.rows.find(r=>at>=r.top && at<r.top+r.height);
    if(!row)return;
    if(this.menu!==null){this.menu=this.order.indexOf(row.item.id);this.soft(false);return;}
    const item=row.item;
    if(this.screen.kind==='form')this.events.input({screenId:this.screen.id,id:item.id,focus:true});
    if(row.option!==undefined)this.choose(row);
    else if(this.editable(item))this.events.edit(item);
    else if(item.kind==='gauge'&&item.interactive)this.gauge(item,Math.round((x-theme.inset)/row.width*(item.maxValue??0)));
    else if(item.appearance&&item.defaultCommand!=null)
      this.events.input({screenId:this.screen.id,id:item.id,activate:true,commandId:item.defaultCommand});
  }
}
