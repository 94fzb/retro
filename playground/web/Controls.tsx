import {useCallback,useEffect,useRef,type ButtonHTMLAttributes,type HTMLAttributes,type PointerEvent,type RefObject} from 'react';
import {createPhoneKeyMap} from 'retro-software-runtime';
import type {Platform} from './software';

export type KeyProfile = Platform | 'firmware';
type Send = (key:string,down:boolean)=>void;
type Bind = (key:string)=>ButtonHTMLAttributes<HTMLButtonElement>;
const phoneKey = createPhoneKeyMap();
const nesKeys = new Map(Object.entries({ArrowUp:'ArrowUp',ArrowDown:'ArrowDown',ArrowLeft:'ArrowLeft',ArrowRight:'ArrowRight',z:'A',x:'B',Enter:'Start',Shift:'Select'}));

export function useKeyContacts(root:RefObject<HTMLDivElement|null>,profile:KeyProfile,send:Send,enabled:boolean) {
  const handler=useRef(send);
  handler.current=send;
  const contacts=useRef(new Map<string,string>());
  const padPointers=useRef(new Set<number>());
  function emit(key:string,down:boolean) {
    if(root.current?.dataset.layout==='game'){
      root.current.querySelector(`.player-keys [data-contact="${key}"]`)?.toggleAttribute('data-held',down);
    }
    handler.current(key,down);
  }
  function press(source:string,key:string) {
    if (contacts.current.has(source)) return;
    const held=[...contacts.current.values()].includes(key);
    contacts.current.set(source,key);
    if (!held) emit(key,true);
  }
  function release(source:string) {
    const key=contacts.current.get(source);
    contacts.current.delete(source);
    if (key && ![...contacts.current.values()].includes(key)) emit(key,false);
  }
  const releaseAll=useCallback(()=>{
    padPointers.current.clear();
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
      press(String(e.pointerId),key);
    },
    onPointerUp:e=>release(String(e.pointerId)),
    onPointerCancel:e=>release(String(e.pointerId)),
    onLostPointerCapture:e=>release(String(e.pointerId)),
    onClick:e=>{if(e.detail===0){press('activation',key);release('activation');}},
  });
  function updateAxis(source:string,key?:string) {
    if(contacts.current.get(source)===key)return;
    release(source);
    if(key)press(source,key);
  }
  function movePad(event:PointerEvent<HTMLDivElement>) {
    if(!padPointers.current.has(event.pointerId))return;
    const rect=event.currentTarget.getBoundingClientRect();
    const x=(event.clientX-rect.left)/rect.width*2-1;
    const y=(event.clientY-rect.top)/rect.height*2-1;
    const ax=Math.abs(x), ay=Math.abs(y);
    const distance=Math.max(ax,ay);
    // A neutral centre, then one or two digital directions as the thumb rolls across the pad.
    const engaged=distance>0.32&&distance<=1;
    const source='pad:'+event.pointerId;
    updateAxis(source+':x',engaged&&ax>=ay*0.5?(x<0?'ArrowLeft':'ArrowRight'):undefined);
    updateAxis(source+':y',engaged&&ay>=ax*0.5?(y<0?'ArrowUp':'ArrowDown'):undefined);
  }
  function releasePad(event:PointerEvent<HTMLDivElement>) {
    padPointers.current.delete(event.pointerId);
    release('pad:'+event.pointerId+':x');
    release('pad:'+event.pointerId+':y');
  }
  const pad:HTMLAttributes<HTMLDivElement>={
    onPointerDown:event=>{
      if(!enabled||event.button!==0)return;
      event.preventDefault();
      root.current?.focus({preventScroll:true});
      event.currentTarget.setPointerCapture(event.pointerId);
      padPointers.current.add(event.pointerId);
      movePad(event);
    },
    onPointerMove:movePad,onPointerUp:releasePad,onPointerCancel:releasePad,onLostPointerCapture:releasePad,
  };
  return {bind,pad,releaseAll};
}

export function PlayerKeys({profile,bind,gameLayout,pad}:{profile:KeyProfile;bind:Bind;gameLayout:boolean;pad:HTMLAttributes<HTMLDivElement>}) {
  const nes=profile==='nes';
  const button=(key:string,label=key,caption=label)=><button type="button" key={key} data-contact={key} aria-label={label} {...bind(key)}>{caption}</button>;
  if(gameLayout){
    const arrow=(key:string,label:string,icon:string)=>{
      const {disabled,onClick}=bind(key);
      return <button type="button" data-contact={key} aria-label={label} disabled={disabled} onClick={onClick}>{icon}</button>;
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
