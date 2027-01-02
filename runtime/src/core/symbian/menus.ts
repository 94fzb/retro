import type {SymbianKey} from './input';
import type {SettingFrame} from './setting-display';
import {Reader} from './setting-resources';

// EIKON.RH MENU_BAR / MENU_TITLE and MENU_PANE / MENU_ITEM. The bitmap
// fields and extension link are present even for plain text commands.
function decoration(r:Reader){
  r.text();r.word();r.word();r.link();
}
export function readMenuBar(data:Uint8Array){
  const r=new Reader(data);
  const titles=r.array(18,()=>{
    const pane=r.link(),label=r.text(),flags=r.link();
    decoration(r);
    return {pane,label,flags};
  });
  r.link();r.done();
  return titles;
}
export function readMenuPane(data:Uint8Array){
  const r=new Reader(data);
  const items=r.array(23,()=>{
    const command=r.link()|0,cascade=r.link(),flags=r.link(),label=r.text(),extra=r.text();
    decoration(r);
    return {command,cascade,flags,label,extra};
  });
  r.link();r.done();
  return items;
}

type Item=ReturnType<typeof readMenuPane>[number];
type Pane={id:number;items:Item[];frame:SettingFrame};
type Initialize=(id:number)=>Promise<void>;

/** Eikon options menu. Let the application update each pane before hiding
 * dimmed entries. Menu navigation never delivers the same key to the view. */
export class OptionsMenu {
  private readonly stack:Pane[]=[];
  private editing?:Item[];
  constructor(private readonly resource:(id:number)=>Uint8Array){}

  get frame(){return this.stack.at(-1)?.frame;}
  get initializing(){return !!this.editing;}

  async open(bar:number,initialize:Initialize){
    if(!bar||this.frame||this.editing)return false;
    const titles=readMenuBar(this.resource(bar)).filter(t=>t.pane&&!(t.flags&1));
    if(!titles.length)return false;
    if(titles.length===1)await this.expand(titles[0].pane,titles[0].label||'选项',initialize);
    else this.push(0,'选项',titles.map(({pane,label})=>({command:0,cascade:pane,label,flags:0,extra:''})));
    return true;
  }

  private push(id:number,title:string,items:Item[]){
    if(!items.length)return;
    const rows=items.map(({label,extra,cascade,flags})=>({
      label:(flags&0x80?'✓ ':'')+label+(cascade?'  ›':''),value:extra,
    }));
    this.stack.push({id,items,frame:{title,rows,selected:0,buttons:['选择',this.frame?'返回':'取消']}});
  }

  private async expand(id:number,title:string,initialize:Initialize){
    if(this.editing||this.stack.length>=16||this.stack.some(pane=>pane.id===id))
      throw Error('S60 菜单嵌套无效');
    const items=readMenuPane(this.resource(id));
    this.editing=items;
    try{await initialize(id);}
    finally{this.editing=undefined;}
    this.push(id,title,items.filter(item=>!(item.flags&1)));
  }

  // CEikMenuPane operations are scoped to the DynInitMenuPaneL callback.
  add(command:number,cascade:number,flags:number,label:string){
    if(!this.editing||this.editing.length>=1024)return;
    this.editing.push({command,cascade,flags,label,extra:''});
    return 0;
  }
  setDimmed(command:number,dimmed:boolean){
    const item=this.editing?.find(item=>item.command===command);
    if(!item)return;
    item.flags=dimmed?item.flags|1:item.flags&~1;
    return 0;
  }
  deleteRange(first:number,last:number){
    if(!this.editing||first<0||last<first||last>=this.editing.length)return;
    this.editing.splice(first,last-first+1);
    return 0;
  }

  async key(key:SymbianKey,initialize:Initialize){
    const pane=this.stack.at(-1);
    if(!pane)return;
    const {items,frame}=pane;
    if(key==='SoftRight'||key==='ArrowLeft'){
      this.stack.pop();
    }else if(key==='ArrowUp'||key==='ArrowDown'){
      frame.selected=(frame.selected+items.length+(key==='ArrowUp'?-1:1))%items.length;
    }else if(key==='SoftLeft'||key==='Enter'||key==='ArrowRight'){
      const item=items[frame.selected];
      if(item.cascade)await this.expand(item.cascade,item.label,initialize);
      else if(key!=='ArrowRight'){
        this.stack.length=0;
        return item.command;
      }
    }
  }
}
