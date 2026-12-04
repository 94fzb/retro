import {useEffect, useRef, type ButtonHTMLAttributes,type ReactNode,type PointerEvent} from 'react';

import {Nokia5310,switches} from 'retro-software-runtime/nokia5310';

export const phoneKeys = [
  ['F1','左软键'],['ArrowUp','上'],['F2','右软键'],['ArrowLeft','左'],['Enter','确定'],['ArrowRight','右'],
  ['F3','接听'],['ArrowDown','下'],['F4','挂断'],...Array.from('123456789*0#',n=>[n,n])
];
export const nesKeys = [['ArrowUp','上'],['ArrowDown','下'],['ArrowLeft','左'],['ArrowRight','右'],['z','A'],['x','B'],['Enter','Start'],['Shift','Select']];

interface KeysProps {keys:string[][];send:(key:string,down:boolean)=>void;disabled?:boolean}
function useKeyContacts({keys,send,disabled=false}:KeysProps) {
  const handler = useRef(send);
  handler.current = send;
  const sources = useRef(new Map<string,string>());
  function press(id:string,key:string) {
    if (sources.current.has(id)) return;
    const held = [...sources.current.values()].includes(key);
    sources.current.set(id,key);
    if (!held) handler.current(key,true);
  }
  function release(id:string) {
    const key = sources.current.get(id);
    sources.current.delete(id);
    if (key && ![...sources.current.values()].includes(key)) handler.current(key,false);
  }
  useEffect(()=>{
    const allUp = ()=>Array.from(sources.current.keys()).forEach(release);
    if (disabled) {allUp();return;}
    function keyDown(event:KeyboardEvent) {
      if (event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
        (event.target as HTMLElement).closest('input,select,textarea,button,a,summary,[contenteditable]')) return;
      if (keys.some(([key])=>key===event.key)) {
        event.preventDefault();
        if (!event.repeat) press(event.code,event.key);
      }
    }
    const keyUp = (event:KeyboardEvent)=>release(event.code);
    window.addEventListener('keydown',keyDown); window.addEventListener('keyup',keyUp); window.addEventListener('blur',allUp);
    return ()=>{allUp();window.removeEventListener('keydown',keyDown);window.removeEventListener('keyup',keyUp);window.removeEventListener('blur',allUp);};
  },[keys,disabled]);
  return (key:string):ButtonHTMLAttributes<HTMLButtonElement>=>({
    disabled,
    onPointerDown:e=>{if(e.button===0){e.preventDefault();e.currentTarget.setPointerCapture(e.pointerId);press(String(e.pointerId),key);}},
    onPointerUp:e=>release(String(e.pointerId)),onLostPointerCapture:e=>release(String(e.pointerId)),
    onClick:e=>{if(e.detail===0){press('activation',key);release('activation');}},
  });
}
export function Keypad(props:KeysProps){
  const bind=useKeyContacts(props);
  return <div className={'keypad '+(props.keys===nesKeys?'gamepad':'')} aria-label="虚拟按键">{props.keys.map(([key,label])=>
    <button key={key} title={label+' · '+key} {...bind(key)}>{label}</button>)}</div>;
}
const shortcuts=switches.map(k=>[k.shortcut,k.label]);
export function PhoneDisplay({nokia,children,send,enabled,lit}:{nokia:boolean;children:ReactNode;send:KeysProps['send'];enabled:boolean;lit:boolean}){
  const bind=useKeyContacts({keys:shortcuts,send,disabled:!nokia||!enabled});
  const lcd=<div className="device">{children}</div>;
  if(!nokia)return lcd;
  return <Nokia5310 lit={lit} button={k=><button data-key={k.id} className={k.className} aria-label={k.label} title={k.label} {...bind(k.shortcut)}/>}>{lcd}</Nokia5310>;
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
