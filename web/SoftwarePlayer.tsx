import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {type RuntimeSettingsStore,type LcdUiCanvas,type LcdCommand,type UIScreen} from 'retro-software-runtime';
import {LcdDisplay} from 'retro-software-runtime/lcdui';
import {PlayerSettings} from './PlayerSettings';
import {openSoftware, programs, bounceDemo, type SoftwareSource, type Player, type Platform} from './software';
import {PhoneDisplay,Keypad,canvasTouch,phoneKeys,nesKeys} from './Controls';
import type {TextInputRequest} from 'retro-software-runtime';

const codes: Record<Platform,Record<string,number>> = {
  java:{ArrowUp:-1,ArrowDown:-2,ArrowLeft:-3,ArrowRight:-4,Enter:-5,F1:-6,F2:-7,F3:-10,'*':42,'#':35},
  mrp:{ArrowUp:12,ArrowDown:13,ArrowLeft:14,ArrowRight:15,Enter:20,F1:17,F2:18,F3:19,'*':10,'#':11},
  nes:{ArrowUp:4,ArrowDown:5,ArrowLeft:6,ArrowRight:7,z:0,x:1,Enter:3,Shift:2},
};
const softwareKeys=phoneKeys.filter(([key])=>key!=='F3'&&key!=='F4');
export function SoftwarePlayer({platform,settings}:{platform:Platform;settings:RuntimeSettingsStore}) {
  const info=programs[platform];
  const preferences=useSyncExternalStore(settings.subscribe,settings.getSnapshot);
  const [size,setSize]=useState<[number,number]>(platform==='nes'?[256,240]:[240,320]);
  const display=useRef<LcdUiCanvas|null>(null);
  const canvas=useRef<HTMLCanvasElement>(null), player=useRef<Player|null>(null), current=useRef<AbortController|null>(null);
  const [status,setStatus]=useState('等待启动'),[title,setTitle]=useState(info.demo as string);
  const [active,setActive]=useState(false),[paused,setPaused]=useState(false),[busy,setBusy]=useState(false);
  const [screen,setScreen]=useState<UIScreen|null>(null),[commands,setCommands]=useState<LcdCommand[]>([]);
  const [editor,setEditor]=useState<TextInputRequest|null>(null);
  const [artStatus,setArtStatus]=useState('');
  useEffect(()=>()=>current.current?.abort(),[]);
  useEffect(()=>{
    if(active&&!screen&&!editor)canvas.current?.focus({preventScroll:true});
  },[active,!!screen,!!editor]);
  function stop(text:string) {
    current.current?.abort();player.current=null;setArtStatus('');
    setActive(false);setBusy(false);setPaused(false);setScreen(null);setCommands([]);setEditor(null);setStatus(text);
  }
  async function start(file?:SoftwareSource) {
    stop('正在加载…');setTitle(file?.name ?? info.demo);
    const controller=current.current=new AbortController(), signal=controller.signal;
    try {
      const resolution=platform==='nes'?'256x240':preferences[platform==='java'?'j2me':'mrp'].resolution;
      const [width,height]=resolution.split('x').map(Number);
      setSize([width,height]);
      const session=await openSoftware(platform,file,{
        width,height,settings,
        canvas:canvas.current!,signal,
        ready(name){setActive(true);setTitle(name);setStatus('运行中');canvas.current?.focus({preventScroll:true});},
        end(text){if(!signal.aborted)stop(text);}, note(text){if(!signal.aborted)setStatus(text);},
        screen:setScreen,commands:setCommands,editor:setEditor,artStatus:setArtStatus,
      });
      if(!signal.aborted)player.current=session;
    } catch(error){if(!signal.aborted)stop(error instanceof Error?error.message:String(error));}
  }
  function input(key:string,down:boolean) {
    const code=codes[platform][key] ?? (/^\d$/.test(key)?platform==='java'?key.charCodeAt(0):Number(key):undefined);
    if(code===undefined)return;
    if(display.current)display.current.key(code,down);
    else player.current?.input(code,down);
  }
  async function snapshot(save:boolean) {
    const session=player.current;
    setBusy(true);
    try {await session?.state?.(save);}
    catch(e){if(session===player.current)setStatus(e instanceof Error?e.message:String(e));}
    finally{if(session===player.current)setBusy(false);}
  }
  const touch=(name:string,x:number,y:number)=>{if(!paused)player.current?.pointer?.(name,Math.floor(x*size[0]/canvas.current!.width),Math.floor(y*size[1]/canvas.current!.height));};
  return <div className="workbench">
    <div className="instructions">
      <h2>{info.demo}</h2><p>{info.guide}</p>
      <button className="primary" onClick={()=>void start()}>运行 {info.demo}</button>
      {platform==='java'&&<button onClick={()=>{
        settings.update('display',{imageMode:'hd',sharp:true});
        void start(bounceDemo);
      }}>试玩《蹦球传说》AI 重绘版</button>}
      <PlayerSettings settings={settings} platform={platform}/>
      <label className="file-label">打开本地 {info.format}<input type="file" accept={'.'+info.format.toLowerCase()} onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void start(f);}}/></label>
      {active && <div className="session-actions">
        <button onClick={()=>{if(paused)player.current?.resume();else player.current?.pause();setPaused(!paused);setStatus(paused?'运行中':'已暂停');}}>{paused?'继续':'暂停'}</button>
        <button onClick={()=>stop('已退出')}>退出</button>
        {platform==='nes'&&<><button disabled={busy} onClick={()=>void snapshot(true)}>保存即时存档</button><button disabled={busy} onClick={()=>void snapshot(false)}>读取即时存档</button></>}
      </div>}
    </div>
    <div className="instrument"><header><strong>{info.name}</strong><span>{active ? title : info.format}</span></header>
      <div className="stage"><PhoneDisplay nokia={platform==='java'} lit={active} enabled={active&&!paused} send={input}>
        {!active&&platform!=='java'&&<div className="idle">等待软件画面</div>}
        <canvas hidden={!active||!!screen} ref={canvas} style={{width:platform==='java'?'100%':size[0],maxWidth:'100%',imageRendering:platform==='nes'||!preferences.display.sharp?'pixelated':'auto'}} tabIndex={0} aria-label="软件屏幕"
          onPointerDown={e=>canvasTouch(e,'pointerPressed',touch)} onPointerMove={e=>canvasTouch(e,'pointerDragged',touch)}
          onPointerUp={e=>canvasTouch(e,'pointerReleased',touch)} onPointerCancel={e=>canvasTouch(e,'pointerReleased',touch)}/>
        {active&&platform==='java'&&(screen||commands.length>0)&&<LcdDisplay width={size[0]} height={size[1]} renderScale={preferences.display.sharp?undefined:1} screen={screen??{id:0,title:'',kind:'form',selected:-1,items:[]}} commandsOnly={!screen}
          commands={commands} disabled={paused} display={display} player={player}/>}
        {editor&&<form key={editor.id} onSubmit={e=>{e.preventDefault();player.current?.edit?.(true,String(new FormData(e.currentTarget).get('text')),editor.id);}}>
          <label>{editor.title}<input name="text" maxLength={editor.maxLength} defaultValue={editor.text} type={editor.password?'password':'text'}/></label>
          <button>确定</button><button type="button" onClick={()=>player.current?.edit?.(false,'',editor.id)}>取消</button></form>}

      </PhoneDisplay></div>
      <p className="status" role="status">{status}</p>
      {platform==='java'&&preferences.display.imageMode==='hd'&&artStatus&&<p role="status">{artStatus}</p>}
      {active&&platform!=='java'&&<Keypad keys={platform==='nes'?nesKeys:softwareKeys} send={input} disabled={paused||!!editor}/>}
    </div>
  </div>;
}
