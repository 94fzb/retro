import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
// CustomItem callbacks run on the LCDUI event thread, including Java overrides.
export function installCustomItems(vm: VM,{dirty,gameAction}: {dirty: any; gameAction: any}) {
  const U='javax/microedition/lcdui/',C=U+'CustomItem',G=U+'Graphics',D='retro/runtime/CustomItemEvent';
  const N=(name: string, desc: string, fn: NativeMethod)=>vm.native(C,name,desc,fn);
  const isCustom=(s: any)=>!!s&&vm.instance(s,C);
  const state=(s: any)=>s.custom||=( {version:0,measured:-1,width:0,height:0,revision:0,hostVisible:vm.host.ui?false:undefined} );
  const invoke=(self: any,name: string,desc='()V',args: any[]=[])=>({self,name,desc,args});
  const current=(s: any)=>s.owner===vm.screen&&s.owner?.items?.includes(s);
  const visible=(s: any)=>current(s)&&state(s).hostVisible!==false;
  const items=()=>vm.screen&&vm.instance(vm.screen,U+'Form')?vm.screen.items:[];
  const selected=()=>items()[vm.screen?.selected];
  const key=(s: any)=>JSON.stringify([s.label,s.preferredSize,s.layout,vm.width]);
  const labelHeight=(s: any)=>s.label?vm.findMethod(U+'Font','getHeight','()I').fn(vm.defaultFont,[])+3:0;
  const extent=(n: number)=>Math.max(0,Math.min(4096,Number.isFinite(n)?Math.trunc(n):0));
  let focused: any=null,pending=false,surfaceBytes=0;
  const shown=new Set();
  vm.nativeClass(C,U+'Item');vm.nativeClass(D);
  vm.native(D,'run','()V',s=>s.job());
  const enqueue=(job: unknown,done=dirty)=>vm.event(Object.assign(vm.object(D),{job}),'run','()V',[],done);
  N('<init>','(Ljava/lang/String;)V',(s,[label])=>{s.label=label==null?null:typeof label==='string'?label:label.value;state(s);});
  for(const [name,desc]of [['getMinContentWidth','()I'],['getMinContentHeight','()I'],['getPrefContentWidth','(I)I'],['getPrefContentHeight','(I)I'],['paint',`(L${G};II)V`]] as const)vm.abstract(C,name,desc);
  for(const name of ['showNotify','hideNotify','traverseOut'])N(name,'()V',()=>{});
  for(const name of ['keyPressed','keyReleased','keyRepeated'])N(name,'(I)V',()=>{});
  for(const name of ['pointerPressed','pointerReleased','pointerDragged','sizeChanged'])N(name,'(II)V',()=>{});
  N('traverse','(III[I)Z',()=>0);
  N('getInteractionModes','()I',()=>255);
  N('getGameAction','(I)I',(_,[code])=>{if(!(code>=32&&code<=126)&&!(code>=-7&&code<=-1))vm.raise('java/lang/IllegalArgumentException','Invalid key code');return gameAction(code);});
  N('invalidate','()V',s=>{state(s).version++;dirty();});
  const repaint=(s: any,rect?: any)=>{
    if(!visible(s))return;const c=state(s);
    if(!rect){c.repaint=true;dirty();return;}
    const [x,y,w,h]=rect;if(w<=0||h<=0)return;
    const left=Math.max(0,x),top=Math.max(0,y),right=Math.min(c.width,x+w),bottom=Math.min(c.height,y+h);
    if(right<=left||bottom<=top)return;
    if(c.repaint!==true){const old=c.repaint||[left,top,right,bottom];c.repaint=[Math.min(left,old[0]),Math.min(top,old[1]),Math.max(right,old[2]),Math.max(bottom,old[3])];}dirty();
  };
  N('repaint','()V',s=>repaint(s));N('repaint','(IIII)V',(s,args)=>repaint(s,args));
  function* measure(s: any): Generator<any, any, any> {
    const c=state(s),version=c.version,signature=key(s),label=labelHeight(s),limit=Math.max(1,vm.width-12);
    const minW=extent(yield invoke(s,'getMinContentWidth','()I')),minH=extent(yield invoke(s,'getMinContentHeight','()I'));
    const height=s.preferredSize?.[1]>=0?Math.max(minH,s.preferredSize[1]-label):-1;
    const prefW=extent(yield invoke(s,'getPrefContentWidth','(I)I',[height]));
    const width=Math.min(limit,Math.max(minW,s.preferredSize?.[0]>=0?s.preferredSize[0]:s.layout&2048?limit:prefW));
    const prefH=extent(yield invoke(s,'getPrefContentHeight','(I)I',[width]));
    c.metrics={minimum:[Math.min(limit,minW),minH+label],preferred:[width,Math.min(4096,Math.max(minH,height>=0?height:prefH))+label]};
    c.signature=signature;c.measured=version;return c.metrics;
  }
  for(const [name,kind,axis]of [['getMinimumWidth','minimum',0],['getMinimumHeight','minimum',1],['getPreferredWidth','preferred',0],['getPreferredHeight','preferred',1]] as const)N(name,'()I',s=>(function*(){return (yield* measure(s))[kind][axis];})());
  const release=(s: any)=>{const c=state(s);if(!c.image)return;surfaceBytes-=c.image.width*c.image.height*4;vm.images.delete(c.image.id);vm.host.image?.(c.image.id,{width:0,height:0,release:true});c.image.surface.width=0;c.image.surface.height=0;c.image=null;};
  const surface=(s: any)=>{
    const c=state(s);if(c.image&&c.image.width===c.width&&c.image.height===c.height)return c.image;
    release(s);const bytes=c.width*c.height*4;if(surfaceBytes+bytes>8*1024*1024)vm.raise('java/lang/OutOfMemoryError','CustomItem buffers exceed 8 MiB');
    const image={id:c.imageId||=(vm.nextId++),width:c.width,height:c.height,surface:vm.host.createCanvas(c.width,c.height)};
    c.image=image;surfaceBytes+=bytes;vm.images.set(image.id,image);return image;
  };
  function* leave(){const old=focused;focused=null;if(old)yield invoke(old,'traverseOut');}
  function* traverse(s: any,direction: any): Generator<any, any, any> {
    const c=state(s),rect=vm.array('I',4);rect.data=[...(c.visibleRect||[0,0,Math.min(c.width,vm.width-12),Math.min(c.height,vm.height-40)])];
    const accepted=yield invoke(s,'traverse','(III[I)Z',[direction,Math.max(1,vm.width-12),Math.max(1,vm.height-40),rect]);
    if(accepted&&current(s)){c.traversalRect=rect.data.map((n,i)=>i<2?n:Math.max(0,n));c.traversalRevision=(c.traversalRevision||0)+1;dirty();}
    return !!accepted;
  }
  function* focus(s: any,direction=0){
    if(focused===s)return;
    yield* leave();
    if(isCustom(s)&&visible(s)){focused=s;state(s).traversalVersion=state(s).version;yield* traverse(s,direction);}
  }
  function* sync(){
    if(focused&&(!visible(focused)||selected()!==focused))yield* leave();
    for(const s of [...shown])if(!visible(s)){
      shown.delete(s);state(s).pointerDown=false;yield invoke(s,'hideNotify');release(s);
    }
    for(const s of items().filter(isCustom)){
      if(!current(s))continue;const c=state(s);
      if(c.measured!==c.version||c.signature!==key(s))yield* measure(s);
      if(!current(s))continue;
      const [w,totalH]=c.metrics.preferred,h=Math.max(0,totalH-labelHeight(s));
      if(w!==c.width||h!==c.height||!c.sized){c.width=w;c.height=h;c.sized=true;c.repaint=true;c.traversalVersion=-1;yield invoke(s,'sizeChanged','(II)V',[w,h]);}
      if(visible(s)&&!shown.has(s)){shown.add(s);c.repaint=true;yield invoke(s,'showNotify');}
    }
    const target=isCustom(selected())&&visible(selected())?selected():null;
    if(target!==focused)yield* focus(target);
    else if(target&&state(target).traversalVersion!==state(target).version){state(target).traversalVersion=state(target).version;yield* traverse(target,0);}
    for(const s of [...shown]){
      const c=state(s);if(!visible(s)||!c.repaint||!c.width||!c.height)continue;
      const rect=c.repaint===true?[0,0,c.width,c.height]:c.repaint;c.repaint=false;
      const image=surface(s),g=vm.graphics(image);g.localOnly=true;g.bounds=[0,0,c.width,c.height];g.clip=[rect[0],rect[1],rect[2]-rect[0],rect[3]-rect[1]];
      yield invoke(s,'paint',`(L${G};II)V`,[g,c.width,c.height]);
      if(visible(s)){vm.host.image?.(image.id,{width:image.width,height:image.height,rgba:image.surface.getContext('2d').getImageData(0,0,image.width,image.height).data});c.revision++;}
    }
  }
  const workNeeded=()=>[...shown].some(s=>!visible(s))||focused!==(isCustom(selected())&&visible(selected())?selected():null)||items().filter(isCustom).some((s: any)=>{
    const c=state(s);return c.measured!==c.version||c.signature!==key(s)||visible(s)&&(!shown.has(s)||!!c.repaint&&c.width>0&&c.height>0||focused===s&&c.traversalVersion!==c.version);
  });
  vm.prepareCustomUI=()=>{
    if(pending)return true;if(!workNeeded())return false;pending=true;
    enqueue(sync,()=>{pending=false;dirty();});return true;
  };
  // Screen and ownership changes must also reconcile hidden controls when switching to Canvas.
  vm.customScreenChanged=old=>{if(vm.host.ui&&old!==vm.screen)for(const s of old?.items||[])if(isCustom(s))state(s).hostVisible=false;if(!pending&&workNeeded()){pending=true;enqueue(sync,()=>{pending=false;dirty();});}};
  const move=function*(screen: any,direction: any){
    const all=screen.items,index=screen.selected,step=direction===1||direction===2?-1:1;
    for(let i=index+step;i>=0&&i<all.length;i+=step){
      if(vm.instance(all[i],U+'Spacer'))continue;
      screen.selected=i;yield* focus(isCustom(all[i])?all[i]:null,direction);dirty();return;
    }
  };
  const keyInput=(code: number,pressed: boolean,repeated: boolean)=>{
    const screen=vm.screen;if(!screen||!vm.instance(screen,U+'Form'))return false;
    enqueue(function*(){
      if(vm.screen!==screen||vm.stopped||vm.paused)return;
      yield* sync();if(vm.screen!==screen)return;const s=selected();
      if(code>=-4&&code<=-1){if(pressed){const direction=gameAction(code);if(!isCustom(s)||!visible(s)||!(yield* traverse(s,direction)))if(vm.screen===screen)yield* move(screen,direction);}return;}
      if(pressed&&s&&vm.instance(s,U+'TextField')&&(code>=48&&code<=57||code===35&&(s.constraints&65535)===5)){
        const at=s.caret??s.text.length, ch=code===35?'.':String.fromCharCode(code);
        vm.uiInput({screenId:screen.id,id:s.id,value:s.text.slice(0,at)+ch+s.text.slice(at),caret:at+1});
        return;
      }
      if(pressed&&code===-5&&s?.defaultCommand&&s.commandListener)yield invoke(s.commandListener,'commandAction',`(L${U}Command;L${U}Item;)V`,[s.defaultCommand,s]);
      else if(isCustom(s)&&visible(s))yield invoke(s,pressed?(repeated?'keyRepeated':'keyPressed'):'keyReleased','(I)V',[code]);
    });return true;
  };
  const input=(s: any,data: any)=>{
    if(data.focus){const screen=vm.screen;screen.selected=screen.items.indexOf(s);dirty();return true;}
    if(!isCustom(s))return false;
    const c=state(s);
    if(typeof data.visible==='boolean'){
      if(c.hostVisible!==data.visible){c.hostVisible=data.visible;dirty();}
      if(Array.isArray(data.visibleRect)&&data.visibleRect.length===4&&data.visibleRect.every(Number.isFinite))c.visibleRect=data.visibleRect.map(Math.trunc);
      return true;
    }
    if(!['pointerPressed','pointerDragged','pointerReleased'].includes(data.pointer)||!Number.isFinite(data.x)||!Number.isFinite(data.y))return true;
    const screen=vm.screen,x=Math.trunc(data.x),y=Math.trunc(data.y);
    enqueue(function*(){
      if(vm.screen!==screen||!visible(s)||vm.stopped||vm.paused)return;
      if(data.pointer==='pointerPressed'){
        if(x<0||y<0||x>=c.width||y>=c.height)return;
        screen.selected=screen.items.indexOf(s);yield* sync();if(!visible(s))return;c.pointerDown=true;
      }else if(!c.pointerDown)return;
      if(data.pointer==='pointerReleased')c.pointerDown=false;
      yield invoke(s,data.pointer,'(II)V',[x,y]);
    });return true;
  };
  const model=(s: any)=>{if(!isCustom(s))return null;const c=state(s);return {kind:'custom',width:c.width,height:c.height,image:c.image?.id,revision:c.revision,traversalRect:c.traversalRect,traversalRevision:c.traversalRevision};};
  return {isCustom,model,input,keyInput};
}
