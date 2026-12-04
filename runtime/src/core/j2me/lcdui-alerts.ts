import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
export function installAlerts(vm: VM,{dirty,items}: {dirty: any; items: any}) {
  const U='javax/microedition/lcdui/',N=(c: string, n: string, d: string, f: NativeMethod)=>vm.native(U+c,n,d,f),O=(c: string)=>vm.object(U+c),text=(v: any)=>v==null?null:typeof v==='string'?v:v.value;
  const isAlert=(s: any)=>s&&vm.instance(s,U+'Alert');
  const dismiss=Object.assign(O('Command'),{label:'',displayLabel:'确定',longLabel:null,type:4,priority:0});
  vm.getClass(U+'Alert').statics.set('DISMISS_COMMANDL'+U+'Command;',dismiss);
  const copyImage=(s: any,image: any)=>{const copy=items.snapshot(image);s.image=image;s.displayImage=copy;dirty();};
  const estimatedHeight=(s: any)=>{
    const font=vm.defaultFont,measure=(t: any)=>vm.findMethod(U+'Font','stringWidth','(Ljava/lang/String;)I').fn(font,[t]);
    const lines=(s.text||'').split('\n').reduce((n: number,t: any)=>n+Math.max(1,Math.ceil(measure(t)/Math.max(1,vm.width-12))),0);
    return 36+lines*18+(s.displayImage?.height||0)+(s.indicator?32:0);
  };
  const timeout=(s: any)=>s.commands.length>1||s.hostOverflow||estimatedHeight(s)>vm.height?-2:s.timeout;
  const arm=(s: any)=>{s.dismissAt=s===vm.screen&&timeout(s)>0?vm.clock+s.timeout:0;};
  const init=(s: any,title: string,value=null,image=null,type=null)=>{Object.assign(s,{title:text(title),text:text(value),alertType:type,timeout:2000,commands:[dismiss],indicator:null});copyImage(s,image);};
  N('Alert','<init>','(Ljava/lang/String;)V',(s,[title])=>init(s,title));
  N('Alert','<init>',`(Ljava/lang/String;Ljava/lang/String;L${U}Image;L${U}AlertType;)V`,(s,a)=>init(s,a[0],a[1],a[2],a[3]));
  N('Alert','getDefaultTimeout','()I',()=>2000);
  N('Alert','setTimeout','(I)V',(s,[ms])=>{if(ms!==-2&&ms<=0)vm.raise('java/lang/IllegalArgumentException');s.timeout=ms;arm(s);});N('Alert','getTimeout','()I',timeout);
  N('Alert','getString','()Ljava/lang/String;',s=>s.text);N('Alert','setString','(Ljava/lang/String;)V',(s,[v])=>{s.text=text(v);arm(s);dirty();});
  N('Alert','getType',`()L${U}AlertType;`,s=>s.alertType);N('Alert','setType',`(L${U}AlertType;)V`,(s,[v])=>{s.alertType=v;dirty();});
  N('Alert','getImage',`()L${U}Image;`,s=>s.image||null);N('Alert','setImage',`(L${U}Image;)V`,(s,[v])=>{copyImage(s,v);arm(s);});
  N('Alert','getIndicator',`()L${U}Gauge;`,s=>s.indicator);
  N('Alert','setIndicator',`(L${U}Gauge;)V`,(s,[g])=>{
    if(g===s.indicator)return;
    if(g&&(g.interactive||g.owner||g.commands?.length||g.commandListener||g.label!=null||g.preferredSize?.some((v: any)=>v!==-1)||g.layout))vm.raise('java/lang/IllegalArgumentException','Invalid Alert indicator');
    if(s.indicator)s.indicator.owner=null;s.indicator=g;if(g)g.owner=s;arm(s);dirty();
  });
  N('Alert','addCommand',`(L${U}Command;)V`,(s,[c])=>{vm.nonnull(c);if(c===dismiss)return;s.commands=s.commands.filter((v: any)=>v!==dismiss);if(!s.commands.includes(c))s.commands.push(c);arm(s);if(s===vm.screen)vm.updateCommands();});
  N('Alert','removeCommand',`(L${U}Command;)V`,(s,[c])=>{if(c===dismiss)return;s.commands=s.commands.filter((v: any)=>v!==c);if(!s.commands.length)s.commands=[dismiss];arm(s);if(s===vm.screen)vm.updateCommands();});
  N('Alert','setCommandListener',`(L${U}CommandListener;)V`,(s,[listener])=>{s.listener=listener;});
  N('Display','setCurrent',`(L${U}Alert;L${U}Displayable;)V`,(_,[alert,next])=>{vm.nonnull(alert);vm.nonnull(next);if(isAlert(next))vm.raise('java/lang/IllegalArgumentException','Next screen must not be an Alert');vm.setScreen(alert,next);});
  vm.alertOverflow=(s: any,value: any)=>{if(isAlert(s)&&typeof value==='boolean'&&s.hostOverflow!==value){s.hostOverflow=value;arm(s);}};
  vm.alertShown=(s: any,old,next)=>{s.next=next??(isAlert(old)?old.next:old);arm(s);};
  const invoke=(s: any,c: any)=>{s.dismissAt=0;if(s.listener)vm.event(s.listener,'commandAction',`(L${U}Command;L${U}Displayable;)V`,[c,s]);else vm.setScreen(s.next||null);};
  vm.highLevelCommand=(command: any)=>{const s=vm.screen;if(!isAlert(s)||!command)return false;invoke(s,command);return true;};
  vm.pollUI=()=>{const s=vm.screen;if(isAlert(s)&&s.dismissAt&&timeout(s)>0&&vm.clock>=s.dismissAt)invoke(s,s.commands[0]);};
  N('AlertType','<init>','()V',()=>{});
  N('AlertType','playSound',`(L${U}Display;)Z`,(s,[display])=>{
    vm.nonnull(display);if(!vm.host.audio)return 0;
    const notes: Record<string,number>={INFO:72,WARNING:67,ERROR:48,ALARM:84,CONFIRMATION:76};if(!(s.name in notes))return 0;
    vm.findMethod('javax/microedition/media/Manager','playTone','(III)V').fn(null,[notes[s.name],160,65]);return 1;
  });
  return {isAlert};
}
