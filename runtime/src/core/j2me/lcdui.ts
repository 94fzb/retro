import {midpTextOptions,textCaret,validMidpText} from '../handset/text-input.js';
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import {installCustomItems} from './lcdui-custom.js';
import {installItems} from './lcdui-items.js';
import {installAlerts} from './lcdui-alerts.js';
// MIDP high-level screens. Java owns the state; the host exposes native text input.
export function installLCDUI(vm: VM,{gameAction}: {gameAction: any}) {
  const U='javax/microedition/lcdui/', C=(n: string, p?: string | null)=>vm.nativeClass(U+n,U+(p||'Item'));
  const N=(c: string, n: string, d: string, f: NativeMethod, s=false)=>vm.native(U+c,n,d,f,s), O=(c: string)=>vm.object(U+c);
  const string=(v: any)=>v==null?'':typeof v==='string'?v:v.value;
  const dirty=()=>{vm.repaintRequested=true;};
  const range=(s: any,i: number,insert=false)=>{if(i<0||i>=s.items.length+(insert?1:0))vm.raise('java/lang/IndexOutOfBoundsException');};
  C('TextField');C('TextBox','Screen');C('ChoiceGroup');C('Alert','Screen');C('Gauge');
  vm.nativeClass(U+'Choice');vm.nativeClass(U+'ItemStateListener');vm.nativeClass(U+'AlertType');
  vm.nativeClass(U+'ItemCommandListener');vm.abstract(U+'ItemCommandListener','commandAction',`(L${U}Command;L${U}Item;)V`);
  vm.abstract(U+'ItemStateListener','itemStateChanged',`(L${U}Item;)V`);
  vm.nativeClass(U+'Ticker');
  N('Ticker','<init>','(Ljava/lang/String;)V',(s,[v])=>{s.text=string(vm.nonnull(v));});
  N('Ticker','setString','(Ljava/lang/String;)V',(s,[v])=>{s.text=string(vm.nonnull(v));dirty();});
  N('Ticker','getString','()Ljava/lang/String;',s=>s.text);
  N('Displayable','setTicker',`(L${U}Ticker;)V`,(s,[v])=>{s.ticker=v;dirty();});
  N('Displayable','getTicker',`()L${U}Ticker;`,s=>s.ticker||null);
  for(const c of ['ChoiceGroup','List'])vm.getClass(U+c).interfaces.push(U+'Choice');
  const changed=(s: any)=>{dirty();if(s.owner?.itemListener)vm.event(s.owner.itemListener,'itemStateChanged',`(L${U}Item;)V`,[s]);};
  const validateText=(s:any,value:unknown)=>{
    if(!validMidpText(value,s.maxSize,s.constraints))vm.raise('java/lang/IllegalArgumentException','Invalid text');
  };
  const setText=(s:any,value:string,caret?:number)=>{validateText(s,value);s.text=value;s.caret=textCaret(value,caret);dirty();};
  for(const c of ['TextField','TextBox']){
    N(c,'<init>','(Ljava/lang/String;Ljava/lang/String;II)V',(s,[label,value,maxSize,constraints])=>{
      if(maxSize<=0||(constraints&65535)>5)vm.raise('java/lang/IllegalArgumentException');
      s[c==='TextBox'?'title':'label']=string(label);s.maxSize=Math.min(maxSize,1024*1024);s.constraints=constraints;setText(s,string(value));
    });
    N(c,'getString','()Ljava/lang/String;',s=>s.text);N(c,'setString','(Ljava/lang/String;)V',(s,[v])=>setText(s,string(v)));
    N(c,'size','()I',s=>s.text.length);N(c,'getMaxSize','()I',s=>s.maxSize);N(c,'getCaretPosition','()I',s=>s.caret);
    N(c,'getConstraints','()I',s=>s.constraints);
    N(c,'setConstraints','(I)V',(s,[v])=>{if((v&65535)>5)vm.raise('java/lang/IllegalArgumentException');s.constraints=v;try{validateText(s,s.text);}catch{s.text='';s.caret=0;}dirty();});
    N(c,'setMaxSize','(I)I',(s,[v])=>{if(v<=0)vm.raise('java/lang/IllegalArgumentException');const value=s.text.slice(0,v);validateText(s,value);s.maxSize=Math.min(v,1024*1024);setText(s,value);return s.maxSize;});
    const insert=(s: any,v: any,at: number)=>{at=Math.max(0,Math.min(at,s.text.length));setText(s,s.text.slice(0,at)+v+s.text.slice(at),at+v.length);};
    N(c,'insert','(Ljava/lang/String;I)V',(s,[v,at])=>insert(s,string(vm.nonnull(v)),at));
    N(c,'delete','(II)V',(s,[off,len])=>{if(off<0||len<0||off+len>s.text.length)vm.raise('java/lang/StringIndexOutOfBoundsException');setText(s,s.text.slice(0,off)+s.text.slice(off+len),off);});
    const chars=(a: any,off: number,len: number)=>{vm.nonnull(a);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');return a.data.slice(off,off+len).map((c: any)=>String.fromCharCode(c)).join('');};
    N(c,'setChars','([CII)V',(s,[a,off,len])=>setText(s,a==null?'':chars(a,off,len)));
    N(c,'insert','([CIII)V',(s,[a,off,len,at])=>insert(s,chars(a,off,len),at));
    N(c,'getChars','([C)I',(s,[a])=>{vm.nonnull(a);if(a.data.length<s.text.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');for(let i=0;i<s.text.length;i++)a.data[i]=s.text.charCodeAt(i);return s.text.length;});
    N(c,'setInitialInputMode','(Ljava/lang/String;)V',(s,[v])=>{s.inputMode=string(v);});
  }
  const extras=installItems(vm,{dirty,changed});
  const custom=installCustomItems(vm,{dirty,gameAction});
  const attach=(s: any,v: any)=>{vm.nonnull(v);if(v.owner)vm.raise('java/lang/IllegalStateException','Item already belongs to a Form');v.owner=s;return v;};
  const newString=(label: string,value: any)=>Object.assign(O('StringItem'),{label:string(label),text:string(value)});
  N('Form','<init>','(Ljava/lang/String;)V',(s,[v])=>{s.title=string(v);s.items=[];s.selected=0;});
  N('Form','<init>',`(Ljava/lang/String;[L${U}Item;)V`,(s,[v,items])=>{s.title=string(v);s.items=[];s.selected=0;const values=items?.data||[];for(const item of values){vm.nonnull(item);if(item.owner||values.indexOf(item)!==values.lastIndexOf(item))vm.raise('java/lang/IllegalStateException');}for(const item of values)s.items.push(attach(s,item));});
  N('Form','append','(Ljava/lang/String;)I',(s,[v])=>{s.items.push(attach(s,newString('',vm.nonnull(v))));dirty();return s.items.length-1;});
  N('Form','append',`(L${U}Item;)I`,(s,[v])=>{s.items.push(attach(s,v));dirty();return s.items.length-1;});
  N('Form','append',`(L${U}Image;)I`,(s,[image])=>{vm.nonnull(image);const item=O('ImageItem');vm.findMethod(U+'ImageItem','<init>',`(Ljava/lang/String;L${U}Image;ILjava/lang/String;)V`).fn(item,[null,image,0,null]);s.items.push(attach(s,item));dirty();return s.items.length-1;});
  N('Form','get',`(I)L${U}Item;`,(s,[i])=>{range(s,i);return s.items[i];});N('Form','size','()I',s=>s.items.length);
  N('Form','delete','(I)V',(s,[i])=>{range(s,i);s.items.splice(i,1)[0].owner=null;s.selected=Math.max(0,Math.min(s.selected-(i<s.selected?1:0),s.items.length-1));dirty();});
  N('Form','deleteAll','()V',s=>{for(const item of s.items)item.owner=null;s.items=[];s.selected=0;dirty();});
  N('Form','set',`(IL${U}Item;)V`,(s,[i,item])=>{range(s,i);if(s.items[i]===item)return;attach(s,item);s.items[i].owner=null;s.items[i]=item;dirty();});
  N('Form','insert',`(IL${U}Item;)V`,(s,[i,item])=>{range(s,i,true);s.items.splice(i,0,attach(s,item));if(i<=s.selected&&s.items.length>1)s.selected++;dirty();});
  N('Form','setItemStateListener',`(L${U}ItemStateListener;)V`,(s,[v])=>{s.itemListener=v;});
  const initChoice=(s: any,label: string,type: string)=>{s[vm.instance(s,U+'List')?'title':'label']=string(label);s.type=type;s.items=[];s.flags=[];s.images=[];s.fonts=[];s.fitPolicy=0;s.selected=-1;s.selectCommand=vm.getClass(U+'List').statics.get('SELECT_COMMANDL'+U+'Command;');};
  const choose=(s: any,i: number,selected: any)=>{range(s,i);if(s.type===2)s.flags[i]=!!selected;else if(selected){s.selected=i;s.flags=s.items.map((_: unknown,j: any)=>j===i);}dirty();};
  const choiceOwners=['Choice','ChoiceGroup','List'];
  N('ChoiceGroup','<init>','(Ljava/lang/String;I)V',(s,[v,type])=>{if(![1,2,4].includes(type))vm.raise('java/lang/IllegalArgumentException');initChoice(s,v,type);});
  N('List','<init>','(Ljava/lang/String;I)V',(s,[v,type])=>{if(![1,2,3].includes(type))vm.raise('java/lang/IllegalArgumentException');initChoice(s,v,type);});
  const appendChoice=(s: any,value: any,image: any)=>{s.items.push(string(vm.nonnull(value)));s.images.push(image);s.fonts.push(null);s.flags.push(false);if(s.selected===-1&&s.type!==2)choose(s,0,true);dirty();return s.items.length-1;};
  for(const c of ['ChoiceGroup','List'])N(c,'<init>',`(Ljava/lang/String;I[Ljava/lang/String;[L${U}Image;)V`,(s,[label,type,values,images])=>{
    vm.nonnull(values);if(!(c==='List'?[1,2,3]:[1,2,4]).includes(type)||images&&images.data.length!==values.data.length)vm.raise('java/lang/IllegalArgumentException');
    for(const value of values.data)vm.nonnull(value);initChoice(s,label,type);values.data.forEach((value: any,i: number)=>appendChoice(s,value,images?.data[i]||null));
  });
  for(const c of choiceOwners){
    N(c,'append',`(Ljava/lang/String;L${U}Image;)I`,(s,[v,image])=>appendChoice(s,v,image));
    N(c,'insert',`(ILjava/lang/String;L${U}Image;)V`,(s,[i,value,image])=>{range(s,i,true);vm.nonnull(value);s.items.splice(i,0,string(value));s.images.splice(i,0,image);s.fonts.splice(i,0,null);s.flags.splice(i,0,false);if(s.type!==2){if(s.selected<0)choose(s,0,true);else if(i<=s.selected)s.selected++;}dirty();});
    N(c,'getImage',`(I)L${U}Image;`,(s,[i])=>{range(s,i);return s.images[i]||null;});
    N(c,'getFont',`(I)L${U}Font;`,(s,[i])=>{range(s,i);return s.fonts[i]||extras.itemFont(s);});
    N(c,'setFont',`(IL${U}Font;)V`,(s,[i,font])=>{range(s,i);s.fonts[i]=font;dirty();});
    N(c,'setFitPolicy','(I)V',(s,[policy])=>{if(![0,1,2].includes(policy))vm.raise('java/lang/IllegalArgumentException');s.fitPolicy=policy;dirty();});N(c,'getFitPolicy','()I',s=>s.fitPolicy);
    N(c,'size','()I',s=>s.items.length);N(c,'getString','(I)Ljava/lang/String;',(s,[i])=>{range(s,i);return s.items[i];});
    N(c,'getSelectedIndex','()I',s=>s.type===2?-1:s.selected);
    N(c,'isSelected','(I)Z',(s,[i])=>{range(s,i);return s.flags[i]?1:0;});
    N(c,'setSelectedIndex','(IZ)V',(s,[i,v])=>choose(s,i,v));
    N(c,'getSelectedFlags','([Z)I',(s,[a])=>{vm.nonnull(a);if(a.data.length<s.items.length)vm.raise('java/lang/IllegalArgumentException');let n=0;for(let i=0;i<a.data.length;i++){a.data[i]=s.flags[i]?1:0;n+=a.data[i];}return n;});
    N(c,'setSelectedFlags','([Z)V',(s,[a])=>{vm.nonnull(a);if(a.data.length<s.items.length)vm.raise('java/lang/IllegalArgumentException');if(s.type===2)s.flags=s.items.map((_: unknown,i: number)=>!!a.data[i]);else if(s.items.length)choose(s,Math.max(0,s.items.findIndex((_: unknown,i: number)=>a.data[i])),true);dirty();});
    N(c,'set',`(ILjava/lang/String;L${U}Image;)V`,(s,[i,v,image])=>{range(s,i);s.items[i]=string(vm.nonnull(v));s.images[i]=image;dirty();});
    N(c,'delete','(I)V',(s,[i])=>{range(s,i);s.items.splice(i,1);s.flags.splice(i,1);s.images.splice(i,1);s.fonts.splice(i,1);s.selected=s.type===2||!s.items.length?-1:s.flags.includes(true)?s.flags.indexOf(true):Math.min(i,s.items.length-1);if(s.selected>=0)choose(s,s.selected,true);dirty();});
    N(c,'deleteAll','()V',s=>{s.items=[];s.flags=[];s.images=[];s.fonts=[];s.selected=-1;dirty();});
  }
  const gaugeMax=(s: any,max: number)=>{if(max<=0&&(s.interactive||max!==-1))vm.raise('java/lang/IllegalArgumentException');};
  const gaugeValue=(s: any,value: any)=>{if(s.maxValue===-1){if(value<0||value>3)vm.raise('java/lang/IllegalArgumentException');s.value=value;}else s.value=Math.max(0,Math.min(s.maxValue,value));dirty();};
  N('Gauge','<init>','(Ljava/lang/String;ZII)V',(s,[label,interactive,max,value])=>{s.label=label==null?null:string(label);s.interactive=!!interactive;gaugeMax(s,max);s.maxValue=max;gaugeValue(s,value);});
  N('Gauge','getValue','()I',s=>s.value);N('Gauge','getMaxValue','()I',s=>s.maxValue);N('Gauge','isInteractive','()Z',s=>s.interactive?1:0);
  N('Gauge','setValue','(I)V',(s,[value])=>gaugeValue(s,value));N('Gauge','setMaxValue','(I)V',(s,[max])=>{gaugeMax(s,max);const old=s.maxValue;s.maxValue=max;gaugeValue(s,max===-1||old===-1?0:s.value);});
  N('Display','setCurrentItem',`(L${U}Item;)V`,(_,[item])=>{vm.nonnull(item);if(!item.owner||!vm.instance(item.owner,U+'Form'))vm.raise('java/lang/IllegalStateException');item.owner.selected=item.owner.items.indexOf(item);vm.setScreen(item.owner);dirty();});
  N('List','setSelectCommand',`(L${U}Command;)V`,(s,[v])=>{s.selectCommand=v;});
  vm.getClass(U+'List').statics.set('SELECT_COMMANDL'+U+'Command;',Object.assign(O('Command'),{label:'选择',type:1,priority:0}));
  for(const name of ['INFO','WARNING','ERROR','ALARM','CONFIRMATION'])vm.getClass(U+'AlertType').statics.set(name+'L'+U+'AlertType;',Object.assign(O('AlertType'),{name}));
  installAlerts(vm,{dirty,items:extras});
  N('Display','numAlphaLevels','()I',()=>256);
  const itemModel=(item: any)=>{
    const common={id:item.id,label:item.label||'',layout:item.layout||0,preferredSize:item.preferredSize,commands:(item.commands||[]).map((c: any)=>({id:c.id,label:c.label})),defaultCommand:item.defaultCommand?.id};
    const extra=custom.model(item)||extras.model(item);if(extra)return {...common,...extra};
    if(vm.instance(item,U+'Gauge'))return {...common,id:item.id,kind:'gauge',label:item.label||'',value:item.value,maxValue:item.maxValue,interactive:item.interactive,text:item.maxValue===-1?(item.value<2?'等待中…':'处理中…'):`${item.value} / ${item.maxValue}`};
    if(vm.instance(item,U+'TextField')||vm.instance(item,U+'TextBox'))return {...common,id:item.id,kind:'text',label:item.label||'',text:item.text,maxSize:item.maxSize,constraints:item.constraints,caret:item.caret};
    if(vm.instance(item,U+'ChoiceGroup')||vm.instance(item,U+'List'))return {...common,id:item.id,kind:'choice',label:item.label||'',options:item.items,flags:item.flags,type:item.type,selected:item.selected,images:item.images.map((i: any)=>i?.id||null),fonts:item.fonts.map((f: any)=>f?{size:f.size,style:f.style,face:f.face}:null),fitPolicy:item.fitPolicy};
    return {...common,kind:'string',text:item.text||'',appearance:item.appearance||0,font:extras.fontModel(item)};
  };
  vm.uiModel=()=>{
    const s=vm.screen;if(!s||vm.instance(s,U+'Canvas'))return null;
    const kind=vm.instance(s,U+'TextBox')?'textbox':vm.instance(s,U+'List')?'list':vm.instance(s,U+'Alert')?'alert':'form';
    return {id:s.id,kind,title:s.title||'',ticker:s.ticker?.text||'',selected:s.selected??0,items:kind==='textbox'||kind==='list'?[itemModel(s)]:kind==='alert'?[...(s.displayImage?[{id:s.id,kind:'image',image:s.displayImage.id,label:'',text:''}]:[]),{id:-s.id,kind:'string',text:s.text||'',label:''},...(s.indicator?[itemModel(s.indicator)]:[])]:(s.items||[]).map(itemModel)};
  };
  vm.uiInput=data=>{
    const {screenId,id,value,index,selected,caret,activate,commandId,overflow}=data;
    const s=vm.screen;if(vm.stopped||vm.paused||!s||s.id!==screenId||vm.instance(s,U+'Canvas'))return;
    if(id===s.id&&typeof overflow==='boolean'){vm.alertOverflow(s,overflow);return;}
    const item=id===s.id?s:s.items?.find((item: any)=>item?.id===id);if(!item)return;
    if(item!==s&&custom.input(item,data)&&!activate)return;
    if(activate&&item!==s&&item.commandListener){const c=commandId==null?item.defaultCommand:item.commands?.find((c: any)=>c.id===commandId);if(c)vm.event(item.commandListener,'commandAction',`(L${U}Command;L${U}Item;)V`,[c,item]);return;}
    if(extras.dateInput(item,value))return;
    if(vm.instance(item,U+'Gauge')){
      if(item.interactive&&Number.isInteger(value)){gaugeValue(item,value);changed(item);}
    }else if(vm.instance(item,U+'TextField')||vm.instance(item,U+'TextBox')){
      if(midpTextOptions(item.constraints).readOnly)return;
      // Intermediate text (e.g. '-') stays in the host editor; Java sees valid values only.
      if(!validMidpText(value,item.maxSize,item.constraints)){dirty();return;}
      const nextCaret=textCaret(value,caret);
      if(value===item.text){
        if(nextCaret!==item.caret){item.caret=nextCaret;dirty();}
        return;
      }
      item.text=value;item.caret=nextCaret;changed(item);
    }else if(vm.instance(item,U+'ChoiceGroup')||vm.instance(item,U+'List')){
      if(!Number.isInteger(index)||index<0||index>=item.items.length)return;choose(item,index,selected!==false);changed(item);
      if(activate&&item===s&&s.type===3&&s.listener&&s.selectCommand)vm.event(s.listener,'commandAction',`(L${U}Command;L${U}Displayable;)V`,[s.selectCommand,s]);
    }
  };
  vm.highLevelKey=(key,pressed=true,repeated=false)=>{if(custom.keyInput(key,pressed,repeated)||!pressed)return;const s=vm.screen;if(!s)return;if(vm.instance(s,U+'List')){
    if(key===-1||key===-2){const i=Math.min(s.items.length-1,Math.max(0,(s.selected<0?0:s.selected)+(key===-1?-1:1)));if(i>=0)choose(s,i,true);}
    if(key===-5&&s.listener&&s.selectCommand)vm.event(s.listener,'commandAction',`(L${U}Command;L${U}Displayable;)V`,[s.selectCommand,s]);
  }};

}
