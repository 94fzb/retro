import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {createFullscreenController,type FullscreenMode} from 'retro-software-runtime';
import {Nokia5310} from 'retro-software-runtime/nokia5310';
import {PlayerKeys,useKeyContacts,type KeyProfile} from './Controls';

interface Props {
  profile:KeyProfile; name:string; title:string; active:boolean; enabled:boolean; lit:boolean;
  width:number; height:number; status:ReactNode; children:ReactNode;
}
export function PlayerInstrument({profile,name,title,active,enabled,lit,width,height,status,children,send}:Props & {
  send:(key:string,down:boolean)=>void;
}) {
  const root=useRef<HTMLDivElement>(null);
  const fullscreen=useRef<ReturnType<typeof createFullscreenController>|null>(null);
  const [mode,setMode]=useState<FullscreenMode>('off');
  const expanded=mode!=='off';
  const shell=profile==='java'||profile==='firmware';
  const {bind,releaseAll}=useKeyContacts(root,profile,send,enabled);
  useLayoutEffect(()=>{
    fullscreen.current=createFullscreenController(root.current!,next=>{
      releaseAll();
      setMode(next);
      root.current?.focus({preventScroll:true});
    });
    return ()=>{fullscreen.current?.dispose();fullscreen.current=null;};
  },[releaseAll]);
  useEffect(()=>{if(!active)void fullscreen.current?.exit();},[active]);

  const lcd=<div className="device">{children}</div>;
  return <div className="instrument" ref={root} tabIndex={-1} data-mode={mode} data-profile={profile}
    style={{'--lcd-ratio':width/height} as CSSProperties}>
    <header><strong>{name}</strong><span>{title}</span>
      <button type="button" disabled={!active&&!expanded} aria-pressed={expanded}
        onClick={()=>{const control=fullscreen.current;if(control)void (expanded?control.exit():control.enter());}}>
        {expanded?'退出全屏':'全屏'}
      </button>
    </header>
    <div className="stage">{shell?<Nokia5310 lit={lit} button={k=><button type="button" data-key={k.id}
      className={k.className} aria-label={k.label} title={k.label} {...bind(k.id)}/>}>{lcd}</Nokia5310>:lcd}</div>
    {active&&(!shell||expanded)&&<PlayerKeys profile={profile} bind={bind}/>}
    <div className="player-status">{status}</div>
    <p className="keyboard-hint">{profile==='nes'?'方向键移动 · Z / X 对应 A / B · Enter 开始 · Shift 选择':
      '方向键移动 · Enter 中键 · Q / F1 左软键 · E / F2 / Backspace 右软键'}</p>
  </div>;
}
