import type {KeyProfile} from './profiles';

// Use lower release thresholds so a resting thumb near the dead zone won't chatter.
function stick(value:number,previous:number) {
  if(value>=(previous===1 ? 0.35 : 0.55))return 1;
  if(value<=(previous===-1 ? -0.35 : -0.55))return -1;
  return 0;
}

export function watchGamepads(root:HTMLElement,profile:KeyProfile,secondary:string,
  press:(source:string,key:string)=>void,release:(source:string)=>void) {
  const doc=root.ownerDocument;
  if(!doc.defaultView?.navigator.getGamepads)return;
  const win=doc.defaultView;
  const buttons:[number,string][]=profile==='nes'
    ? [[0,'A'],[1,'B'],[8,'Select'],[9,'Start']]
    : [[0,'Enter'],[1,secondary],[4,'SoftLeft'],[5,'SoftRight']];
  const pads=new Map<number,{x:number;y:number;prefix:string;held:Set<string>;next:Set<string>}>();
  let frame:number|undefined;

  function focused() {
    const target=doc.activeElement;
    if(doc.hidden||!doc.hasFocus()||!target||!root.contains(target))return false;
    if(target.closest('.retro-player')!==root.closest('.retro-player'))return false;
    const control=target.closest('dialog, [role="dialog"], input, select, textarea, [contenteditable], [role="textbox"], [role="combobox"], [role="slider"], button:not([data-contact])');
    return !root.contains(control);
  }
  function disconnect(index:number) {
    const pad=pads.get(index);
    if(!pad)return;
    pads.delete(index);
    for(const key of pad.held)release(pad.prefix+key);
  }
  function stop() {
    if(frame!==undefined)win.cancelAnimationFrame(frame);
    frame=undefined;
    for(const index of pads.keys())disconnect(index);
  }
  function sync(index:number,pad:Gamepad) {
    let state=pads.get(index);
    if(!state){
      state={x:0,y:0,prefix:'gamepad:'+index+':',held:new Set(),next:new Set()};
      pads.set(index,state);
    }
    state.x=stick(pad.axes[0],state.x);
    state.y=stick(pad.axes[1],state.y);
    // Prefer the D-pad on each axis when it disagrees with the stick.
    const x=pad.buttons[14]?.pressed?-1:pad.buttons[15]?.pressed?1:state.x;
    const y=pad.buttons[12]?.pressed?-1:pad.buttons[13]?.pressed?1:state.y;
    const {next,held,prefix}=state;
    next.clear();
    if(x)next.add(x<0?'ArrowLeft':'ArrowRight');
    if(y)next.add(y<0?'ArrowUp':'ArrowDown');
    for(const [i,key] of buttons)if(pad.buttons[i]?.pressed)next.add(key);
    state.next=held;
    state.held=next;
    for(const key of held)if(!next.has(key))release(prefix+key);
    for(const key of next)if(!held.has(key))press(prefix+key,key);
  }
  function poll() {
    frame=undefined;
    if(!focused())return stop();
    let devices:(Gamepad|null)[];
    try { devices=win.navigator.getGamepads(); }
    catch { return stop(); } // An embedded player can be denied by Permissions Policy.
    for(const index of pads.keys()){
      const pad=devices[index];
      if(!pad?.connected || pad.mapping!=='standard')disconnect(index);
    }
    for(const pad of devices)if(pad?.connected&&pad.mapping==='standard')sync(pad.index,pad);
    if(pads.size&&frame===undefined)frame=win.requestAnimationFrame(poll);
  }
  function start(){
    if(frame===undefined&&focused())frame=win.requestAnimationFrame(poll);
  }
  const disconnected=(event:GamepadEvent)=>disconnect(event.gamepad.index);
  const visibility=()=>doc.hidden?stop():start();
  root.addEventListener('focusin',start);
  root.addEventListener('focusout',stop);
  win.addEventListener('focus',start);
  win.addEventListener('blur',stop);
  win.addEventListener('gamepadconnected',start);
  win.addEventListener('gamepaddisconnected',disconnected);
  doc.addEventListener('visibilitychange',visibility);
  start();
  return ()=>{
    stop();
    root.removeEventListener('focusin',start);
    root.removeEventListener('focusout',stop);
    win.removeEventListener('focus',start);
    win.removeEventListener('blur',stop);
    win.removeEventListener('gamepadconnected',start);
    win.removeEventListener('gamepaddisconnected',disconnected);
    doc.removeEventListener('visibilitychange',visibility);
  };
}
