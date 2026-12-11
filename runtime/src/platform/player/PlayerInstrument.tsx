import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {createFullscreenController,type FullscreenMode} from '../fullscreen';
import {Nokia5310} from '../handset/nokia5310';
import {PlayerKeys,useKeyContacts} from './Controls';
import {gameActionsForJar,type GameActions,type KeyProfile} from './profiles';
import './player.css';

export type HandsetAppearance = '5310' | '5310-blue' | 'keypad';
export type FullscreenJavaLayout = 'touch' | 'game' | 'keypad';
export type PlayerStatusTone = 'idle' | 'running' | 'paused' | 'loading';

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
  handsetAppearance?: {
    value: HandsetAppearance;
    onChange: (value: HandsetAppearance) => void;
  };
  javaLayout?: {
    value: FullscreenJavaLayout;
    onChange: (value: FullscreenJavaLayout) => void;
  };
}

export interface PlayerInstrumentProps {
  renderSettings?: (controls: PlayerDisplayControls) => ReactNode;
  readout?:ReactNode;
  placeholder?:ReactNode;
  statusTone?:PlayerStatusTone;
  profile:KeyProfile; name:string; title?:string; active:boolean; enabled:boolean; lit:boolean;
  width:number; height:number; status:ReactNode; children:ReactNode; send:(key:string,down:boolean)=>void; gameKeyVibration?:boolean; gameActions?:GameActions; jarSha256?:string;
}

export function PlayerInstrument({profile,name,title,active,enabled,lit,width,height,status,statusTone,placeholder,children,readout,renderSettings,send,gameKeyVibration=true,gameActions,jarSha256}:PlayerInstrumentProps) {
  const root=useRef<HTMLDivElement>(null);
  const fullscreen=useRef<ReturnType<typeof createFullscreenController>|null>(null);
  const [mode,setMode]=useState<FullscreenMode>('off');
  const expanded=mode!=='off';
  const handset=profile!=='nes';
  const [appearance,setAppearance]=useState<HandsetAppearance>(savedAppearance);
  const plainKeypad=handset&&appearance==='keypad';
  const [javaLayout,setJavaLayout]=useState<FullscreenJavaLayout>(()=>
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

  const changeAppearance=(next:HandsetAppearance)=>{
    releaseAll();
    setAppearance(next);
    try { localStorage.setItem(appearanceKey,next); } catch { /* Keep the session selection. */ }
  };
  const changeJavaLayout=(next:FullscreenJavaLayout)=>{
    releaseAll();
    setJavaLayout(next);
    if(!renderSettings)root.current?.focus({preventScroll:true});
  };

  const appearanceControl=handset&&<label className="handset-appearance">手机外观
    <select value={appearance} onChange={event=>changeAppearance(event.target.value as HandsetAppearance)}>
      <option value="5310">5310 XpressMusic · 红色</option>
      <option value="5310-blue">5310 XpressMusic · 蓝色</option>
      <option value="keypad">通用键盘</option>
    </select>
  </label>;
  const layoutControl=profile==='java'&&<select aria-label="全屏操作布局" value={javaLayout}
    onChange={event=>changeJavaLayout(event.target.value as FullscreenJavaLayout)}>
    <option value="touch">触屏模式</option>
    <option value="game">游戏模式</option>
    <option value="keypad">完整键盘</option>
  </select>;

  const keyHints:readonly [string,string][]=profile==='nes'
    ? [['方向键','移动'],['Z / X','A / B'],['Enter','开始'],['Shift','选择']]
    : [['方向键','移动'],['Enter','中键'],['Q / F1','左软键'],['E / F2 / Backspace','右软键']];
  const tone:PlayerStatusTone = statusTone ?? (active ? (enabled ? 'running' : 'paused') : 'idle');

  const lcd=<div className="device">
    {children}
    {!lit&&!active&&placeholder&&<div className="player-placeholder" aria-hidden="true">{placeholder}</div>}
  </div>;

  return <div className="retro-player instrument" role="region" aria-label={name} ref={root} tabIndex={-1} data-mode={mode} data-profile={profile} data-layout={layout} data-appearance={handset?appearance:undefined} data-state={tone}
    onPointerDownCapture={layout==='game'?startPad:undefined}
    style={{'--lcd-ratio':width/height} as CSSProperties}>
    <header>
      {expanded?<span className="fullscreen-title">{title||name}</span>:
        <div className="control-help">
          <p className="keyboard-hint">{keyHints.map(([keys,action])=>
            <span className="hint-item" key={keys}><kbd>{keys}</kbd><span>{action}</span></span>)}</p>
          <p className="touch-hint">{handset?'点方向键移动，点中键确认。左右软键对应屏幕下方的选项。':'点手柄方向键移动，Start 开始，A / B 操作。'}</p>
        </div>}
      <div className="player-toolbar-actions">
        {readout}
        {renderSettings
          ? renderSettings({
              appearance:appearanceControl,
              fullscreenLayout:layoutControl,
              handsetAppearance:handset?{value:appearance,onChange:changeAppearance}:undefined,
              javaLayout:profile==='java'?{value:javaLayout,onChange:changeJavaLayout}:undefined,
            })
          : (expanded ? layoutControl : appearanceControl)}
        <button type="button" className="player-fullscreen-btn" disabled={!active&&!expanded} aria-pressed={expanded}
          onClick={()=>{const control=fullscreen.current;if(control)void (expanded?control.exit():control.enter());}}>
          {expanded?'退出全屏':'全屏'}
        </button>
      </div>
    </header>
    <div className="player-summary">
      <span className="status-indicator" data-state={tone} aria-hidden="true"/>
      {title&&<strong className="session-title">{title}</strong>}
      <div className="player-status">{status}</div>
    </div>
    <div className="stage">{handset?<Nokia5310 lit={lit} showCase={!plainKeypad} button={k=><button type="button" data-key={k.id} data-contact={k.id}
      className={k.className} aria-label={k.label} title={k.label} {...bind(k.id)}/>}>{lcd}</Nokia5310>:lcd}</div>
    {layout!=='touch'&&(plainKeypad||active&&(!handset||expanded))&&<PlayerKeys profile={profile} bind={bind} pad={pad} gameLayout={layout==='game'} gameActions={gameActions??gameActionsForJar(jarSha256)}/>}
  </div>;
}
