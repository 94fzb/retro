import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
// Standard Form items. Layout sizes are logical phone pixels; Java owns all values.
export function installItems(vm: VM,{dirty,changed}: {dirty: any; changed: any}) {
  const U='javax/microedition/lcdui/',I=U+'Image';
  const N=(c: string, n: string, d: string, f: NativeMethod)=>vm.native(U+c,n,d,f),O=(c: any)=>vm.object(U+c);
  const text=(v: any)=>v==null?null:typeof v==='string'?v:v.value;
  const illegal=(message: string)=>vm.raise('java/lang/IllegalArgumentException',message);
  const instance=(s: any,c: string)=>vm.instance(s,U+c);
  const configurable=(s: any)=>{if(s.owner&&instance(s.owner,'Alert'))vm.raise('java/lang/IllegalStateException','Gauge belongs to an Alert');};
  const appearance=(n: number)=>{if(![0,1,2].includes(n))illegal('Invalid appearance mode');return n;};
  const layout=(n: number)=>{if((n&~0x7f33)!==0)illegal('Invalid layout');return n;};
  const snapshot=(image: any)=>image?vm.findMethod(I,'createImage',`(L${I};)L${I};`).fn(null,[image]):null;
  const setImage=(s: any,image: any)=>{const copy=snapshot(image);s.image=image;s.displayImage=copy;dirty();};
  for(const c of ['ImageItem','Spacer','DateField'])vm.nativeClass(U+c,U+'Item');
  N('Item','setLabel','(Ljava/lang/String;)V',(s,[v])=>{configurable(s);s.label=text(v);dirty();});
  N('Item','getLabel','()Ljava/lang/String;',s=>s.label??null);
  N('Item','setLayout','(I)V',(s,[v])=>{configurable(s);s.layout=layout(v);dirty();});
  N('Item','getLayout','()I',s=>s.layout||0);
  N('Item','setPreferredSize','(II)V',(s,[w,h])=>{configurable(s);if(w< -1||h< -1)illegal('Invalid preferred size');s.preferredSize=[w,h];dirty();});
  N('Item','addCommand',`(L${U}Command;)V`,(s,[c])=>{configurable(s);vm.nonnull(c);s.commands||=[];if(!s.commands.includes(c))s.commands.push(c);dirty();});
  N('Item','removeCommand',`(L${U}Command;)V`,(s,[c])=>{s.commands=(s.commands||[]).filter((v: any)=>v!==c);if(s.defaultCommand===c)s.defaultCommand=null;dirty();});
  N('Item','setDefaultCommand',`(L${U}Command;)V`,(s,[c])=>{configurable(s);s.defaultCommand=c;if(c){s.commands||=[];if(!s.commands.includes(c))s.commands.push(c);}dirty();});
  N('Item','setItemCommandListener',`(L${U}ItemCommandListener;)V`,(s,[v])=>{configurable(s);s.commandListener=v;});
  N('Item','notifyStateChanged','()V',s=>{if(!s.owner||!instance(s.owner,'Form'))vm.raise('java/lang/IllegalStateException','Item has no Form');changed(s);});
  for(const desc of [`(Ljava/lang/String;L${I};ILjava/lang/String;)V`,`(Ljava/lang/String;L${I};ILjava/lang/String;I)V`])N('ImageItem','<init>',desc,(s,[label,image,flags,alt,mode=0])=>{
    const style=appearance(mode),align=layout(flags);Object.assign(s,{label:text(label),alt:text(alt),appearance:style,layout:align});setImage(s,image);
  });
  N('ImageItem','getImage',`()L${I};`,s=>s.image||null);N('ImageItem','setImage',`(L${I};)V`,(s,[image])=>setImage(s,image));
  N('ImageItem','getAltText','()Ljava/lang/String;',s=>s.alt??null);N('ImageItem','setAltText','(Ljava/lang/String;)V',(s,[v])=>{s.alt=text(v);dirty();});
  N('ImageItem','getAppearanceMode','()I',s=>s.appearance);
  const spacer=(s: any,w: number,h: number)=>{if(w<0||h<0)illegal('Invalid spacer size');s.minimumSize=[w,h];dirty();};
  N('Spacer','<init>','(II)V',(s,[w,h])=>spacer(s,w,h));N('Spacer','setMinimumSize','(II)V',(s,[w,h])=>spacer(s,w,h));
  for(const [n,d]of [['setLabel','(Ljava/lang/String;)V'],['addCommand',`(L${U}Command;)V`],['setDefaultCommand',`(L${U}Command;)V`]] as const)N('Spacer',n,d,()=>vm.raise('java/lang/IllegalStateException','Spacer cannot have labels or commands'));
  for(const desc of ['(Ljava/lang/String;Ljava/lang/String;)V','(Ljava/lang/String;Ljava/lang/String;I)V'])N('StringItem','<init>',desc,(s,[label,value,mode=0])=>Object.assign(s,{label:text(label),text:text(value),appearance:appearance(mode)}));
  N('StringItem','setText','(Ljava/lang/String;)V',(s,[v])=>{s.text=text(v);dirty();});N('StringItem','getText','()Ljava/lang/String;',s=>s.text??null);
  const getFont=vm.findMethod(U+'Font','getFont',`(I)L${U}Font;`).fn;
  const staticTextFont=getFont(null,[0]),inputTextFont=getFont(null,[1]);
  const itemFont=(s: any)=>s.font||(instance(s,'StringItem')?staticTextFont:inputTextFont);
  N('StringItem','getAppearanceMode','()I',s=>s.appearance||0);N('StringItem','setFont',`(L${U}Font;)V`,(s,[font])=>{s.font=font;dirty();});N('StringItem','getFont',`()L${U}Font;`,itemFont);

  const mode=(n: number)=>{if(![1,2,3].includes(n))illegal('Invalid date input mode');return n;};
  const parts=(s: any)=>{const d=new Date(s.time+(s.zone.offset==null?0:s.zone.offset*60000)),p=s.zone.offset==null?'get':'getUTC';return (['FullYear','Month','Date','Hours','Minutes'] as const).map(k=>d[`${p}${k}`]() );};
  const timestamp=(s: any,[y,m,d,h,min]: any[])=>{const value=new Date(0),p=s.zone.offset==null?'set':'setUTC';value[`${p}FullYear`](y,m,d);value[`${p}Hours`](h,min,0,0);return value.getTime()-(s.zone.offset==null?0:s.zone.offset*60000);};
  const normalize=(s: any,time: any,changeMode=false)=>{
    if(time==null)return null;
    if(!Number.isFinite(time)||Math.abs(time)>8640000000000000)illegal('Date is outside supported calendar range');
    const p=parts({...s,time});
    if(s.mode===1)p[3]=p[4]=0;
    if(s.mode===2){if(!changeMode&&(p[0]!==1970||p[1]!==0||p[2]!==1))return null;p[0]=1970;p[1]=0;p[2]=1;}
    return timestamp(s,p);
  };
  for(const desc of ['(Ljava/lang/String;I)V','(Ljava/lang/String;ILjava/util/TimeZone;)V'])N('DateField','<init>',desc,(s,[label,inputMode,zone])=>Object.assign(s,{label:text(label),mode:mode(inputMode),zone:zone||{offset:null},time:null}));
  N('DateField','getDate','()Ljava/util/Date;',s=>s.time==null?null:{...vm.object('java/util/Date'),time:s.time});
  N('DateField','setDate','(Ljava/util/Date;)V',(s,[date])=>{s.time=normalize(s,date?.time);dirty();});
  N('DateField','getInputMode','()I',s=>s.mode);N('DateField','setInputMode','(I)V',(s,[value])=>{mode(value);if(value!==s.mode){s.mode=value;s.time=normalize(s,s.time,true);dirty();}});
  const dateText=(s: any)=>{if(s.time==null)return '';const [y,m,d,h,min]=parts(s),pad=(n: number)=>String(n).padStart(2,'0'),day=String(y).padStart(4,'0')+'-'+pad(m+1)+'-'+pad(d),clock=pad(h)+':'+pad(min);return s.mode===1?day:s.mode===2?clock:day+'T'+clock;};
  const dateInput=(s: any,value: any)=>{
    if(!instance(s,'DateField'))return false;
    if(typeof value!=='string')return true;
    let time=null;
    if(value){
      const pattern=s.mode===1?/^(\d{4})-(\d{2})-(\d{2})$/:s.mode===2?/^(\d{2}):(\d{2})$/:/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;
      const match=pattern.exec(value);if(!match)return true;const a=match.slice(1).map(Number),p=s.mode===2?[1970,0,1,...a]:[a[0],a[1]-1,a[2],a[3]||0,a[4]||0];
      if(p[0]<1||p[1]<0||p[1]>11||p[2]<1||p[2]>31||p[3]>23||p[4]>59)return true;
      time=timestamp(s,p);if(parts({...s,time}).some((n,i)=>n!==p[i]))return true;
    }
    if(time!==s.time){s.time=time;changed(s);}return true;
  };
  const fontModel=(s: any)=>{const {face,style,size}=itemFont(s);return {face,style,size};};
  const fontHeight=(s: any)=>vm.findMethod(U+'Font','getHeight','()I').fn(itemFont(s),[]);
  const measure=(s: any,value: any)=>vm.findMethod(U+'Font','stringWidth','(Ljava/lang/String;)I').fn(itemFont(s),[value||'']);
  const size=(s: any)=>{
    if(s.minimumSize)return {minimum:s.minimumSize,preferred:s.minimumSize.map((v: any,i: number)=>Math.max(v,s.preferredSize?.[i]??v))};
    const line=fontHeight(s),max=Math.max(1,vm.width-12),label=s.label?line+3:0;
    let contentWidth,contentHeight;
    if(instance(s,'ImageItem')&&s.displayImage){contentWidth=s.displayImage.width;contentHeight=s.displayImage.height;}
    else if(instance(s,'Gauge')){contentWidth=Math.min(max,120);contentHeight=24;}
    else if(instance(s,'DateField')||instance(s,'TextField')){contentWidth=Math.min(max,160);contentHeight=line+10;}
    else {const value=instance(s,'ImageItem')?s.alt||'':s.text||s.items?.join('\n')||'',lines=value.split('\n');contentWidth=lines.reduce((max: number,v: any)=>Math.max(max,measure(s,v)),0);const wrap=Math.max(1,Math.min(max,s.preferredSize?.[0]>0?s.preferredSize[0]:max));contentHeight=value?lines.reduce((n: number,v: any)=>n+Math.max(1,Math.ceil(measure(s,v)/wrap)),0)*line:0;}
    const minimum=[Math.min(max,Math.max(s.label?measure(s,s.label):0,Math.min(contentWidth,instance(s,'ImageItem')?contentWidth:16))),label+(instance(s,'ImageItem')?contentHeight:Math.min(contentHeight,line+10))];
    const preferred=[Math.max(minimum[0],s.preferredSize?.[0]>=0?s.preferredSize[0]:Math.min(max,Math.max(measure(s,s.label),contentWidth))),Math.max(minimum[1],s.preferredSize?.[1]>=0?s.preferredSize[1]:label+contentHeight)];
    return {minimum,preferred};
  };
  for(const [n,kind,i]of [['getMinimumWidth','minimum',0],['getMinimumHeight','minimum',1],['getPreferredWidth','preferred',0],['getPreferredHeight','preferred',1]] as const)N('Item',n,'()I',s=>size(s)[kind][i]);
  const model=(s: any)=>{
    if(instance(s,'ImageItem'))return {kind:'image',image:s.displayImage?.id,alt:s.alt||'',text:s.alt||'',appearance:s.appearance};
    if(instance(s,'Spacer'))return {kind:'spacer',text:'',width:size(s).preferred[0],height:size(s).preferred[1]};
    if(instance(s,'DateField'))return {kind:'date',text:dateText(s),mode:s.mode};
    return null;
  };
  return {snapshot,model,dateInput,size,fontModel,itemFont};
}
