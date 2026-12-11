import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {type RuntimeSettingsStore,type LcdUiCanvas,type LcdCommand,type UIScreen} from 'retro-software-runtime';
import {FrameRate} from './FrameRate';
import {LcdDisplay} from 'retro-software-runtime/lcdui';
import {Alert,Button,Flex,Upload} from 'antd';
import {
  ControlOutlined,
  HistoryOutlined,
  InboxOutlined,
  MobileOutlined,
  PauseCircleOutlined,
  PictureOutlined,
  PlayCircleOutlined,
  PoweroffOutlined,
  ReloadOutlined,
  SaveOutlined,
} from '@ant-design/icons';
import {openSoftware, programs, type Player, type Platform} from './software';
import {canvasTouch,PlayerInstrument,playerKeyCode,type PlayerInstrumentProps,type PlayerStatusTone} from 'retro-software-runtime/player';
import type {TextInputRequest} from 'retro-software-runtime';

const imageModeLabels = {original:'原始像素',xbr:'xBR 增强',hd:'AI 重绘'} as const;

export function SoftwarePlayer({platform,settings,renderSettings}:{platform:Platform;settings:RuntimeSettingsStore}&Pick<PlayerInstrumentProps,'renderSettings'>) {
  const info=programs[platform];
  const frameListener=useRef<(() => void) | null>(null);
  const screenPainted=useCallback(()=>frameListener.current?.(),[]);
  const preferences=useSyncExternalStore(settings.subscribe,settings.getSnapshot);
  const [size,setSize]=useState<[number,number]>(platform==='nes'?[256,240]:[240,320]);
  const display=useRef<LcdUiCanvas|null>(null);
  const canvas=useRef<HTMLCanvasElement>(null), player=useRef<Player|null>(null), current=useRef<AbortController|null>(null);
  const [status,setStatus]=useState('等待启动'),[title,setTitle]=useState(info.demo as string);
  const [jarSha256,setJarSha256]=useState<string>();
  const [active,setActive]=useState(false),[paused,setPaused]=useState(false),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false);
  const [screen,setScreen]=useState<UIScreen|null>(null),[commands,setCommands]=useState<LcdCommand[]>([]);
  const [editor,setEditor]=useState<TextInputRequest|null>(null);
  const [artStatus,setArtStatus]=useState('');
  const [fileError,setFileError]=useState('');
  useEffect(()=>()=>current.current?.abort(),[]);
  useEffect(()=>{
    if(active&&!screen&&!editor)canvas.current?.focus({preventScroll:true});
  },[active,!!screen,!!editor]);
  function stop(text:string) {
    current.current?.abort();player.current=null;setArtStatus('');
    setActive(false);setBusy(false);setPaused(false);setLoading(false);setScreen(null);setCommands([]);setEditor(null);setStatus(text);
  }
  async function start(file?:File) {
    stop('正在加载…');setLoading(true);setTitle(file?.name ?? info.demo);
    const controller=current.current=new AbortController(), signal=controller.signal;
    try {
      const resolution=platform==='nes'?'256x240':preferences[platform==='java'?'j2me':'mrp'].resolution;
      const [width,height]=resolution.split('x').map(Number);
      setSize([width,height]);
      const session=await openSoftware(platform,file,{
        width,height,settings,screenPainted,
        canvas:canvas.current!,signal,
        ready(name,hash){setJarSha256(hash);setLoading(false);setActive(true);setTitle(name);setStatus('运行中');canvas.current?.focus({preventScroll:true});},
        end(text){if(!signal.aborted)stop(text);}, note(text){if(!signal.aborted)setStatus(text);},
        screen:setScreen,commands:setCommands,editor:setEditor,artStatus:setArtStatus,
      });
      if(!signal.aborted)player.current=session;
    } catch(error){if(!signal.aborted)stop(error instanceof Error?error.message:String(error));}
  }
  function input(key:string,down:boolean) {
    const code=playerKeyCode(platform,key);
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
  const currentMode=platform==='mrp'&&preferences.display.imageMode==='hd'?'xbr':preferences.display.imageMode;
  const statusTone:PlayerStatusTone = active ? (paused ? 'paused' : 'running') : loading ? 'loading' : 'idle';

  return <div className="workbench">
    <div className="instructions">
      <div className="panel-meta">
        <span className="panel-tag">内置示例</span>
        {platform!=='nes'&&<button type="button" className="mode-pill" onClick={()=>{location.hash=platform+'/settings';}}>
          画面：{imageModeLabels[currentMode]}
        </button>}
      </div>
      <h2>{info.demo}</h2>
      <p className="panel-guide">{info.guide}</p>
      <Flex wrap gap="small" className="launch-actions">
        <Button type="primary" loading={loading} icon={active?<ReloadOutlined aria-hidden="true"/>:<PlayCircleOutlined aria-hidden="true"/>}
          onClick={()=>void start()}>{active?'重新运行':'运行《'+info.demo+'》'}</Button>
        {platform==='java'&&<Button icon={<PictureOutlined aria-hidden="true"/>} onClick={()=>{
          settings.update('display',{imageMode:'hd',sharp:true});
          void start();
        }}>AI 重绘版试玩</Button>}
      </Flex>
      {active && <div className="session-actions" role="group" aria-label="运行控制">
        <span className="session-actions-label">当前会话</span>
        <Flex wrap gap="small">
          <Button icon={paused?<PlayCircleOutlined aria-hidden="true"/>:<PauseCircleOutlined aria-hidden="true"/>}
            onClick={()=>{if(paused)player.current?.resume();else player.current?.pause();setPaused(!paused);setStatus(paused?'运行中':'已暂停');}}>
            {paused?'继续':'暂停'}
          </Button>
          <Button danger icon={<PoweroffOutlined aria-hidden="true"/>} onClick={()=>stop('已退出')}>退出</Button>
          {platform==='nes'&&<>
            <Button icon={<SaveOutlined aria-hidden="true"/>} disabled={busy} onClick={()=>void snapshot(true)}>保存即时存档</Button>
            <Button icon={<HistoryOutlined aria-hidden="true"/>} disabled={busy} onClick={()=>void snapshot(false)}>读取即时存档</Button>
          </>}
        </Flex>
      </div>}
      <Upload.Dragger className={'package-drop'+(active?' compact':'')} accept={'.'+info.format.toLowerCase()} showUploadList={false}
        beforeUpload={file=>{
          if(file.name.toLowerCase().endsWith('.'+info.format.toLowerCase())){
            setFileError('');
            void start(file);
          }else setFileError('请选择 .'+info.format.toLowerCase()+' 文件');
          return Upload.LIST_IGNORE;
        }}>
        <InboxOutlined aria-hidden="true"/>
        <strong>拖入本地 {info.format} 文件，或点击选择</strong>
        <span>仅在当前浏览器本地运行，文件不会上传</span>
      </Upload.Dragger>
      {fileError&&<Alert className="panel-alert" type="error" showIcon title={fileError}/>}
    </div>
    <PlayerInstrument renderSettings={renderSettings} profile={platform} name={info.name} title={active?title:undefined} active={active}
      statusTone={statusTone}
      readout={active&&platform==='java'?<FrameRate listener={frameListener} paused={paused}/>:undefined}
      placeholder={<div className="standby-screen">
        <span className="standby-icon">{platform==='nes'?<ControlOutlined/>:<MobileOutlined/>}</span>
        <strong>{info.demo}</strong>
        <span>{loading?'正在初始化运行环境…':'点击「运行」或拖入本地 '+info.format}</span>
      </div>}
      gameKeyVibration={preferences.j2me.gameKeyVibration!==false} jarSha256={jarSha256}
      lit={active} enabled={active&&!paused&&!editor} send={input} width={size[0]} height={size[1]}
      status={<><p className="status" role="status">{status}</p>
        {platform==='java'&&preferences.display.imageMode==='hd'&&artStatus&&<p className="art-status" role="status">{artStatus}</p>}</>}>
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
