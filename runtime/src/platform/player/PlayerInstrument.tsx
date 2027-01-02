import {useEffect,useLayoutEffect,useRef,useState,type CSSProperties,type ReactNode} from 'react';
import {createFullscreenController,type FullscreenMode} from '../fullscreen';
import {FrameRate} from './PlayerSession';
import type {SessionMetrics} from './session-metrics';
import {HandsetShell} from '../handset/nokia5310';
import {observeDisplayDpr} from '../handset/lcd-scale';
import classicFace from '../handset/6120c-case.svg?inline';
import '../handset/6120c.css';
import {PlayerKeys,useKeyContacts} from './Controls';
import {keyHints as keyboardHints,usePlayerKeyboard,type PlayerKeyboard} from './keyboard';
import {gameActionsForJar,type GameActions,type KeyProfile} from './profiles';
import './player.css';
import './nes-pad.css';

const appearances = [
  {value:'mtk',label:'MTK 双卡触屏手机'},
  {value:'5310',label:'Nokia 5310 XpressMusic · 红色'},
  {value:'5310-blue',label:'Nokia 5310 XpressMusic · 蓝色'},
  {value:'6120c',label:'Nokia 6120 classic'},
  {value:'keypad',label:'通用键盘'},
] as const;
export type HandsetAppearance = typeof appearances[number]['value'];
export type FullscreenJavaLayout = 'touch' | 'game' | 'keypad';
export type PlayerStatusTone = 'idle' | 'running' | 'paused' | 'loading';

const appearanceKey = 'retro-runtime:handset-appearance';

function savedAppearance(key:string,options:readonly typeof appearances[number][]): HandsetAppearance {
  try {
    const saved = localStorage.getItem(key);
    const match=options.find(option=>option.value===saved);
    if(match)return match.value;
  } catch { /* Storage can be disabled by an embedding host. */ }
  return options[0].value;
}

export interface PlayerDisplayControls {
  /** Settings that apply at launch stay locked until the session stops. */
  running?:boolean;
  /** Optional per-file HD matching choice, separate from the shared preference. */
  localArtwork?:{enabled:boolean;onChange:(enabled:boolean)=>void};
  keyboard?: PlayerKeyboard;
  appearance?: ReactNode;
  fullscreenLayout?: ReactNode;
  handsetAppearance?: {
    value: HandsetAppearance;
    options: (typeof appearances[number])[];
    mtk?:boolean;
    onChange: (value: HandsetAppearance) => void;
  };
  javaLayout?: {
    value: FullscreenJavaLayout;
    onChange: (value: FullscreenJavaLayout) => void;
  };
}

export interface PlayerInstrumentProps {
  /** SHA-256 of this program. Enables local per-program keyboard preferences. */
  softwareId?:string;
  /** Read standard controllers while this player has focus. Defaults to true. */
  gamepad?:boolean;
  mrpFace?:string;
  renderSettings?: (controls: PlayerDisplayControls) => ReactNode;
  readout?:ReactNode;
  metrics?:SessionMetrics;
  placeholder?:ReactNode;
  statusTone?:PlayerStatusTone;
  profile:KeyProfile; name:string; title?:string; active:boolean; enabled:boolean; lit:boolean;
  width:number; height:number; status:ReactNode; children:ReactNode; send:(key:string,down:boolean)=>void; gameKeyVibration?:boolean; gameActions?:GameActions; jarSha256?:string;
}

export function PlayerInstrument({profile,mrpFace,name,title,active,enabled,lit,width,height,status,statusTone,placeholder,children,readout,metrics,renderSettings,send,gamepad=true,gameKeyVibration=true,gameActions,jarSha256,softwareId}:PlayerInstrumentProps) {
  const root=useRef<HTMLDivElement>(null);
  const fullscreen=useRef<ReturnType<typeof createFullscreenController>|null>(null);
  const [mode,setMode]=useState<FullscreenMode>('off');
  const expanded=mode!=='off';
  const handset=profile!=='nes';
  const mtk=profile==='mrp'&&!!mrpFace;
  const preferenceKey=appearanceKey+(profile==='s60'?':s60':mtk?':mrp':'');
  const options=appearances.filter(({value})=>profile==='s60'
    ? value==='6120c'||value==='keypad'
    : (value!=='mtk'||mtk) && (value!=='6120c'||profile==='mrp'||profile==='java'));
  const [appearance,setAppearance]=useState<HandsetAppearance>(()=>savedAppearance(preferenceKey,options));
  const classic=appearance==='6120c' && profile!=='firmware';
  const clearContact=profile==='s60'?'Clear':'SoftRight';
  const clearLabel=profile==='s60'?'C（清除）':'C（右软键）';
  const plainKeypad=handset&&appearance==='keypad';
  const [javaLayout,setJavaLayout]=useState<FullscreenJavaLayout>(()=>
    typeof window!=='undefined' && window.matchMedia('(pointer: coarse)').matches?'touch':'keypad');
  const layout=profile==='nes'?'game':expanded&&profile==='java'?javaLayout:'keypad';
  const actions=gameActions??gameActionsForJar(jarSha256);
  const keyboard=usePlayerKeyboard(profile,active?softwareId:undefined);
  const {bind,pad,startPad,releaseAll}=useKeyContacts(root,profile,send,enabled,layout==='game'&&gameKeyVibration,keyboard??true,gamepad&&active,actions?.secondary?.key);
  useLayoutEffect(()=>{
    if(!handset)return;
    const node=root.current!;
    return observeDisplayDpr(ratio=>node.style.setProperty('--display-dpr',String(ratio)));
  },[handset]);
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
    try { localStorage.setItem(preferenceKey,next); } catch { /* Keep the session selection. */ }
  };
  const changeJavaLayout=(next:FullscreenJavaLayout)=>{
    releaseAll();
    setJavaLayout(next);
    if(!renderSettings)root.current?.focus({preventScroll:true});
  };

  const appearanceControl=handset&&<label className="handset-appearance">手机外观
    <select value={appearance} onChange={event=>changeAppearance(event.target.value as HandsetAppearance)}>
      {options.map(({value,label})=><option key={value} value={value}>{label}</option>)}
    </select>
  </label>;
  const layoutControl=profile==='java'&&<select aria-label="全屏操作布局" value={javaLayout}
    onChange={event=>changeJavaLayout(event.target.value as FullscreenJavaLayout)}>
    <option value="touch">触屏模式</option>
    <option value="game">游戏模式</option>
    <option value="keypad">完整键盘</option>
  </select>;

  const keyHints=keyboardHints(profile,keyboard);
  const tone:PlayerStatusTone = statusTone ?? (active ? (enabled ? 'running' : 'paused') : 'idle');

  const lcd=<div className="device">
    {children}
    {!lit&&!active&&placeholder&&<div className="player-placeholder" aria-hidden="true">{placeholder}</div>}
  </div>;

  return <div className={'retro-player instrument'+(expanded&&!handset?' nes-expanded':'')} role="region" aria-label={name} ref={root} tabIndex={-1} data-mode={mode} data-profile={profile} data-layout={layout} data-appearance={handset?appearance:undefined} data-state={tone}
    onPointerDownCapture={layout==='game'?startPad:undefined}
    style={{'--lcd-ratio':width/height,'--lcd-width':width+'px','--lcd-height':height+'px'} as CSSProperties}>
    <header>
      {expanded?<span className="fullscreen-title">{title||name}</span>:
        <div className="control-help">
          <p className="keyboard-hint">{keyHints.map(([keys,action])=>
            <span className="hint-item" key={keys}><kbd>{keys}</kbd><span>{action}</span></span>)}</p>
          <p className="touch-hint">{handset?'点方向键移动，点中键确认。左右软键对应屏幕下方的选项。':'滑动十字键移动，可斜向。Start 开始，A / B 操作。'}</p>
        </div>}
      <div className="player-toolbar-actions">
        {readout??(active&&metrics&&<FrameRate metrics={metrics}/>)}
        {renderSettings
          ? renderSettings({
              running:active||tone==='loading',
              keyboard,
              appearance:appearanceControl,
              fullscreenLayout:layoutControl,
              handsetAppearance:handset?{mtk,options,value:appearance,onChange:changeAppearance}:undefined,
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
    <div className="stage">{handset?<HandsetShell
      mtkFace={mtk&&appearance==='mtk'?mrpFace:undefined}
      classicFace={classic?classicFace:undefined} lit={lit} showCase={!plainKeypad}
      extraKeys={classic&&<>
        <button type="button" data-key="Menu" data-contact="SoftLeft" aria-label="菜单（左软键）" title="菜单（左软键）" {...bind('SoftLeft')}/>
        <button type="button" data-key="Clear" data-contact={clearContact} aria-label={clearLabel} title={clearLabel} {...bind(clearContact)}/>
      </>}
      button={k=><button type="button" data-key={k.id} data-contact={k.id}
        className={k.className} aria-label={k.label} title={k.label} {...bind(k.id)}/>}>{lcd}</HandsetShell>:lcd}</div>
    {layout!=='touch'&&(plainKeypad||active&&(!handset||expanded))&&<PlayerKeys profile={profile} bind={bind} pad={pad} gameLayout={layout==='game'} gameActions={actions}/>}
  </div>;
}
