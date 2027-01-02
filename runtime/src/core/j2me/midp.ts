import {repairSpritePalette} from './palette.js';
import {keyedLayer} from './rgb-layer.js';
import {installMicro3D} from './micro3d.js';
import { installM3G } from './m3g.js';
import { installSax } from './sax.js';
import {installOptionalApis} from './optional-apis.js';
import {midpFont as fontSpec} from '../handset/font.js';
export {fontSpec};
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import { Unsupported } from './vm.js';
import { paintCommand, transforms } from '../../platform/drawing.js';
import { installMedia } from './media.js';
import { installLCDUI } from './lcdui.js';
import { installNetwork } from './network.js';
import { installGameLayers } from './game-layers.js';
import { installRMS } from './rms.js';
import { installNokiaGraphics } from './nokia-graphics.js';
import { installFileSystem } from './filesystem.js';
export { validateStores } from './rms.js';

export const gameAction = (key: any) => (({'-1':1,'-2':6,'-3':2,'-4':5,'-5':8,50:1,56:6,52:2,54:5,53:8,49:9,51:10,55:11,57:12} as Record<number,number>)[key] || 0);
export function installMIDP(vm: VM, {width=240,height=320,autoResolution=false,stores={},files={},profile='auto',ringtones=[] as import("./nokia-folders.js").Ringtone[]}={}) {
  const C=(n: string, p?: string | null, i?: string[])=>vm.nativeClass(n,p,i), N=(c: string, n: string, d: string, f: NativeMethod, s=false)=>vm.native(c,n,d,f,s), O=(c: string)=>vm.object(c);
  const U='javax/microedition/lcdui/', M='javax/microedition/midlet/MIDlet', R='javax/microedition/rms/';
  const string=(x: any)=>typeof x==='string'?x:x?.value??'';
  const nokia=profile==='nokia'||(profile==='auto'&&/^"?Nokia/i.test(vm.jar.properties['nokia-platform']||''));
  const softkeys=vm.jar.properties['retro-softkeys'];
  const motoE2=profile==='auto'&&!nokia&&(/^E2$/i.test(vm.jar.properties.term??'')||/MOTO(?:ROLA)?[ -]?E2\b/i.test(vm.jar.properties['midlet-description']??''));
  vm.platform=nokia?'Nokia5310XpressMusic/10.10':'RetroSoftware';
  if(nokia)vm.host.log?.('设备兼容配置：Nokia'+(profile==='auto'?'（依据 JAR 的 Nokia-Platform 声明）':''));
  vm.width=width;vm.height=height;vm.stores=structuredClone(stores);vm.draws=[];vm.keys=new Set();vm.keyLatch=0;vm.paintStarted=0;vm.paintCompleted=0;vm.repaintRequested=false;vm.images=new Map();
  C(M);C(U+'Display');C(U+'Displayable');C(U+'Canvas',U+'Displayable');C(U+'game/GameCanvas',U+'Canvas');
  // Ported games may bundle a FullCanvas subclass with their own key dispatch.
  const fullCanvas='com/nokia/mid/ui/FullCanvas';
  if(!vm.jar.files.has(fullCanvas+'.class')){
    C(fullCanvas, U+'Canvas');
    N(fullCanvas,'<init>','()V',s=>{s.fullScreen=true;});
  }
  C(U+'Graphics');C(U+'Font');C(U+'Image');C(U+'Command');C(U+'CommandListener');
  vm.abstract(U+'CommandListener','commandAction',`(L${U}Command;L${U}Displayable;)V`);
  C(U+'Screen',U+'Displayable');C(U+'Form',U+'Screen');C(U+'List',U+'Screen');C(U+'Item');C(U+'StringItem',U+'Item');
  N(M,'<init>','()V',()=>{});N(M,'notifyDestroyed','()V',()=>vm.exit());
  // Some SEMC suites have the module list in the JAR but its count only in the JAD.
  if(vm.jar.properties.modulecount==null && vm.jar.properties.localindexfile){
    const index=vm.jar.files.get(vm.jar.properties.localindexfile);
    if(index && index.length<=256*1024){
      const count=new TextDecoder().decode(index).match(/^=module=\r?$/gm)?.length;
      if(count)vm.jar.properties.modulecount=String(count);
    }
  }
  N(M,'getAppProperty','(Ljava/lang/String;)Ljava/lang/String;',(_,[v])=>vm.jar.properties[string(v).toLowerCase()]??null);
  N(M,'notifyPaused','()V',()=>{void vibrate(0);vm.paused=true;});
  N(M,'resumeRequest','()V',s=>{
    if(vm.paused && !vm.stopped && s===vm.midlet){
      vm.paused=false;
      vm.event(s,'startApp');
    }
  });
  N(M,'checkPermission','(Ljava/lang/String;)I',(_,[permission])=>{
    vm.nonnull(permission);
    if(['javax.microedition.io.Connector.file.read','javax.microedition.io.Connector.file.write'].includes(string(permission)))return 1;
    if(string(permission)==='javax.microedition.io.Connector.socket')return typeof vm.host.httpSocket==='function'?1:0;
    return ['javax.microedition.io.Connector.http','javax.microedition.io.Connector.https'].includes(string(permission))&&typeof vm.host.http==='function'?1:0;
  });
  installNetwork(vm);installFileSystem(vm,files,nokia?ringtones:undefined);installMedia(vm);
  installOptionalApis(vm);
  installSax(vm);
  N(M,'platformRequest','(Ljava/lang/String;)Z',(_,[url])=>{
    vm.nonnull(url);if(!string(url))return 0;
    // No external application launcher is exposed by the embedded runtime.
    vm.raise('javax/microedition/io/ConnectionNotFoundException','External application launch is unavailable');
  });
  N(U+'Display','getDisplay',`(L${M};)L${U}Display;`,()=>O(U+'Display'),true);
  N(U+'Display','getCurrent',`()L${U}Displayable;`,()=>vm.screen||null);
  // The RM-303's ordinary Nokia Canvas reserves two 23-pixel header rows and 26 for commands.
  const qvgaNokia=nokia && width===240 && height===320;
  const stockScreens=qvgaNokia && vm.jar.properties['nokia-midlet-category']?.toLowerCase()==='application';
  const windowed=qvgaNokia && /\bCanvasHasBackground\b/i.test(vm.jar.properties['nokia-ui-enhancement']||'');
  const contentHeight=(s: any)=>s && !s.fullScreen && (windowed || (stockScreens && vm.instance(s,U+'Screen'))) ? 248 : height;
  const publishWindow=(s: any)=>vm.host.viewport?.(contentHeight(s)===height?null:{height:contentHeight(s),title:s.title||''});
  function sizeScreen(s: any){
    const h=contentHeight(s);
    if(s.sizedHeight===h)return;
    s.sizedHeight=h;vm.event(s,'sizeChanged','(II)V',[width,h]);
  }
  // Track the application's own repaint cadence separately from key redraws.
  let lastRequest=-Infinity, fastUntil=-Infinity, selfPresented=false, screenEpoch=0;
  // Some Canvas subclasses override both accessors with constants.
  // Read only a literal return from the active class, never invoke app code.
  let fixedCanvas:{width:number;height:number}|undefined,homeWidget=false;
  function literalSize(screen:any,name:string){
    const code=vm.findMethod(vm.nameOf(screen),name,'()I')?.code;
    if(code?.length===4 && code[0]===0x11 && code[3]===0xac)return (code[1]<<8)|code[2];
    return 0;
  }
  vm.setScreen=(screen: any,next)=>{
    const old=vm.screen;if(old===screen&&next===undefined)return;vm.screen=screen;
    screenEpoch++;lastRequest=fastUntil=-Infinity;selfPresented=false;
    if(screen&&vm.instance(screen,U+'Alert'))vm.alertShown(screen,old,next);
    fixedCanvas=undefined;
    homeWidget=false;
    if(autoResolution && screen && vm.instance(screen,U+'Canvas')){
      const w=literalSize(screen,'getWidth'),h=literalSize(screen,'getHeight');
      if(w && h)fixedCanvas={width:w,height:h};
      homeWidget=vm.instance(vm.midlet,'com/sonyericsson/homescreen/HomescreenMIDlet');
    }
    if(screen)sizeScreen(screen);
    publishWindow(screen);
    vm.customScreenChanged?.(old);
    vm.host.ui?.(vm.uiModel());
    if(old&&vm.instance(old,U+'Canvas'))vm.event(old,'hideNotify');
    if(screen&&vm.instance(screen,U+'Canvas'))vm.event(screen,'showNotify');
    vm.repaintRequested=true;vm.updateCommands();
  };
  N(U+'Display','setCurrent',`(L${U}Displayable;)V`,(_,[screen])=>vm.setScreen(screen));
  N(U+'Display','callSerially','(Ljava/lang/Runnable;)V',(_,[r])=>vm.event(vm.nonnull(r),'run'));
  N(U+'Display','numColors','()I',()=>16777216);N(U+'Display','isColor','()Z',()=>1);
  // Keep a disabled handset synchronous. Enabled calls suspend only the
  // calling Java thread until the browser reports acceptance or refusal.
  const samsungVibration="com/samsung/util/Vibration";
  if(!vm.jar.files.has(samsungVibration+".class")){
    C(samsungVibration);
    N(samsungVibration,"isSupported","()Z",()=>+(typeof vm.host.vibrate==="function"),true);
    N(samsungVibration,"start","(II)V",(_,[ms])=>{if(ms>0)return vibrate(ms);},true);
  }
  function vibrate(ms:number){
    if(vm.stopped||vm.paused||typeof vm.host.vibrate!=='function'||ms>2000)return;
    return requestPulse(ms);
  }
  async function requestPulse(ms:number){
    try{return (await vm.host.vibrate(ms))===true&&!vm.paused&&!vm.stopped?1:0;}
    catch{return 0;}
  }
  for(const method of ['vibrate','flashBacklight'])N(U+'Display',method,'(I)Z',(_,[duration])=>{
    if(duration<0)vm.raise('java/lang/IllegalArgumentException');
    return method==='vibrate'?vibrate(duration)??0:0;
  });
  N(U+'Display','getColor','(I)I',(_,[role])=>{const colors=[0xffffff,0x000000,0x000080,0xffffff,0xaaaaaa,0x000080];if(role<0||role>=colors.length)vm.raise('java/lang/IllegalArgumentException');return colors[role];});
  N(U+'Display','getBorderStyle','(Z)I',(_,[highlighted])=>highlighted?0:1);
  for(const [name,limit]of [['getBestImageWidth',width],['getBestImageHeight',height]] as const)N(U+'Display',name,'(I)I',(_,[type])=>{if(![1,2,3].includes(type))vm.raise('java/lang/IllegalArgumentException');return type===3?Math.min(64,limit):16;});
  N(U+'Displayable','sizeChanged','(II)V',()=>{});
  N(U+'Displayable','addCommand',`(L${U}Command;)V`,(s,[c])=>{vm.nonnull(c);s.commands||=[];if(!s.commands.includes(c))s.commands.push(c);if(s===vm.screen)vm.updateCommands();});
  N(U+'Displayable','removeCommand',`(L${U}Command;)V`,(s,[c])=>{s.commands=(s.commands||[]).filter((x: number)=>x!==c);if(s===vm.screen)vm.updateCommands();});
  N(U+'Displayable','setCommandListener',`(L${U}CommandListener;)V`,(s,[v])=>{s.listener=v;});
  N(U+'Displayable','getWidth','()I',()=>width);N(U+'Displayable','getHeight','()I',contentHeight);
  N(U+'Displayable','setTitle','(Ljava/lang/String;)V',(s,[v])=>{s.title=string(v);if(s===vm.screen)publishWindow(s);vm.repaintRequested=true;});
  N(U+'Displayable','getTitle','()Ljava/lang/String;',s=>s.title||null);
  N(U+'Displayable','isShown','()Z',s=>s===vm.screen?1:0);
  for(const desc of ['(Ljava/lang/String;II)V','(Ljava/lang/String;Ljava/lang/String;II)V'])N(U+'Command','<init>',desc,(s,args)=>{const [label,longLabel,type,priority]=args.length===3?[args[0],null,args[1],args[2]]:args;vm.nonnull(label);if(type<1||type>8)vm.raise('java/lang/IllegalArgumentException');Object.assign(s,{label:string(label),longLabel:longLabel==null?null:string(longLabel),type,priority});});
  N(U+'Command','getCommandType','()I',s=>s.type);N(U+'Command','getLabel','()Ljava/lang/String;',s=>s.label);N(U+'Command','getLongLabel','()Ljava/lang/String;',s=>s.longLabel??null);N(U+'Command','getPriority','()I',s=>s.priority);
  vm.updateCommands=()=>vm.host.commands?.((vm.screen?.commands||[]).map((c: any)=>({label:c.displayLabel||c.label,type:c.type,priority:c.priority})));
  vm.command=(index: number)=>{
    const s=vm.screen,c=s?.commands?.[index];
    if(vm.highLevelCommand?.(c))return;
    if(c&&s.listener)vm.event(s.listener,'commandAction',`(L${U}Command;L${U}Displayable;)V`,[c,s]);
  };
  const canvas=U+'Canvas';
  vm.abstract(canvas,'paint',`(L${U}Graphics;)V`);
  N(canvas,'<init>','()V',()=>{});N(canvas,'setFullScreenMode','(Z)V',(s,[full])=>{
    s.fullScreen=!!full;
    if(s===vm.screen){sizeScreen(s);publishWindow(s);vm.repaintRequested=true;}
  });
  for(const desc of ['()V','(IIII)V'])N(canvas,'repaint',desc,s=>{
    if(s!==vm.screen)return;
    if(!vm.repaintRequested){
      if(vm.clock-lastRequest<60)fastUntil=vm.clock+250;
      lastRequest=vm.clock;
    }
    vm.repaintRequested=true;
  });
  // MIDP serviceRepaints is a completion barrier, not a one-tick delay.
  N(canvas,'serviceRepaints','()V',(s,a,t)=>{
    if(s===vm.screen&&t!==vm.eventThread&&(vm.repaintRequested||vm.painting))t.waitPaint={screen:s,sequence:vm.paintStarted+(vm.repaintRequested?1:0)};
  });
  for(const name of ['showNotify','hideNotify'])N(canvas,name,'()V',()=>{});
  for(const name of ['keyPressed','keyReleased','keyRepeated'])N(canvas,name,'(I)V',()=>{});
  for(const name of ['pointerPressed','pointerReleased','pointerDragged','sizeChanged'])N(canvas,name,'(II)V',()=>{});
  N(canvas,'getKeyName','(I)Ljava/lang/String;',(_,[key])=>{const name=({'-1':'UP','-2':'DOWN','-3':'LEFT','-4':'RIGHT','-5':'FIRE','-6':'SOFT1','-7':'SOFT2','-21':'SOFT1','-22':'SOFT2'} as Record<number,string>)[key];if(name)return name;if(key>=32&&key<=126)return String.fromCharCode(key);vm.raise('java/lang/IllegalArgumentException');});
  const mappedAction=(key:number)=>((key===-20 && softkeys==='-21,-22')||(key===20 && softkeys==='21,22'))?8:gameAction(key);
  N(canvas,'getGameAction','(I)I',(_,[key])=>mappedAction(key));
  N(canvas,'getKeyCode','(I)I',(_,[action])=>(({1:-1,2:-3,5:-4,6:-2,8:-5,9:49,10:51,11:55,12:57} as Record<number,number>)[action]||0));
  N(canvas,'isDoubleBuffered','()Z',()=>1);
  N(canvas,'hasPointerEvents','()Z',()=>1);N(canvas,'hasPointerMotionEvents','()Z',()=>1);N(canvas,'hasRepeatEvents','()Z',()=>1);
  const gc=U+'game/GameCanvas';
  N(gc,'<init>','(Z)V',(s,[suppress])=>{s.suppress=suppress;});
  N(gc,'getGraphics',`()L${U}Graphics;`,()=>vm.graphics());
  N(gc,'getKeyStates','()I',()=>{let state=vm.keyLatch;for(const k of vm.keys)state|=1<<mappedAction(k);vm.keyLatch=0;return state;});
  // Present frames on a scheduler boundary so frame timing includes the display update.
  for(const desc of ['()V','(IIII)V'])N(gc,'flushGraphics',desc,(screen,args,t)=>{if(screen===vm.screen)selfPresented=true;vm.flush();t.frameYield=true;t.wakeAt=vm.clock+1;});
  N(gc,'paint',`(L${U}Graphics;)V`,()=>{});
  vm.input=(key,pressed: boolean)=>{
    if(vm.stopped||vm.paused||!vm.screen)return;
    const actionKey=key;
    if(key===-5 && (softkeys==='-21,-22'||softkeys==='21,22'))key=softkeys==='21,22'?20:-20;
    if(key===-6||key===-7){
      if(softkeys==='-6,-11'&&key===-7)key=-11;
      else if(softkeys==='21,22')key=15-key;
      else if(softkeys==='-21,-22'||motoE2)key-=15;
    }
    const repeated=pressed&&vm.keys.has(key);
    if(pressed){vm.keys.add(key);const action=gameAction(actionKey);if(action)vm.keyLatch|=1<<action;}else vm.keys.delete(key);
    if(vm.instance(vm.screen,canvas)&&!vm.screen.suppress){
      const screen=vm.screen,epoch=screenEpoch;
      // The same Canvas can alternate between menus and animation. Only
      // ask for a paint after a fresh press, never on auto-repeat or release.
      const refresh=pressed&&!repeated&&!selfPresented?()=>{
        if(epoch===screenEpoch&&vm.screen===screen&&!selfPresented&&vm.clock>=fastUntil&&
           !vm.stopped&&!vm.paused&&!vm.repaintRequested&&!vm.painting)vm.repaintRequested=true;
      }:undefined;
      vm.event(screen,pressed?(repeated?'keyRepeated':'keyPressed'):'keyReleased','(I)V',[key],refresh);
    }
    else vm.highLevelKey?.(key,pressed,repeated);
  };
  vm.pointer=(name: string,x,y)=>{if(vm.screen&&vm.instance(vm.screen,canvas))vm.event(vm.screen,name,'(II)V',[x,y]);};
  const font=U+'Font';
  vm.defaultFont={className:font,face:32,style:0,size:8};
  const staticTextFont={...vm.defaultFont,face:0};
  const inputTextFont={...staticTextFont,size:0};
  N(font,'getDefaultFont',`()L${font};`,()=>vm.defaultFont,true);
  N(font,'getFont',`(III)L${font};`,(_,[face,style,size])=>{if(![0,32,64].includes(face)||(style&~7)||![0,8,16].includes(size))vm.raise('java/lang/IllegalArgumentException');return {className:font,face,style,size};},true);
  N(font,'getFont',`(I)L${font};`,(_,[specifier])=>{if(![0,1].includes(specifier))vm.raise('java/lang/IllegalArgumentException');return specifier===0?staticTextFont:inputTextFont;},true);
  for(const [name,mask]of [['isPlain',0],['isBold',1],['isItalic',2],['isUnderlined',4]] as const)N(font,name,'()Z',s=>(mask?!!(s.style&mask):s.style===0)?1:0);
  const measure=(f: any,s: any)=>vm.host.measureText?vm.host.measureText(fontSpec(f).css,s):Math.ceil([...s].reduce((n,c)=>n+(c.charCodeAt(0)>255?1:.6),0)*fontSpec(f).size);
  N(font,'stringWidth','(Ljava/lang/String;)I',(s,[v])=>Math.ceil(measure(s,string(vm.nonnull(v)))));
  N(font,'charWidth','(C)I',(s,[v])=>Math.ceil(measure(s,String.fromCharCode(v))));
  N(font,'substringWidth','(Ljava/lang/String;II)I',(s,[v,off,len])=>Math.ceil(measure(s,string(v).slice(off,off+len))));
  N(font,'charsWidth','([CII)I',(s,[v,off,len])=>Math.ceil(measure(s,v.data.slice(off,off+len).map((x: number)=>String.fromCharCode(x)).join(''))));
  for(const [method,property]of [['getFace','face'],['getStyle','style'],['getSize','size']] as const)N(font,method,'()I',s=>s[property]);
  N(font,'getHeight','()I',s=>fontSpec(s).height);N(font,'getBaselinePosition','()I',s=>fontSpec(s).baseline);
  const G=U+'Graphics';
  vm.graphics=(image: any)=>({...O(G),color:0,font:vm.defaultFont,tx:0,ty:0,stroke:0,target:image?.id,bounds:image||contentHeight(vm.screen)===height?undefined:[0,0,width,contentHeight(vm.screen)],clip:[0,0,image?.width||width,image?.height||contentHeight(vm.screen)]});
  // MIDP fonts are immutable. Share their descriptor across commands so
  // structured clone only has to serialize it once per frame.
  const fonts=new WeakMap<object,ReturnType<typeof fontSpec>>();
  const draw=(g: any,op: string,args: any)=>{
    if(g.target&&vm.draws.length>=2048&&vm.draws.every((command: any)=>command.target))vm.flush();
    if(vm.draws.length>=20000)throw new Error('单帧绘图指令超过限制');
    let spec=fonts.get(g.font);
    if(!spec){spec=fontSpec(g.font);fonts.set(g.font,spec);}
    const command={op,args,color:g.color,alpha:g.alpha??255,font:spec,style:g.font.style,tx:g.tx,ty:g.ty,stroke:g.stroke,target:g.target,clip:[...g.clip],deviceClip:!g.target&&!g.bounds&&!g.explicitClip};
    if(g.target){const image=vm.images.get(g.target);paintCommand(image.surface.getContext('2d'),command,vm.images.get(args[0])?.surface,vm.host.createCanvas);}
    if(!g.localOnly)vm.draws.push(command);
  };
  let readback: {array:any; target:number; last:any; bytes:Uint8ClampedArray; width:number; height:number}|undefined;
  // Landscape games may draw both the game bounds and a transposed
  // orientation prompt while polling Displayable.getWidth/getHeight.
  let rotations=0,rotationBudget=autoResolution && !windowed && !stockScreens ? 30 : 0;
  const clears=(c:any,w:number,h:number)=>c && !c.target && c.op==='fillRect' &&
    c.args[0]+c.tx===0 && c.args[1]+c.ty===0 && c.args[2]===w && c.args[3]===h &&
    c.clip[0]===0 && c.clip[1]===0 && c.clip[2]===w && c.clip[3]===h;
  vm.flush=()=>{
    readback=undefined;
    if(!vm.draws.length)return;
    const commands=vm.draws;
    vm.draws=[];
    if(fixedCanvas || homeWidget){
      const first=commands.find(c=>!c.target);
      if(first){
        if(fixedCanvas)first.fixedCanvas=fixedCanvas;
        if(homeWidget)first.homeWidget=true;
      }
    }
    vm.host.frame?.(commands);
    if(rotationBudget>0 && !commands[0].target){
      rotationBudget--;
      rotations=clears(commands[0],640,360) && clears(commands[1],360,640)?rotations+1:0;
      if(rotations===3 && vm.screen){
        rotationBudget=0;
        vm.width=width=640;
        vm.height=height=360;
        sizeScreen(vm.screen);
        vm.repaintRequested=true;
      }
    }
  };
  N(G,'setColor','(I)V',(s,[v])=>{s.color=v&0xffffff;s.alpha=255;});
  N(G,'setColor','(III)V',(s,[r,g,b])=>{s.color=((r&255)<<16)|((g&255)<<8)|(b&255);s.alpha=255;});
  N(G,'getColor','()I',s=>s.color);
  N(G,'getRedComponent','()I',s=>s.color>>>16&255);N(G,'getGreenComponent','()I',s=>s.color>>>8&255);N(G,'getBlueComponent','()I',s=>s.color&255);
  N(G,'getGrayScale','()I',s=>Math.floor(((s.color>>>16&255)*76+(s.color>>>8&255)*150+(s.color&255)*29)/255));
  N(G,'getDisplayColor','(I)I',(_,[rgb])=>rgb&0xffffff);
  N(G,'setStrokeStyle','(I)V',(s,[v])=>{if(v!==0&&v!==1)vm.raise('java/lang/IllegalArgumentException');s.stroke=v;});N(G,'getStrokeStyle','()I',s=>s.stroke);
  N(G,'setGrayScale','(I)V',(s,[v])=>{s.color=(v&255)*0x10101;s.alpha=255;});
  N(G,'setFont',`(L${font};)V`,(s,[f])=>{s.font=f||vm.defaultFont;});N(G,'getFont',`()L${font};`,s=>s.font);
  N(G,'translate','(II)V',(s,[x,y])=>{s.tx+=x;s.ty+=y;});N(G,'getTranslateX','()I',s=>s.tx);N(G,'getTranslateY','()I',s=>s.ty);
  N(G,'setClip','(IIII)V',(s,[x,y,w,h])=>{let left=x+s.tx,top=y+s.ty,right=left+Math.max(0,w),bottom=top+Math.max(0,h);if(s.bounds){left=Math.max(0,left);top=Math.max(0,top);right=Math.min(s.bounds[2],right);bottom=Math.min(s.bounds[3],bottom);}s.explicitClip=true;s.clip=[left,top,Math.max(0,right-left),Math.max(0,bottom-top)];});
  N(G,'clipRect','(IIII)V',(s,[x,y,w,h])=>{x+=s.tx;y+=s.ty;const [a,b,c,d]=s.clip,nx=Math.max(x,a),ny=Math.max(y,b);s.explicitClip=true;s.clip=[nx,ny,Math.max(0,Math.min(x+w,a+c)-nx),Math.max(0,Math.min(y+h,b+d)-ny)];});
  for(const [name,i]of [['X',0],['Y',1],['Width',2],['Height',3]] as const)N(G,'getClip'+name,'()I',s=>s.clip[i]-(i===0?s.tx:i===1?s.ty:0));
  for(const op of ['fillRect','drawRect','drawLine'])N(G,op,'(IIII)V',(s,a)=>draw(s,op,a));
  for(const op of ['fillRoundRect','drawRoundRect','fillArc','drawArc','fillTriangle'])N(G,op,'(IIIIII)V',(s,a)=>draw(s,op,a));
  // Nokia UI's polygon drawing is used for Bounce Tales' terrain and ball.
  const DG='com/nokia/mid/ui/DirectGraphics',DU='com/nokia/mid/ui/DirectUtils',DC='com/nokia/mid/ui/DeviceControl';
  C(DG);C(DU);C(DC);
  N(DU,'getDirectGraphics',`(L${G};)L${DG};`,(_,[g])=>({...O(DG),graphics:vm.nonnull(g)}),true);
  N(DC,'setLights','(II)V',(_,[target,level])=>{if(target!==0||level<0||level>100)vm.raise('java/lang/IllegalArgumentException');vm.backlight=level;},true);
  // The browser has no intensity control. Zero strength cancels the motor.
  N(DC,'startVibra','(IJ)V',(_,[strength,duration])=>{
    if(strength<0||strength>100||duration<0n)vm.raise('java/lang/IllegalArgumentException');
    return vibrate(strength?Number(duration):0);
  },true);
  N(DC,'stopVibra','()V',()=>vibrate(0),true);
  N(G,'drawString','(Ljava/lang/String;III)V',(s,[v,x,y,anchor])=>draw(s,'drawString',[string(vm.nonnull(v)),x,y,anchor]));
  N(G,'drawChar','(CIII)V',(s,[v,x,y,anchor])=>draw(s,'drawString',[String.fromCharCode(v),x,y,anchor]));
  N(G,'drawChars','([CIIIII)V',(s,[v,off,len,x,y,anchor])=>draw(s,'drawString',[v.data.slice(off,off+len).map((x: number)=>String.fromCharCode(x)).join(''),x,y,anchor]));
  N(G,'drawSubstring','(Ljava/lang/String;IIIII)V',(s,[v,off,len,x,y,anchor])=>draw(s,'drawString',[string(v).slice(off,off+len),x,y,anchor]));
  const I=U+'Image';
  const createImage=(w: number,h: number,mutable=false)=>{
    if(w<=0||h<=0)vm.raise('java/lang/IllegalArgumentException','Invalid image dimensions');
    if(w*h>4*1024*1024)throw new Error('图片尺寸超过限制');
    if(!vm.host.createCanvas)throw new Unsupported('图片缓冲需要 Canvas 绘图后端');
    vm.allocate(w*h*4);const im={...O(I),width:w,height:h,mutable,surface:vm.host.createCanvas(w,h)};vm.images.set(im.id,im);return im;
  };
  const publish=(im: any)=>{vm.host.image?.(im.id,{width:im.width,height:im.height,rgba:im.surface.getContext('2d').getImageData(0,0,im.width,im.height).data});return im;};
  const decode=async(bytes: Uint8Array<ArrayBuffer>,exception: string)=>{
    if(bytes.length<8)vm.raise(exception,'Invalid image data');
    if(!vm.host.decodeImage)throw new Unsupported('图片解码需要 Canvas 绘图后端');
    // Bound PNG dimensions before asking the browser to decode the payload.
    if(bytes.length>=24&&bytes[0]===137&&bytes[1]===80){const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);if(v.getUint32(16)*v.getUint32(20)>4*1024*1024)throw new Error('图片尺寸超过限制');}
    let bitmap;
    try{bitmap=await vm.host.decodeImage(bytes);}
    catch{
      const repaired=exception==='java/lang/IllegalArgumentException' && repairSpritePalette(bytes);
      if(!repaired)vm.raise(exception,'Invalid image data');
      bytes=repaired;
      try{bitmap=await vm.host.decodeImage(bytes);}catch{vm.raise(exception,'Invalid image data');}
    }
    try{const im=createImage(bitmap.width,bitmap.height);im.surface.getContext('2d').drawImage(bitmap,0,0);vm.host.image?.(im.id,{width:im.width,height:im.height,bytes});return im;}finally{bitmap.close?.();}
  };
  N(I,'createImage',`(II)L${I};`,(_,[w,h])=>{
    const im=createImage(w,h,true),ctx=im.surface.getContext('2d');ctx.fillStyle='#ffffff';ctx.fillRect(0,0,w,h);vm.host.image?.(im.id,{width:w,height:h});return im;
  },true);
  N(DU,'createImage',`(III)L${I};`,(_,[w,h,argb])=>{const im=createImage(w,h,true),ctx=im.surface.getContext('2d');ctx.fillStyle=`rgba(${argb>>>16&255},${argb>>>8&255},${argb&255},${(argb>>>24)/255})`;ctx.fillRect(0,0,w,h);return publish(im);},true);
  N(I,'createImage',`(Ljava/lang/String;)L${I};`,(_,[path])=>{
    const data=vm.jar.files.get(string(vm.nonnull(path)).replace(/^\//,''));if(!data)vm.raise('java/io/IOException','Missing image '+path);
    return decode(data,'java/io/IOException');
  },true);
  N(I,'createImage',`([BII)L${I};`,(_,[data,offset,length])=>{
    vm.nonnull(data);if(offset<0||length<0||offset+length>data.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');
    return decode(new Uint8Array(data.data.slice(offset,offset+length)),'java/lang/IllegalArgumentException');
  },true);
  N(I,'createImage',`(Ljava/io/InputStream;)L${I};`,(_,[stream])=>(function*(): Generator<any, any, any> {const bytes=yield* vm.readStreamBytes(vm.nonnull(stream));return yield {promise:decode(bytes,'java/io/IOException')};})(),true);
  N(I,'createImage',`(L${I};)L${I};`,(_,[source])=>{vm.nonnull(source);if(!source.mutable)return source;const im=createImage(source.width,source.height);im.surface.getContext('2d').drawImage(source.surface,0,0);return publish(im);},true);
  const region=(im: any,x: number,y: number,w: number,h: number,transform: any,empty=false)=>{vm.nonnull(im);if(x<0||y<0||w<(empty?0:1)||h<(empty?0:1)||x+w>im.width||y+h>im.height||!Number.isInteger(transform)||transform<0||transform>7)vm.raise('java/lang/IllegalArgumentException','Invalid image region');};
  const anchor=(value: number)=>{if(value===0)return;const h=value&13,v=value&50;if((value&~63)||![1,4,8].includes(h)||![2,16,32].includes(v))vm.raise('java/lang/IllegalArgumentException','Invalid image anchor');};
  N(I,'createImage',`(L${I};IIIII)L${I};`,(_,[source,x,y,w,h,transform])=>{
    region(source,x,y,w,h,transform);const im=createImage(transform>=4?h:w,transform>=4?w:h),ctx=im.surface.getContext('2d');ctx.transform(...transforms[transform](w,h));ctx.drawImage(source.surface,x,y,w,h,0,0,w,h);return publish(im);
  },true);
  N(I,'getGraphics',`()L${G};`,s=>{if(!s.mutable)vm.raise('java/lang/IllegalStateException','Image is immutable');return vm.graphics(s);});
  N(I,'isMutable','()Z',s=>s.mutable?1:0);
  const arrayRegion=(a: any,offset: number,stride: number,w: number,h: number)=>{vm.nonnull(a);if(w<0||h<0)vm.raise('java/lang/IllegalArgumentException');if(!w||!h)return;const end=offset+(h-1)*stride;if(Math.min(offset,end)<0||Math.max(offset,end)+w>a.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');};
  N(I,'getRGB','([IIIIIII)V',(s,[a,offset,stride,x,y,w,h])=>{
    arrayRegion(a,offset,stride,w,h);if(!w||!h)return;region(s,x,y,w,h,0);const bytes=s.surface.getContext('2d').getImageData(x,y,w,h).data;
    readback=s.mutable && !offset && stride===w && w===s.width && h===s.height && w*h<=65536 &&
      vm.draws.at(-1)?.target===s.id ? {array:a,target:s.id,last:vm.draws.at(-1),bytes,width:w,height:h} : undefined;
    for(let row=0;row<h;row++)for(let col=0;col<w;col++){const i=(row*w+col)*4;a.data[offset+row*stride+col]=(bytes[i+3]<<24)|(bytes[i]<<16)|(bytes[i+1]<<8)|bytes[i+2];}
  });
  N(I,'createRGBImage',`([IIIZ)L${I};`,(_,[a,w,h,alpha])=>{
    arrayRegion(a,0,w,w,h);const im=createImage(w,h),ctx=im.surface.getContext('2d'),data=ctx.createImageData(w,h);
    for(let i=0;i<w*h;i++){const v=a.data[i];data.data[i*4]=v>>>16&255;data.data[i*4+1]=v>>>8&255;data.data[i*4+2]=v&255;data.data[i*4+3]=alpha?v>>>24:255;}ctx.putImageData(data,0,0);return publish(im);
  },true);
  N(U+'Image','getWidth','()I',s=>s.width);N(U+'Image','getHeight','()I',s=>s.height);
  N(G,'copyArea','(IIIIIII)V',(g,[sx,sy,w,h,dx,dy,a])=>{
    if(!g.target)vm.raise('java/lang/IllegalStateException','copyArea requires a mutable Image');
    const im=vm.images.get(g.target);region(im,sx+g.tx,sy+g.ty,w,h,0,true);anchor(a);if(w&&h)draw(g,'copyArea',[sx,sy,w,h,dx,dy,a]);
  });
  // MIDP leaves drawImage-to-self undefined (unlike drawRegion, which rejects it).
  // Old MIDP 1.0 games rely on this; the renderer takes a source snapshot.
  N(G,'drawImage',`(L${I};III)V`,(s,[im,x,y,a])=>{vm.nonnull(im);anchor(a);draw(s,'drawImage',[im.id,im.width,im.height,x,y,a]);});
  N(G,'drawRegion',`(L${I};IIIIIIII)V`,(s,[im,x,y,w,h,t,dx,dy,a])=>{region(im,x,y,w,h,t,true);anchor(a);if(s.target===im.id)vm.raise('java/lang/IllegalArgumentException');if(w&&h)draw(s,'drawRegion',[im.id,x,y,w,h,t,dx,dy,a]);});
  N(G,'drawRGB','([IIIIIIIZ)V',(s,[a,offset,stride,x,y,w,h,alpha])=>{arrayRegion(a,offset,stride,w,h);if(!w||!h)return;
    const pixels=new Int32Array(w*h);
    for(let row=0,dst=0;row<h;row++){
      const start=offset+row*stride;
      for(let col=0;col<w;col++)pixels[dst++]=a.data[start+col];
    }
    const prior=readback;
    readback=undefined;
    const layer=prior && !s.target && !s.localOnly && alpha && !offset && stride===w &&
      prior.array===a && prior.width===w && prior.height===h && prior.last===vm.draws.at(-1)
      ? keyedLayer(vm.draws,prior.target,w,h,prior.bytes,pixels) : undefined;
    draw(s,'drawRGB',[pixels,x,y,w,h,alpha]);
    if(!s.localOnly)vm.draws.at(-1).midpSnapshot=true;
    if(layer)vm.draws.at(-1).rgbLayer=layer;
  });
  installM3G(vm,draw);
  installMicro3D(vm,draw);
  installNokiaGraphics(vm,{draw,arrayRegion,anchor});
  installLCDUI(vm,{gameAction});
  installGameLayers(vm);
  vm.paint=()=>{
    vm.pollUI();
    if(!vm.repaintRequested||vm.painting||!vm.screen||vm.stopped)return;
    if(vm.prepareCustomUI())return;
    vm.repaintRequested=false;
    if(vm.instance(vm.screen,canvas)){
      vm.painting=true;const sequence=++vm.paintStarted;
      const graphics=vm.graphics();
      if(windowed&&!vm.screen.fullScreen)draw(graphics,'clearRect',[0,0,width,contentHeight(vm.screen)]);
      vm.event(vm.screen,'paint',`(L${G};)V`,[graphics],()=>{vm.paintCompleted=sequence;vm.painting=false;vm.flush();});
    }else{
      const model=vm.uiModel();vm.host.ui?.(model);
      // The browser mounts LCDUI above the Canvas. Some MIDlets restore only the changed regions on return.
      if(vm.host.rendersLCDUI){vm.flush();return;}
      const g=vm.graphics(),s=vm.screen;g.color=0xffffff;draw(g,'fillRect',[0,0,width,height]);g.color=0x000080;draw(g,'fillRect',[0,0,width,24]);g.color=0xffffff;draw(g,'drawString',[s.title||'',5,4,20]);
      let y=32;if(model.ticker){g.color=0x000000;draw(g,'drawString',[model.ticker,6,y,20]);y+=24;}for(const item of model.items){
        if(item.kind==='spacer'){y+=item.height;continue;}
        if((item.kind==='image'||item.kind==='custom')&&item.image){const im=vm.images.get(item.image);if(item.label){g.color=0;draw(g,'drawString',[item.label,6,y,20]);y+=18;}const align=item.layout&3,x=align===2?width-6-im.width:align===3?Math.floor((width-im.width)/2):6;draw(g,'drawImage',[im.id,im.width,im.height,x,y,20]);y+=im.height+6;continue;}
        if(item.font)g.font=item.font;else g.font=vm.defaultFont;
        const value=(item.label?item.label+'\n':'')+(item.kind==='choice'?item.options.map((v: any,i: number)=>(item.flags[i]?'[x] ':'[ ] ')+v).join('\n'):item.constraints&65536?'*'.repeat(item.text.length):item.text||'');
        g.color=0x000000;
        for(const line of value.split('\n')){draw(g,'drawString',[line,6,y,20]);y+=18;}
        y+=6;
      }vm.flush();
    }
  };
  installRMS(vm);
}
