import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {createFullscreenController,type FullscreenMode} from '../fullscreen';
import {Nokia5310} from '../handset/nokia5310';
import {PlayerKeys,useKeyContacts} from './Controls';
import {gameActionsForJar,type GameActions,type KeyProfile} from './profiles';
import './player.css';

type HandsetAppearance = '5310' | '5310-blue' | 'keypad';
const appearanceKey = 'retro-runtime:handset-appearance';

function savedAppearance(): HandsetAppearance {
  try {
    const saved = localStorage.getItem(appearanceKey);
    if (saved === '5310-blue' || saved === 'keypad') return saved;
  } catch { /* Storage can be disabled by an embedding host. */ }
  return '5310';
}

export interface PlayerDisplayControls {
  appearance?: ReactNode;
  fullscreenLayout?: ReactNode;
}

export interface PlayerInstrumentProps {
  renderSettings?: (controls: PlayerDisplayControls) => ReactNode;
  readout?:ReactNode;
  profile:KeyProfile; name:string; title?:string; active:boolean; enabled:boolean; lit:boolean;
  width:number; height:number; status:ReactNode; children:ReactNode; send:(key:string,down:boolean)=>void; gameKeyVibration?:boolean; gameActions?:GameActions; jarSha256?:string;
}
export function PlayerInstrument({profile,name,title,active,enabled,lit,width,height,status,children,readout,renderSettings,send,gameKeyVibration=true,gameActions,jarSha256}:PlayerInstrumentProps) {
  const root=useRef<HTMLDivElement>(null);
  const fullscreen=useRef<ReturnType<typeof createFullscreenController>|null>(null);
  const [mode,setMode]=useState<FullscreenMode>('off');
  const expanded=mode!=='off';
  const handset=profile!=='nes';
  const [appearance,setAppearance]=useState<HandsetAppearance>(savedAppearance);
  const plainKeypad=handset&&appearance==='keypad';
  const [javaLayout,setJavaLayout]=useState<'touch'|'game'|'keypad'>(()=>
    typeof window!=='undefined' && window.matchMedia('(pointer: coarse)').matches?'touch':'keypad');
  const layout=expanded&&profile==='java'?javaLayout:'keypad';
  const {bind,pad,startPad,releaseAll}=useKeyContacts(root,profile,send,enabled,layout==='game'&&gameKeyVibration);
  useLayoutEffect(()=>{
    fullscreen.current=createFullscreenController(root.current!,next=>{
      releaseAll();
      setMode(next);
      root.current?.focus({preventScroll:true});
    });
    return ()=>{fullscreen.current?.dispose();fullscreen.current=null;};
  },[releaseAll]);
  useEffect(()=>{if(!active)void fullscreen.current?.exit();},[active]);

  const appearanceControl=handset&&<label className="handset-appearance">手机外观
    <select value={appearance} onChange={event=>{
      releaseAll();
      const next=event.target.value as HandsetAppearance;
      setAppearance(next);
      try { localStorage.setItem(appearanceKey,next); } catch { /* Keep the session selection. */ }
    }}>
      <option value="5310">5310 XpressMusic · 红色</option>
      <option value="5310-blue">5310 XpressMusic · 蓝色</option>
      <option value="keypad">通用键盘</option>
    </select>
  </label>;
  const layoutControl=profile==='java'&&<select aria-label="全屏操作布局" value={javaLayout} onChange={event=>{
    releaseAll();
    setJavaLayout(event.target.value as typeof javaLayout);
    if(!renderSettings)root.current?.focus({preventScroll:true});
  }}>
    <option value="touch">触屏模式</option>
    <option value="game">游戏模式</option>
    <option value="keypad">完整键盘</option>
  </select>;
  const keyHints=profile==='nes'
    ? ['方向键移动','Z / X 对应 A / B','Enter 开始','Shift 选择']
    : ['方向键移动','Enter 中键','Q / F1 左软键','E / F2 / Backspace 右软键'];
  const lcd=<div className="device">{children}</div>;
  return <div className="retro-player instrument" role="region" aria-label={name} ref={root} tabIndex={-1} data-mode={mode} data-profile={profile} data-layout={layout} data-appearance={handset?appearance:undefined}
    onPointerDownCapture={layout==='game'?startPad:undefined}
    style={{'--lcd-ratio':width/height} as CSSProperties}>
    <header>
      {expanded?<span>{title}</span>:
        <div className="control-help">
          <p className="keyboard-hint">{keyHints.map(hint=><span key={hint}>{hint}</span>)}</p>
          <p className="touch-hint">{handset?'点方向键移动，点中键确认。左右软键对应屏幕下方的选项。':'点手柄方向键移动，Start 开始，A / B 操作。'}</p>
        </div>}
      {readout}
      {renderSettings
        ? renderSettings({appearance:appearanceControl,fullscreenLayout:layoutControl})
        : (expanded ? layoutControl : appearanceControl)}
      <button type="button" disabled={!active&&!expanded} aria-pressed={expanded}
        onClick={()=>{const control=fullscreen.current;if(control)void (expanded?control.exit():control.enter());}}>
        {expanded?'退出全屏':'全屏'}
      </button>
    </header>
    <div className="player-summary">
      {title&&<strong className="session-title">{title}</strong>}
      <div className="player-status">{status}</div>
    </div>
    <div className="stage">{handset?<Nokia5310 lit={lit} showCase={!plainKeypad} button={k=><button type="button" data-key={k.id} data-contact={k.id}
      className={k.className} aria-label={k.label} title={k.label} {...bind(k.id)}/>}>{lcd}</Nokia5310>:lcd}</div>
    {layout!=='touch'&&(plainKeypad||active&&(!handset||expanded))&&<PlayerKeys profile={profile} bind={bind} pad={pad} gameLayout={layout==='game'} gameActions={gameActions??gameActionsForJar(jarSha256)}/>}
  </div>;
}
