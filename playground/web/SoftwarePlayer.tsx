import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {type RuntimeSettingsStore,type LcdUiCanvas,type LcdCommand,type UIScreen} from 'retro-software-runtime';
import {softwareLimit,type SoftwareLaunch} from './launch';
import {NesSaves} from './NesSaves';
import {CaptureTools} from './CaptureTools';
import {environments} from '../../web/shared/catalog';
import mrpFace from '../../web/shared/phones/mtk.png';
import {FrameRate} from './FrameRate';
import {LcdDisplay} from 'retro-software-runtime/lcdui';
import {Alert,Button,Upload} from 'antd';
import {
  CloseOutlined,
  FastForwardOutlined,
  InboxOutlined,
  PauseCircleOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  PoweroffOutlined,
  ReloadOutlined,
} from '@ant-design/icons';
import {openSoftware, programs, type Player, type Platform} from './software';
import {canvasTouch,PlayerInstrument,playerKeyCode,type PlayerInstrumentProps,type PlayerStatusTone} from 'retro-software-runtime/player';
import type {TextInputRequest} from 'retro-software-runtime';

const imageModeLabels = {original:'原始像素',xbr:'xBR 增强',hd:'AI 重绘'} as const;

export function SoftwarePlayer({platform,settings,renderSettings,launch}:{platform:Platform;settings:RuntimeSettingsStore;launch?:SoftwareLaunch}&Pick<PlayerInstrumentProps,'renderSettings'>) {
  const info=programs[platform];
  const frameListener=useRef<(() => void) | null>(null);
  const screenPainted=useCallback(()=>frameListener.current?.(),[]);
  const preferences=useSyncExternalStore(settings.subscribe,settings.getSnapshot);
  const [size,setSize]=useState<[number,number]>(platform==='nes'?[256,240]:[240,320]);
  const display=useRef<LcdUiCanvas|null>(null);
  const canvas=useRef<HTMLCanvasElement>(null), player=useRef<Player|null>(null), current=useRef<AbortController|null>(null);
  const [status,setStatus]=useState('等待启动'),[title,setTitle]=useState(info.demo as string);
  const [softwareId,setSoftwareId]=useState<string>();
  const [active,setActive]=useState(false),[paused,setPaused]=useState(false),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false);
  const [screen,setScreen]=useState<UIScreen|null>(null),[commands,setCommands]=useState<LcdCommand[]>([]);
  const [editor,setEditor]=useState<TextInputRequest|null>(null);
  const [artStatus,setArtStatus]=useState('');
  const [fast,setFast]=useState(false);
  const [fileError,setFileError]=useState('');
  const [source,setSource]=useState<File|undefined>(launch?.file);
  const fromCard=launch?.cardDirectory!==undefined&&source===launch.file;
  useEffect(()=>{
    if(launch)void start(launch.file);
    return ()=>current.current?.abort();
  },[]);
  function focusPlayer(){
    const target=canvas.current;
    if(!target||editor||document.querySelector('dialog[open]'))return;
    (target.hidden?target.closest<HTMLElement>('.retro-player'):target)?.focus({preventScroll:true});
  }
  useEffect(()=>{
    if(active&&!paused)focusPlayer();
  },[active,paused,!!screen,!!editor]);
  function stop(text:string) {
    setFast(false);
    current.current?.abort();player.current=null;setArtStatus('');
    setActive(false);setBusy(false);setPaused(false);setLoading(false);setScreen(null);setCommands([]);setEditor(null);setStatus(text);
  }
  function exit(text:string){
    stop(text);
    if(fromCard)history.back();
  }
  async function start(file?:File) {
    if(loading)return;
    stop('正在加载…');
    setFileError('');setSource(file);setLoading(true);setTitle(file?.name ?? info.demo);
    const controller=current.current=new AbortController(), signal=controller.signal;
    try {
      const resolution=platform==='nes'?'256x240':preferences[platform==='java'?'j2me':'mrp'].resolution;
      const [width,height]=resolution.split('x').map(Number);
      setSize([width,height]);
      const session=await openSoftware(platform,file,{
        width,height,settings,screenPainted,
        canvas:canvas.current!,signal,
        ready(name,hash){
          if(signal.aborted)return;
          setSoftwareId(hash);setTitle(name);
          if(platform!=='nes'){setLoading(false);setActive(true);setStatus('运行中');}
        },
        end(text){if(!signal.aborted)stop(text);}, note(text){if(!signal.aborted)setStatus(text);},
        screen:setScreen,commands:setCommands,editor:setEditor,artStatus:setArtStatus,
      });
      if(!signal.aborted){
        player.current=session;
        if(platform==='nes'){setLoading(false);setActive(true);setStatus('运行中');}
      }
    } catch(error){if(!signal.aborted)stop(error instanceof Error?error.message:String(error));}
  }
  function input(key:string,down:boolean) {
    const code=playerKeyCode(platform,key);
    if(code===undefined)return;
    if(display.current)display.current.key(code,down);
    else player.current?.input(code,down);
  }
  const touch=(name:string,x:number,y:number)=>{if(!paused)player.current?.pointer?.(name,Math.floor(x*size[0]/canvas.current!.width),Math.floor(y*size[1]/canvas.current!.height));};
  const currentMode=platform==='nes'&&preferences.display.imageMode==='xbr'?'original':platform==='mrp'&&preferences.display.imageMode==='hd'?'xbr':preferences.display.imageMode;
  const statusTone:PlayerStatusTone = active ? (paused ? 'paused' : 'running') : loading ? 'loading' : 'idle';

  return <div className="workbench software-bench">
    <div className="instructions">
      <div className="panel-meta">
        <span className="panel-tag">{fromCard?'存储卡':source?'本地文件':'内置示例'}</span>
        {platform==='nes'&&active&&<button type="button" className="mode-pill" disabled={busy} aria-pressed={fast}
          title={fast?'恢复原速和声音':'两倍快进，暂时静音'} onClick={()=>{
            player.current?.setFastForward?.(!fast);setFast(!fast);focusPlayer();
          }}><FastForwardOutlined aria-hidden="true"/> {fast?'2× 静音':'快进'}</button>}
        <button type="button" className="mode-pill" onClick={()=>settings.open('display')}>
          画面 · {imageModeLabels[currentMode]}
        </button>
      </div>
      <h2 title={source?.name}>{source?.name??info.demo}</h2>
      <div className="launch-actions" role="group" aria-label="运行控制">
        {loading?<Button icon={<CloseOutlined/>} onClick={()=>exit('已取消')}>取消加载</Button>
        :active?<Button type="primary" disabled={busy} icon={paused?<PlayCircleOutlined/>:<PauseCircleOutlined/>}
          onClick={()=>{if(paused)player.current?.resume();else player.current?.pause();setPaused(!paused);setStatus(paused?'运行中':'已暂停');}}>
          {paused?'继续':'暂停'}
        </Button>:<Button type="primary" icon={<PlayCircleOutlined/>} onClick={()=>void start(source)}>运行</Button>}
        {active&&<>
          <Button icon={<ReloadOutlined/>} disabled={busy} onClick={()=>void start(source)}>重新运行</Button>
          <Button danger icon={<PoweroffOutlined/>} disabled={busy} onClick={()=>exit('已退出')}>退出</Button>
        </>}
        {!active&&!loading&&platform==='java'&&!source&&<Button icon={<PictureOutlined/>} onClick={()=>{
          settings.update('display',{imageMode:'hd',sharp:true});
          void start();
        }}>AI 重绘版试玩</Button>}
        {!active&&!loading&&source&&(fromCard
          ?<Button onClick={()=>history.back()}>返回存储卡</Button>
          :<Button icon={<PlayCircleOutlined/>} onClick={()=>void start()}>运行内置示例</Button>)}
      </div>
      {platform==='nes'&&active&&<NesSaves player={player.current} focusPlayer={focusPlayer} onBusy={setBusy}/>}
      {active&&<CaptureTools canvas={canvas} name={title} paused={paused}/>}
      {fileError&&<Alert className="panel-alert" type="error" showIcon title={fileError}/>}
    </div>
    <div className="source-tools">
      <Upload.Dragger className="package-drop" disabled={loading||busy} accept={'.'+info.format.toLowerCase()} showUploadList={false}
        beforeUpload={file=>{
          if(file.size>softwareLimit)setFileError('所选文件超过 32 MiB');
          else if(file.name.toLowerCase().endsWith('.'+info.format.toLowerCase())){
            setFileError('');
            void start(file);
          }else setFileError('请选择 .'+info.format.toLowerCase()+' 文件');
          return Upload.LIST_IGNORE;
        }}>
        <InboxOutlined aria-hidden="true"/>
        <strong>打开本地 {info.format} 文件</strong>
        <span>可拖放 · 最大 32 MiB</span>
      </Upload.Dragger>
      {!source&&<details className="demo-guide"><summary>示例玩法</summary><p>{info.guide}</p></details>}
    </div>
    <PlayerInstrument renderSettings={renderSettings} profile={platform} name={info.name} title={active?title:undefined} active={active}
      mrpFace={platform==='mrp'?mrpFace:undefined} statusTone={statusTone}
      readout={active&&platform==='java'?<FrameRate listener={frameListener} paused={paused}/>:undefined}
      placeholder={<div className="standby-screen">
        <img className="standby-icon" src={environments[platform].icon} width="52" height="52" alt=""/>
        <strong>{source?.name??info.demo}</strong>
        {loading&&<span>正在加载…</span>}
      </div>}
      gameKeyVibration={preferences.j2me.gameKeyVibration!==false} jarSha256={platform==='java'?softwareId:undefined}
      softwareId={active?softwareId:undefined}
      lit={active} enabled={active&&!paused&&!editor} send={input} width={size[0]} height={size[1]}
      status={<><p className="status" role="status">{status}</p>
        {platform!=='mrp'&&preferences.display.imageMode==='hd'&&artStatus&&<p className="art-status" role="status">{artStatus}</p>}</>}>
        <canvas hidden={!active||!!screen} ref={canvas} style={{width:platform==='nes'?size[0]:'100%',maxWidth:'100%',imageRendering:platform==='nes'||!preferences.display.sharp?'pixelated':'auto'}} tabIndex={0} aria-label="软件屏幕"
          onPointerDown={e=>canvasTouch(e,'pointerPressed',touch)} onPointerMove={e=>canvasTouch(e,'pointerDragged',touch)}
          onPointerUp={e=>canvasTouch(e,'pointerReleased',touch)} onPointerCancel={e=>canvasTouch(e,'pointerReleased',touch)}/>
        {active&&platform==='java'&&(screen||commands.length>0)&&<LcdDisplay onPaint={screenPainted} width={size[0]} height={size[1]} renderScale={preferences.display.sharp?undefined:1} screen={screen??{id:0,title:'',kind:'form',selected:-1,items:[]}} commandsOnly={!screen}
          commands={commands} disabled={paused} display={display} player={player}/>}
        {editor&&<form key={editor.id} onSubmit={e=>{e.preventDefault();player.current?.edit?.(true,String(new FormData(e.currentTarget).get('text')),editor.id);}}>
          <label>{editor.title}<input name="text" maxLength={editor.maxLength} defaultValue={editor.text} type={editor.password?'password':'text'}/></label>
          <button>确定</button><button type="button" onClick={()=>player.current?.edit?.(false,'',editor.id)}>取消</button></form>}
    </PlayerInstrument>
  </div>;
}
