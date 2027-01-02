import {useCallback,useEffect,useLayoutEffect,useRef,type ButtonHTMLAttributes,type HTMLAttributes,type PointerEvent,type RefObject} from 'react';
import {defaultKey,type PlayerKeyboard} from './keyboard';
import {watchGamepads} from './gamepad';
import {playerKeyCode,type GameActions,type KeyProfile} from './profiles';

type Send = (key:string,down:boolean)=>void;
type Bind = (key:string)=>ButtonHTMLAttributes<HTMLButtonElement>;
// Clockwise from right in screen coordinates, with one key per active axis.
const padDirections = [
  ['ArrowRight', undefined], ['ArrowRight', 'ArrowDown'],
  [undefined, 'ArrowDown'], ['ArrowLeft', 'ArrowDown'],
  ['ArrowLeft', undefined], ['ArrowLeft', 'ArrowUp'],
  [undefined, 'ArrowUp'], ['ArrowRight', 'ArrowUp'],
] as const;

export function useKeyContacts(root:RefObject<HTMLDivElement|null>,profile:KeyProfile,send:Send,enabled:boolean,vibrateOnTouch:boolean,keyboard:boolean|PlayerKeyboard=true,gamepad=!!keyboard,secondaryKey='*') {
  const handler=useRef(send);
  handler.current=send;
  const contacts=useRef(new Map<string,string>());
  const padPointer=useRef<number|null>(null);
  const waitingForPad=useRef(new Set<number>());
  function emit(key:string,down:boolean) {
    // A host merging its own keyboard shortcuts with these contacts paints the combined state.
    const node=root.current;
    if(node && node.dataset.keyFeedback!=='host'){
      node.querySelectorAll(`[data-contact="${CSS.escape(key)}"]`).forEach(button=>{
        button.toggleAttribute('data-pressed',down);
      });
    }
    handler.current(key,down);
  }
  function press(source:string,key:string) {
    if (contacts.current.has(source)) return false;
    const held=[...contacts.current.values()].includes(key);
    contacts.current.set(source,key);
    if (!held) emit(key,true);
    return !held;
  }
  function pulse(pointerType:string) {
    if (vibrateOnTouch && pointerType==='touch') navigator.vibrate?.(10);
  }
  function release(source:string) {
    const key=contacts.current.get(source);
    contacts.current.delete(source);
    if (key && ![...contacts.current.values()].includes(key)) emit(key,false);
  }
  const releaseAll=useCallback(()=>{
    padPointer.current=null;
    waitingForPad.current.clear();
    for(const source of contacts.current.keys()) release(source);
  },[]);
  useLayoutEffect(()=>{
    if(enabled&&gamepad&&root.current)return watchGamepads(root.current,profile,secondaryKey,press,release);
  },[root,profile,enabled,gamepad,secondaryKey]);
  useEffect(()=>{
    const node=root.current!;
    if (!enabled) return;
    function keyDown(event:KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
      if (event.target instanceof Element) {
        if (event.target.closest('input,select,textarea,[contenteditable],[role="textbox"],[role="combobox"],[role="slider"]')) return;
        if (event.target.closest('.retro-player')!==node.closest('.retro-player'))return;
        if (node.contains(event.target.closest('dialog,[role="dialog"]')))return;
        const activatesControl=event.key==='Enter'||event.key===' ';
        if (activatesControl && event.target.closest('button,a,summary')) return;
      }
      const key=typeof keyboard==='boolean'?defaultKey(profile,event.key):keyboard.resolve(event.key);
      if (!key) return;
      event.preventDefault();
      if (!event.repeat) press(event.code||event.key,key);
    }
    const keyUp=(event:KeyboardEvent)=>release(event.code||event.key);
    const focusOut=(event:FocusEvent)=>{
      const target=event.relatedTarget;
      if(!(target instanceof Element)||!node.contains(target)||target.closest('input,select,textarea,[contenteditable],dialog,[role="dialog"]'))releaseAll();
    };
    const visibilityChange=()=>{if(document.hidden)releaseAll();};
    if (keyboard) {
      node.addEventListener('keydown',keyDown);
      window.addEventListener('keyup',keyUp);
    }
    node.addEventListener('focusout',focusOut);
    window.addEventListener('blur',releaseAll);
    window.addEventListener('resize',releaseAll);
    document.addEventListener('visibilitychange',visibilityChange);
    return ()=>{
      releaseAll();
      node.removeEventListener('keydown',keyDown);
      node.removeEventListener('focusout',focusOut);
      window.removeEventListener('keyup',keyUp);
      window.removeEventListener('blur',releaseAll);
      window.removeEventListener('resize',releaseAll);
      document.removeEventListener('visibilitychange',visibilityChange);
    };
  },[root,profile,enabled,releaseAll,keyboard]);
  const bind:Bind=key=>({
    disabled:!enabled,
    onPointerDown:e=>{
      if(e.button!==0)return;
      e.preventDefault();
      if(!root.current?.contains(document.activeElement))root.current?.focus({preventScroll:true});
      e.currentTarget.setPointerCapture(e.pointerId);
      if (press(String(e.pointerId),key)) pulse(e.pointerType);
    },
    onPointerUp:e=>release(String(e.pointerId)),
    onPointerCancel:e=>release(String(e.pointerId)),
    onLostPointerCapture:e=>release(String(e.pointerId)),
    onClick:e=>{if(e.detail===0){press('activation',key);release('activation');}},
  });
  function updateAxis(source:string,key?:string) {
    if(contacts.current.get(source)===key)return false;
    release(source);
    return key!==undefined && press(source,key);
  }
  function movePad(event:PointerEvent<HTMLDivElement>,zone:Element) {
    const waiting=waitingForPad.current.has(event.pointerId);
    if(!waiting && event.pointerId!==padPointer.current)return;
    const rect=zone.querySelector('.game-dpad')!.getBoundingClientRect();
    const x=event.clientX-(rect.left+rect.width/2);
    const y=event.clientY-(rect.top+rect.height/2);
    const distance=Math.hypot(x,y);
    if(waiting){
      if(distance>rect.width/2)return;
      padPointer.current=event.pointerId;
      waitingForPad.current.clear();
    }
    if(x===0 && y===0)return; // There is no new direction at the exact centre.

    // PPSSPP Sticky D-Pad: four directions within 20% of the pad width, eight beyond.
    const sectors=distance<rect.width*0.2 ? 4 : 8;
    const sector=Math.round(Math.atan2(y,x)*sectors/(2*Math.PI));
    const octant=(sector*(8/sectors)+8)%8;
    const [horizontal,vertical]=padDirections[octant];
    const pressedX=updateAxis('pad:x',horizontal);
    const pressedY=updateAxis('pad:y',vertical);
    if(pressedX||pressedY)pulse(event.pointerType);
  }
  function releasePad(event:PointerEvent<HTMLDivElement>) {
    waitingForPad.current.delete(event.pointerId);
    if(event.pointerId!==padPointer.current)return;
    padPointer.current=null;
    release('pad:x');
    release('pad:y');
  }
  function startPad(event:PointerEvent<HTMLDivElement>) {
    if(!enabled || event.button!==0 || !event.currentTarget.contains(event.target as Node))return;
    const zone=event.currentTarget.querySelector('.game-steering');
    if(!zone)return;
    const rect=zone.getBoundingClientRect();
    // Touch hit testing can snap a press just outside the LCD to the canvas.
    // Decide ownership from the initial coordinates before the canvas captures it.
    if(event.clientX<rect.left || event.clientX>=rect.right || event.clientY<rect.top || event.clientY>=rect.bottom)return;
    event.stopPropagation();
    event.preventDefault();
    root.current?.focus({preventScroll:true});
    zone.setPointerCapture(event.pointerId);
    if(padPointer.current!==null)return;
    waitingForPad.current.add(event.pointerId);
    movePad(event,zone);
  }
  const pad:HTMLAttributes<HTMLDivElement>={
    onPointerMove:event=>movePad(event,event.currentTarget),
    onPointerUp:releasePad,onPointerCancel:releasePad,onLostPointerCapture:releasePad,
  };
  return {bind,pad,startPad,releaseAll};
}

export function PlayerKeys({profile,bind,gameLayout,pad,gameActions,nesPlayer}:{profile:KeyProfile;bind:Bind;gameLayout:boolean;pad:HTMLAttributes<HTMLDivElement>;gameActions?:GameActions;nesPlayer?:number}) {
  const nes=profile==='nes';
  const keyProps=(key:string,label:string)=>{
    const code=profile==='firmware'||profile==='s60'?undefined:playerKeyCode(profile,key);
    return {'data-contact':key,'data-phone-key':nes&&nesPlayer===2&&code!==undefined?code+8:code,
      'aria-label':nes&&nesPlayer?`${nesPlayer}P ${label}`:label};
  };
  const button=(key:string,label=key,caption=label)=><button type="button" key={key} {...keyProps(key,label)} {...bind(key)}>
    {nes||gameLayout?<span className="game-key-face">{caption}</span>:caption}
  </button>;
  if(nes||gameLayout){
    const arrow=(key:string,label:string,icon:string)=>{
      const {disabled,onClick}=bind(key);
      return <button type="button" {...keyProps(key,label)} disabled={disabled} onClick={onClick}><span className="game-key-face">{icon}</span></button>;
    };
    const steering=<div className="game-steering" {...pad}>
      <div className="game-dpad" role="group" aria-label="十字方向键">
        {arrow('ArrowUp','上','▲')}{arrow('ArrowLeft','左','◀')}{arrow('ArrowRight','右','▶')}{arrow('ArrowDown','下','▼')}
      </div>
    </div>;
    if(nes)return <div className="player-keys game-controls nes-pad" role="group" aria-label="NES 手柄">
      <div className="nes-case">
        {steering}
        <div className="nes-switches">
          {button('Select',nesPlayer?'选择':'Select','SELECT')}
          {button('Start',nesPlayer?'开始':'Start','START')}
        </div>
        <div className="nes-fire">
          <span className="nes-channel" aria-hidden="true">{nesPlayer===2?'Ⅱ':'Ⅰ'}</span>
          {button('B')}{button('A')}
        </div>
      </div>
    </div>;
    return <div className="player-keys game-controls" role="group" aria-label="游戏手柄">
      {steering}
      <div className="game-actions">
        {button('SoftLeft','左软键')}{button('SoftRight','右软键')}
        <div className="game-face-buttons">
          {gameActions?.secondary&&button(gameActions.secondary.key,gameActions.secondary.label)}
          {button('Enter',gameActions?gameActions.primaryLabel+'（中键）':'中键',gameActions?.primaryLabel??'OK')}
        </div>
      </div>
    </div>;
  }
  return <div className="player-keys" aria-label="手机键盘">
    <div className="navigation-keys">
      {button('SoftLeft','左软键')}{button('ArrowUp','上','▲')}{button('SoftRight','右软键')}
      {button('ArrowLeft','左','◀')}{button('Enter','中键','OK')}{button('ArrowRight','右','▶')}
      {button('Call','接听')}{button('ArrowDown','下','▼')}{profile==='firmware'&&button('EndCall','挂断')}
      {profile==='s60'&&button('Clear','清除')}
    </div>
    <div className="number-keys">{Array.from('123456789*0#',key=>button(key))}</div>
    {profile==='firmware'&&<div className="side-keys">
      {button('Previous','上一曲','⏮')}{button('PlayPause','播放或暂停','⏯')}{button('Next','下一曲','⏭')}
      {button('VolumeDown','音量减','音量−')}{button('VolumeUp','音量加','音量+')}
    </div>}
  </div>;
}
export function canvasTouch(event:PointerEvent<HTMLCanvasElement>, name:string, send?:(name:string,x:number,y:number)=>void) {
  if (!send || event.button>0) return;
  const canvas=event.currentTarget;
  if (name==='pointerPressed') {canvas.setPointerCapture(event.pointerId);canvas.focus({preventScroll:true});}
  else if (!canvas.hasPointerCapture(event.pointerId)) return;
  const bounds=canvas.getBoundingClientRect();
  const coord=(offset:number,length:number,display:number)=>Math.min(length-1,Math.max(0,Math.floor(offset*length/display)));
  send(name,coord(event.clientX-bounds.left,canvas.width,bounds.width),coord(event.clientY-bounds.top,canvas.height,bounds.height));
  if(name==='pointerReleased')canvas.releasePointerCapture(event.pointerId);
}
