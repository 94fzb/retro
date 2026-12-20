import {midpFont,canvasFont,browserFontFamily} from '../core/handset/font';
import type {UIInput, UIItem, UIScreen} from './ui';
import {controlFor,drawChoiceMark,drawGauge} from './lcdui-controls';

import {lcdLayout as theme,lcdColors,lcdSoftkeyAt,type LcdCommand} from '../core/handset/lcd-ui.js';
export type {LcdCommand} from '../core/handset/lcd-ui.js';
interface LcdEvents {
  painted?():void;
  command(index:number):void;
  input(value:UIInput):void;
  key(code:number,pressed:boolean):void;
  image(id:number):Promise<HTMLCanvasElement|ImageBitmap|undefined>|undefined;
  edit(item:UIItem):void;
  editKey?(code:number):boolean;
}

const negativeCommands = new Set([2,3,6,7]); // BACK, CANCEL, STOP, EXIT
type Row = {item:UIItem; option?:number; labels:string[]; top:number; height:number;
  control:ReturnType<typeof controlFor>; x:number; outerWidth:number; framed:boolean; contentHeight:number;
  value:string; lines:string[]; font:string; lineHeight:number; underline:boolean; align:CanvasTextAlign; selected:boolean;
  image?:HTMLCanvasElement|ImageBitmap; imageX:number; imageY:number; textX:number; width:number};
type Action = {label:string; priority?:number; type?:number; invoke:()=>void};
type Draft = {id:number;value:string;caret:number;start:number};

function wrap(ctx:CanvasRenderingContext2D,text:string,width:number) {
  const lines:string[]=[];
  for(const paragraph of text.split(/\r?\n/)){
    let line='';
    // Keep Latin words together and allow CJK to wrap between characters.
    for(const word of paragraph.match(/\s+|[（《「『]*(?:[A-Za-z0-9]+(?:[.'_-][A-Za-z0-9]+)*|\S)[，。！？、；：）》」』]*/gu)??[]){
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
  private choiceOwner?:number;
  private rows:Row[]=[];
  private menu:number|null=null;
  private popup?:{id:number;index:number;offset:number};
  private offset=0;
  private keyOwners=new Map<number,'local'|'vm'>();
  private contentHeight=0;
  private ctx:CanvasRenderingContext2D;
  private order:number[]=[];
  private overflow?:boolean;
  private customRevision?:number;
  private width:number;
  private fullHeight:number;
  private scale=1;
  private readonly themeObserver:MutationObserver;
  private readonly fontsChanged=()=>{
    if(this.screen)this.layout(false);
  };
  constructor(private canvas:HTMLCanvasElement,private events:Partial<LcdEvents>={},private commandsOnly=false) {
    this.ctx=canvas.getContext('2d')!;
    this.width=canvas.width;
    this.fullHeight=commandsOnly?320:canvas.height;
    this.themeObserver=new MutationObserver(()=>{if(this.screen)this.paint();});
    for(let node:HTMLElement|null=canvas;node;node=node.parentElement){
      this.themeObserver.observe(node,{attributes:true,attributeFilter:['data-theme']});
    }
    canvas.ownerDocument.fonts.addEventListener('loadingdone',this.fontsChanged);
  }
  get height(){return this.commandsOnly && this.menu===null?theme.softbar:this.fullHeight;}
  resize(width:number,height:number,scale:number){
    scale=Math.max(1,Math.min(8,Math.ceil(scale)));
    if(this.width===width && this.fullHeight===height && this.scale===scale)return;
    this.width=width;this.fullHeight=height;this.scale=scale;
    if(this.screen)this.layout(false);
  }
  private get top(){if(this.commandsOnly&&this.menu===null)return 0;return theme.title+(this.menu===null && !this.popup && this.screen?.ticker?theme.ticker:0);}
  private get bottom(){return this.height-theme.softbar;}
  private get maxOffset(){return Math.max(0,this.contentHeight-(this.bottom-this.top));}

  setDraft(draft?:Draft){
    const moved=draft && (draft.id!==this.draft?.id || draft.caret!==this.draft.caret || draft.value!==this.draft.value);
    this.draft=draft;
    if(this.screen)this.layout(false,!!moved);
  }
  update(screen:UIScreen,screenCommands:LcdCommand[]) {
    const commands:Action[]=screenCommands.map((c,i)=>({...c,invoke:()=>this.events.command?.(i)}));
    const selected=screen.kind==='form'?screen.items[screen.selected]:undefined;
    selected?.commands?.forEach(c=>commands.push({label:c.label,invoke:()=>this.events.input?.({
      screenId:screen.id,id:selected.id,activate:true,commandId:c.id,
    })}));
    const changed=screen.id!==this.screen?.id;
    const focusChanged=changed || screen.selected!==this.screen?.selected;
    if(changed){this.menu=null;this.popup=undefined;this.offset=0;this.overflow=undefined;this.visible.clear();this.pictures.clear();}
    if(this.popup){
      const count=screen.items.find(item=>item.id===this.popup!.id && item.type===4)?.options?.length;
      if(count)this.popup.index=Math.min(this.popup.index,count-1);
      else {this.offset=this.popup.offset;this.popup=undefined;}
    }
    const choiceItem=screen.kind==='list'?screen.items[0]:selected;
    if(focusChanged){
      // A tap chooses its option before the VM acknowledges the new Form focus.
      if(changed || this.choiceOwner!==choiceItem?.id)this.choice=Math.max(0,choiceItem?.selected??0);
      this.choiceOwner=choiceItem?.id;
    }
    if(choiceItem?.options)this.choice=Math.min(this.choice,Math.max(0,choiceItem.options.length-1));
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

  private layout(follow:boolean,followCaret=false){
    const screen=this.screen!;
    const pixelWidth=this.width*this.scale, pixelHeight=this.height*this.scale;
    if(this.canvas.width!==pixelWidth)this.canvas.width=pixelWidth;
    if(this.canvas.height!==pixelHeight)this.canvas.height=pixelHeight;
    this.ctx.setTransform(this.scale,0,0,this.scale,0,0);
    const ctx=this.ctx,rows:Row[]=[];
    let y=screen.page?0:1;
    const append=(item:UIItem,text:string,selected:boolean,option?:number)=>{
      const draft=this.draft?.id===item.id?this.draft:undefined;
      const control=controlFor(item,!!this.popup);
      const framed=['field','readonly','popup','button'].includes(control);
      const pad=framed?4:0;
      const markWidth=option!==undefined && (control==='radio'||control==='checkbox')?16:0;
      const label=!this.popup && (option===undefined || option===0 || control==='popup') ? item.label:'';
      const metrics=midpFont((option!==undefined && item.fonts?.[option])||item.font,browserFontFamily);
      const style={font:metrics.css,lineHeight:metrics.height,underline:metrics.underline};
      const align:CanvasTextAlign=(item.layout!&3)===2?'right':(item.layout!&3)===3?'center':'left';
      const imageId=option!==undefined?item.images?.[option]:item.image;
      const image=imageId!=null?this.pictures.get(imageId)?.image:undefined;
      const imageWidth=image?.width??(item.kind==='custom'?item.width??0:0);
      const imageHeight=image?.height??(item.kind==='custom'?item.height??0:0);
      const inner=this.width-2*theme.inset-5;
      const width=Math.max(1,Math.min(inner,(item.preferredSize?.[0]??-1)>=0?item.preferredSize![0]:inner));
      const x=theme.inset+(align==='right'?inner-width:align==='center'?Math.floor((inner-width)/2):0);
      const imageX=option!==undefined?x+pad+markWidth:x+pad+(align==='right'?width-2*pad-imageWidth:align==='center'?Math.floor((width-2*pad-imageWidth)/2):0);
      ctx.font=canvasFont(14,browserFontFamily,1);
      const labels=label?wrap(ctx,label,width):[];
      const imageY=y+4+labels.length*theme.line+pad;
      const textX=x+pad+markWidth+(option!==undefined&&image?imageWidth+4:0);
      const available=Math.max(1,width-(textX-x)-pad-(control==='popup'?14:0));
      ctx.font=style.font;
      let value=draft?.value??text;
      if((item.constraints??0)&65536)value='•'.repeat(value.length);
      const lines=(item.kind==='custom'||item.kind==='image'&&image)?[]:
        item.fitPolicy===2?[value]:wrap(ctx,value,available);
      const body=Math.max(imageHeight,lines.length*style.lineHeight)+(item.kind==='gauge'?9:0);
      const contentHeight=Math.max(body+2*pad,(item.preferredSize?.[1]??0)-labels.length*theme.line-8);
      const height=screen.page?.rowHeight??8+contentHeight+labels.length*theme.line;
      rows.push({item,option,labels,control,x,outerWidth:width,framed,contentHeight,top:y,height,value,lines,...style,align,selected,image,imageX,imageY,textX,width:available});
      y+=height;
    };
    if(this.menu!==null){
      this.order.slice(0,-1).forEach((cmd,index)=>append({id:cmd,label:'',kind:'string'},this.commands[cmd].label,index===this.menu));
    }else if(this.popup){
      const item=screen.items.find(i=>i.id===this.popup!.id)!;
      item.options?.forEach((label,i)=>append(item,label,i===this.popup!.index,i));
    }else{
      screen.items.forEach((item,index)=>{
        if(item.kind==='spacer'){y+=item.height??0;return;}
        const focused=screen.kind==='form'&&index===screen.selected || screen.kind==='textbox';
        if(item.kind==='choice'){
          if(item.type===4){
            const index=Math.max(0,item.selected??0);
            append(item,item.options?.[index]??'',focused,index);
            return;
          }
          if(!item.options?.length){append(item,'',focused);return;}
          item.options.forEach((s,i)=>{
            append(item,s,screen.kind==='list'&&item.type!==2?i===item.selected:(screen.kind==='list'||focused)&&i===this.choice,i);
          });
        }else append(item,item.text||item.alt||'',focused);
      });
    }
    this.rows=rows;this.contentHeight=y>1?y:0;
    const focused=follow&&rows.find(r=>r.selected);
    if(focused){
      const rect=focused.item.traversalRect;
      const top=rect?focused.imageY+rect[1]:focused.top;
      const height=rect?rect[3]:focused.height;
      const end=top+height-(this.bottom-this.top);
      this.offset=Math.max(Math.min(top,end),Math.min(this.offset,Math.max(top,end)));
    }
    if(followCaret && this.draft){
      const row=rows.find(r=>r.item.id===this.draft!.id);
      if(row){
        let at=0,line=0;
        for(const [i,text] of row.lines.entries()){
          const start=row.value.indexOf(text,at);
          if(start>this.draft.caret)break;
          line=i;at=start+text.length;
          if(row.value[at]==='\n')at++;
        }
        const y=row.imageY+line*row.lineHeight;
        this.offset=Math.min(y,Math.max(this.offset,y+row.lineHeight-(this.bottom-this.top)));
      }
    }
    this.offset=Math.min(this.offset,this.maxOffset);
    if(screen.kind==='alert'&&this.menu===null&&this.overflow!==(this.maxOffset>0)){
      this.overflow=this.maxOffset>0;
      this.events.input?.({screenId:screen.id,id:screen.id,overflow:this.overflow});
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
        if(this.visible.get(r.item.id)!==signature)this.events.input?.({screenId:this.screen!.id,id:r.item.id,visible,visibleRect:rect});
      }
    }
    for(const id of this.visible.keys())if(!present.has(id))this.events.input?.({screenId:this.screen!.id,id,visible:false});
    this.visible=present;
  }
  private loadPictures(){
    const used=new Set<number>();
    for(const item of this.screen?.items??[]){
      for(const id of [item.image,...item.images??[]]){
        if(id==null||used.has(id))continue;
        used.add(id);
        const source=this.events.image?.(id);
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
    this.themeObserver.disconnect();
    this.canvas.ownerDocument.fonts.removeEventListener('loadingdone',this.fontsChanged);
    this.keyOwners.clear();this.pictures.clear();this.screen=undefined;
  }
  private caption(text:string,x:number,y:number,width:number,align:CanvasTextAlign='left'){
    const ctx=this.ctx;
    // Browser fallback glyphs can extend above the 'top' baseline.
    // The viewport clips vertically; this clip only bounds the text column.
    ctx.save();ctx.beginPath();ctx.rect(x,0,width,this.height);ctx.clip();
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
    const css=getComputedStyle(this.canvas);
    const color=(role:string,fallback:string)=>css.getPropertyValue('--midp-'+role).trim()||fallback;
    const paper=color('paper',lcdColors.paper), ink=color('ink',lcdColors.ink);
    const accent=color('accent',lcdColors.accent), softInk=color('softkey',accent);
    const barTop=color('bar-top',lcdColors.barTop), barBottom=color('bar-bottom',lcdColors.barBottom);
    const divider=color('divider',lcdColors.divider), selected=color('selection',lcdColors.selection), selectedInk=color('selection-ink',lcdColors.selectionInk);
    const field=color('field',lcdColors.field), focus=color('focus',lcdColors.focus);
    ctx.fillStyle=paper;ctx.fillRect(0,0,w,h);
    if(!this.commandsOnly||this.menu!==null)this.bar(0,theme.title,barTop,barBottom);
    ctx.fillStyle=accent;ctx.font=canvasFont(16,browserFontFamily,1);
    const overlay=this.menu!==null || !!this.popup;
    const title=this.popup?this.rows[0]?.item.label||'选择':this.menu!==null?'选项':screen.title;
    this.caption(title,theme.inset,4,w-theme.inset*2);
    if(this.top>theme.title){
      ctx.fillStyle=barBottom;ctx.fillRect(0,theme.title,w,theme.ticker);
      ctx.fillStyle=ink;ctx.font=canvasFont(13,browserFontFamily,0);this.caption(screen.ticker!,theme.inset,theme.title+1,w-14);
    }
    ctx.save();ctx.beginPath();ctx.rect(0,this.top,w,this.bottom-this.top);ctx.clip();
    for(const row of this.rows){
      const top=this.top+row.top-this.offset;
      if(top+row.height<=this.top || top>=this.bottom)continue;
      const {control,x,outerWidth}=row;
      const highlight=row.selected && (overlay || control==='implicit' || control==='checkbox' || control==='radio');
      ctx.fillStyle=ink;
      let y=top+(screen.page?Math.max(0,Math.floor((row.height-row.lineHeight)/2)):4);
      const width=row.width;
      ctx.font=canvasFont(14,browserFontFamily,1);
      for(const label of row.labels){this.caption(label,x,y,outerWidth,row.align);y+=theme.line;}
      if(highlight){ctx.fillStyle=selected;ctx.fillRect(x-2,y-2,outerWidth+4,row.contentHeight+4);}
      if(row.framed){
        ctx.fillStyle=control==='readonly'?paper:field;ctx.fillRect(x,y,outerWidth,row.contentHeight);
        ctx.strokeStyle=row.selected&&control!=='readonly'?focus:divider;
        ctx.strokeRect(x+.5,y+.5,outerWidth-1,row.contentHeight-1);
        if(control==='popup'){
          const right=x+outerWidth-8,cy=y+row.contentHeight/2;
          ctx.fillStyle=ink;ctx.beginPath();ctx.moveTo(right-4,cy-2);ctx.lineTo(right+4,cy-2);ctx.lineTo(right,cy+2);ctx.fill();
        }
        y+=4;
      }else if(row.selected && (control==='link'||control==='custom'||row.item.interactive)){
        ctx.fillStyle=focus;ctx.fillRect(x-4,y,2,row.contentHeight);
      }
      const foreground=highlight?selectedInk:control==='link'?focus:ink;
      ctx.fillStyle=foreground;
      if(row.option!==undefined && (control==='radio'||control==='checkbox')){
        drawChoiceMark(ctx,x,y+Math.max(0,(row.lineHeight-11)/2),control==='checkbox',!!row.item.flags?.[row.option!],foreground);
      }
      if(row.image)ctx.drawImage(row.image,row.imageX,this.top+row.imageY-this.offset);
      if(control==='gauge'){
        drawGauge(ctx,row.item,x,y+2,width,divider,focus);ctx.fillStyle=foreground;y+=9;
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
              ctx.fillStyle=selected;ctx.fillRect(position(draft.start),y,position(draft.caret)-position(draft.start),row.lineHeight);
            }
            if(draft.caret>=start && (draft.caret<at || i===row.lines.length-1 || row.value[at]==='\n')){
              ctx.fillStyle=highlight?selectedInk:ink;ctx.fillRect(position(draft.caret),y,1,row.lineHeight-2);
            }
            ctx.restore();
          }
          this.caption(line,row.textX,y,width,row.align);
          if(row.underline || control==='link'){
            const len=Math.min(width,ctx.measureText(line).width);
            const x=row.align==='center'?(width-len)/2:row.align==='right'?width-len:0;
            ctx.fillRect(row.textX+x,y+row.lineHeight-3,len,1);
          }
        }
        y+=row.lineHeight;
        if(y>=this.bottom)break;
      }
    }
    if(this.maxOffset>0){
      const view=this.bottom-this.top,size=Math.max(8,Math.round(view*view/this.contentHeight));
      ctx.fillStyle=divider;ctx.fillRect(w-4,this.top,4,view);
      ctx.fillStyle=ink;ctx.fillRect(w-4,this.top+Math.round(this.offset/this.maxOffset*(view-size)),4,size);
    }
    ctx.restore();
    this.bar(this.bottom,theme.softbar,color('softbar-top',barTop),color('softbar-bottom',barBottom));
    ctx.fillStyle=divider;ctx.fillRect(0,this.bottom,w,1);
    ctx.fillStyle=softInk;ctx.font=canvasFont(15,browserFontFamily,1);
    const left=overlay?'选择':this.order.length>2?'选项':this.commands[this.order[0]]?.label;
    const right=overlay?'返回':this.order.length>1?this.commands[this.order.at(-1)!].label:'';
    const indicator=screen.page?.indicator;
    const keyWidth=indicator?w/3:w/2;
    this.caption(left??'',theme.inset,this.bottom+4,keyWidth-theme.inset*2);
    this.caption(right,w-keyWidth+theme.inset,this.bottom+4,keyWidth-theme.inset*2,'right');
    if(indicator){
      ctx.font=canvasFont(12,browserFontFamily);ctx.fillStyle=ink;
      this.caption(indicator,keyWidth,this.bottom+6,keyWidth,'center');
    }
    ctx.restore();
    this.events.painted?.();
  }

  scroll(pixels:number){
    this.offset=Math.max(0,Math.min(this.maxOffset,this.offset+Math.round(pixels)));
    if(this.screen){this.reportCustomItems();this.paint();}
  }
  private soft(right:boolean){
    if(this.popup){
      const row=this.rows[this.popup.index];
      this.offset=this.popup.offset;this.popup=undefined;
      if(!right && row)this.choose(row);
      this.layout(true);
    }else if(this.menu!==null){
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
    if(!pressed){
      const owner=this.keyOwners.get(code);
      this.keyOwners.delete(code);
      if(owner==='vm' || !owner && !this.popup && this.menu===null && code!==-6 && code!==-7)this.events.key?.(code,false);
      return;
    }
    // Focusing the native IME can synchronously release the keypad contact.
    // Register ownership first so that release cannot escape to the VM.
    if(!this.keyOwners.has(code))this.keyOwners.set(code,'local');
    if(!this.press(code)&&this.keyOwners.has(code)){
      this.keyOwners.set(code,'vm');this.events.key?.(code,true);
    }
  }
  private press(code:number):boolean{
    const vertical=code===-1||code===-2;
    if(this.events.editKey?.(code))return true;
    if(code===-6||code===-7){this.soft(code===-7);return true;}
    if(this.popup){
      if(code===-5)this.soft(false);
      else if(vertical){
        this.popup.index=Math.max(0,Math.min(this.rows.length-1,this.popup.index+(code===-1?-1:1)));
        this.layout(true);
      }
      return true;
    }
    if(this.menu!==null){
      if(code===-5)this.soft(false);
      else if(code===-1||code===-2){
        this.menu=Math.max(0,Math.min(this.order.length-2,this.menu+(code===-1?-1:1)));this.layout(true);
      }
      return true;
    }
    const screen=this.screen!;
    if(screen.kind==='alert' && vertical){
      this.scroll(code===-1?-theme.line:theme.line);
      return true;
    }
    const row=this.rows.find(r=>r.selected);
    if(code===-5&&!this.commandsOnly&&screen.kind!=='list' && !row?.item.defaultCommand && !row?.item.interactive
      && row?.option===undefined && row?.item.kind!=='custom' && !(row&&this.editable(row.item))){
      const ok=this.commands.find(cmd=>cmd.type===4);
      if(ok){ok.invoke();return true;}
    }
    if(vertical && row && screen.kind==='form' && row.item.kind!=='custom'){
      const limit=code===-1?row.top:row.top+row.height-(this.bottom-this.top);
      const distance=limit-this.offset;
      if(code===-1?distance<0:distance>0){
        this.scroll(Math.sign(distance)*Math.min(row.lineHeight,Math.abs(distance)));
        return true;
      }
    }
    if(row){
      if(code===-5 && this.editable(row.item)){this.events.edit?.(row.item);return true;}
      if(row.control==='popup'){
        if(code===-5){this.openPopup(row);return true;}
        return false;
      }
      if(row.item.kind==='gauge'&&row.item.interactive&&(code===-3||code===-4)){
        this.gauge(row.item,(row.item.value??0)+(code===-3?-1:1));return true;
      }
      if(row.option!==undefined && (screen.kind==='form'||row.item.type===2)){
        if(code===-5){this.choose(row);return true;}
        if(code===-1||code===-2){
          const next=row.option+(code===-1?-1:1);
          if(next>=0&&next<(row.item.options?.length??0)){this.choice=next;this.layout(true);return true;}
        }
      }
    }
    return false;
  }
  private openPopup(row:Row){
    if(!row.item.options?.length)return;
    this.popup={id:row.item.id,index:Math.max(0,row.item.selected??0),offset:this.offset};
    this.offset=0;this.layout(true);
  }
  private editable(item:UIItem){return item.kind==='date'||item.kind==='text'&&!(item.constraints!&131072);}
  private choose(row:Row){
    this.choice=row.option!;this.choiceOwner=row.item.id;
    this.events.input?.({screenId:this.screen!.id,id:row.item.id,index:row.option,
      selected:row.item.type!==2||!row.item.flags?.[row.option!],activate:this.screen!.kind==='list'&&row.item.type===3});
  }
  private gauge(item:UIItem,value:number){
    this.events.input?.({screenId:this.screen!.id,id:item.id,value:Math.max(0,Math.min(item.maxValue??0,value))});
  }
  customAt(x:number,y:number){
    if(this.menu!==null||y<this.top||y>=this.bottom)return;
    const row=this.rows.find(r=>r.item.kind==='custom'&&x>=r.imageX&&x<r.imageX+(r.item.width??0)
      && y>=this.top+r.imageY-this.offset && y<this.top+r.imageY-this.offset+(r.item.height??0));
    if(row)return {id:row.item.id,x:row.imageX,y:this.top+row.imageY-this.offset};
  }
  tap(x:number,y:number){
    if(!this.screen || x<0 || y<0 || x>=this.width || y>=this.height)return;
    if(y>=this.bottom){
      const key=lcdSoftkeyAt(this.width,this.height,x,y,!!this.screen.page);
      if(key)this.soft(key==='right');
      return;
    }
    if(y<this.top)return;
    const at=y-this.top+this.offset,row=this.rows.find(r=>at>=r.top && at<r.top+r.height);
    if(!row)return;
    if(this.menu!==null){this.menu=this.order.indexOf(row.item.id);this.soft(false);return;}
    if(this.popup){this.popup.index=row.option!;this.soft(false);return;}
    const item=row.item;
    if(this.screen.kind==='form')this.events.input?.({screenId:this.screen.id,id:item.id,focus:true});
    if(row.control==='popup')this.openPopup(row);
    else if(row.option!==undefined)this.choose(row);
    else if(this.editable(item))this.events.edit?.(item);
    else if(item.kind==='gauge'&&item.interactive)this.gauge(item,Math.round((x-row.x)/row.width*(item.maxValue??0)));
    else if(item.defaultCommand!=null)
      this.events.input?.({screenId:this.screen.id,id:item.id,activate:true,commandId:item.defaultCommand});
  }
}
