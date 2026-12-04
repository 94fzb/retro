import {useCallback,useEffect,useRef,type ButtonHTMLAttributes,type HTMLAttributes,type PointerEvent,type RefObject} from 'react';
import {createPhoneKeyMap} from 'retro-software-runtime';
import type {Platform} from './software';

export type KeyProfile = Platform | 'firmware';
type Send = (key:string,down:boolean)=>void;
type Bind = (key:string)=>ButtonHTMLAttributes<HTMLButtonElement>;
const phoneKey = createPhoneKeyMap();
const nesKeys = new Map(Object.entries({ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',z:'A',x:'B',Enter:'Start',Shift:'Select'}));
// Clockwise from right in screen coordinates, with one key per active axis.
const padDirections = [
  ['ArrowRight', undefined], ['ArrowRight', 'ArrowDown'],
  [undefined, 'ArrowDown'], ['ArrowLeft', 'ArrowDown'],
  ['ArrowLeft', undefined], ['ArrowLeft', 'ArrowUp'],
  [undefined, 'ArrowUp'], ['ArrowRight', 'ArrowUp'],
] as const;

export function useKeyContacts(root:RefObject<HTMLDivElement|null>,profile:KeyProfile,send:Send,enabled:boolean,vibrateOnTouch:boolean) {
  const handler=useRef(send);
  handler.current=send;
  const contacts=useRef(new Map<string,string>());
  const padPointer=useRef<number|null>(null);
  function emit(key:string,down:boolean) {
    if(root.current?.dataset.layout==='game'){
      root.current.querySelector(`.player-keys [data-contact="${key}"]`)?.toggleAttribute('data-held',down);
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
    for(const source of contacts.current.keys()) release(source);
  },[]);
  useEffect(()=>{
    const node=root.current!;
    if (!enabled) return;
    function keyDown(event:KeyboardEvent) {
      if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
        (event.target as HTMLElement).closest('input,select,textarea,button,a,summary,[contenteditable]')) return;
      const key=profile==='nes'?nesKeys.get(event.key.length===1?event.key.toLowerCase():event.key):phoneKey(event.key);
      if (!key) return;
      event.preventDefault();
      if (!event.repeat) press(event.code||event.key,key);
    }
    const keyUp=(event:KeyboardEvent)=>release(event.code||event.key);
    const focusOut=(event:FocusEvent)=>{if(!node.contains(event.relatedTarget as Node|null))releaseAll();};
    node.addEventListener('keydown',keyDown);
    node.addEventListener('focusout',focusOut);
    window.addEventListener('keyup',keyUp);
    window.addEventListener('blur',releaseAll);
    window.addEventListener('resize',releaseAll);
    return ()=>{
      releaseAll();
      node.removeEventListener('keydown',keyDown);
      node.removeEventListener('focusout',focusOut);
      window.removeEventListener('keyup',keyUp);
      window.removeEventListener('blur',releaseAll);
      window.removeEventListener('resize',releaseAll);
    };
  },[root,profile,enabled,releaseAll]);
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
  function movePad(event:PointerEvent<HTMLDivElement>) {
    if(event.pointerId!==padPointer.current)return;
    const rect=event.currentTarget.getBoundingClientRect();
    const x=event.clientX-(rect.left+rect.width/2);
    const y=event.clientY-(rect.top+rect.height/2);
    if(x===0 && y===0)return; // There is no new direction at the exact centre.

    // PPSSPP Sticky D-Pad: four directions within 20% of the pad width, eight beyond.
    const sectors=Math.hypot(x,y)<rect.width*0.2 ? 4 : 8;
    const sector=Math.round(Math.atan2(y,x)*sectors/(2*Math.PI));
    const octant=(sector*(8/sectors)+8)%8;
    const [horizontal,vertical]=padDirections[octant];
    const pressedX=updateAxis('pad:x',horizontal);
    const pressedY=updateAxis('pad:y',vertical);
    if(pressedX||pressedY)pulse(event.pointerType);
  }
  function releasePad(event:PointerEvent<HTMLDivElement>) {
    if(event.pointerId!==padPointer.current)return;
    padPointer.current=null;
    release('pad:x');
    release('pad:y');
  }
  const pad:HTMLAttributes<HTMLDivElement>={
    onPointerDown:event=>{
      if(!enabled||event.button!==0||padPointer.current!==null)return;
      event.preventDefault();
      root.current?.focus({preventScroll:true});
      event.currentTarget.setPointerCapture(event.pointerId);
      padPointer.current=event.pointerId;
      movePad(event);
    },
    onPointerMove:movePad,onPointerUp:releasePad,onPointerCancel:releasePad,onLostPointerCapture:releasePad,
  };
  return {bind,pad,releaseAll};
}

export function PlayerKeys({profile,bind,gameLayout,pad}:{profile:KeyProfile;bind:Bind;gameLayout:boolean;pad:HTMLAttributes<HTMLDivElement>}) {
  const nes=profile==='nes';
  const button=(key:string,label=key,caption=label)=><button type="button" key={key} data-contact={key} aria-label={label} {...bind(key)}>
    {gameLayout?<span className="game-key-face">{caption}</span>:caption}
  </button>;
  if(gameLayout){
    const arrow=(key:string,label:string,icon:string)=>{
      const {disabled,onClick}=bind(key);
      return <button type="button" data-contact={key} aria-label={label} disabled={disabled} onClick={onClick}><span className="game-key-face">{icon}</span></button>;
    };
    return <div className="player-keys game-controls" role="group" aria-label="游戏手柄">
      <div className="game-dpad" role="group" aria-label="十字方向键" {...pad}>
        {arrow('ArrowUp','上','▲')}{arrow('ArrowLeft','左','◀')}{arrow('ArrowRight','右','▶')}{arrow('ArrowDown','下','▼')}
      </div>
      <div className="game-actions">
        {button('Enter','中键','OK')}{button('SoftLeft','左软键')}{button('SoftRight','右软键')}
      </div>
    </div>;
  }
  return <div className="player-keys" aria-label={nes?'NES 手柄':'手机键盘'}>
    <div className="navigation-keys">
      {!nes&&button('SoftLeft','左软键')}{button('ArrowUp','上','▲')}{!nes&&button('SoftRight','右软键')}
      {button('ArrowLeft','左','◀')}{!nes&&button('Enter','中键','OK')}{button('ArrowRight','右','▶')}
      {!nes&&button('Call','接听')}{button('ArrowDown','下','▼')}{profile==='firmware'&&button('EndCall','挂断')}
    </div>
    {nes?<div className="nes-actions">{['B','A','Select','Start'].map(key=>button(key))}</div>:
      <div className="number-keys">{Array.from('123456789*0#',key=>button(key))}</div>}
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
