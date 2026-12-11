import {useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {type RuntimeSettingsStore,type LcdUiCanvas,type LcdCommand,type UIScreen} from 'retro-software-runtime';
import {FrameRate} from './FrameRate';
import {LcdDisplay} from 'retro-software-runtime/lcdui';
import {Button,Flex,Upload} from 'antd';
import {InboxOutlined,PlayCircleOutlined,SettingOutlined} from '@ant-design/icons';
import {openSoftware, programs, type Player, type Platform} from './software';
import {canvasTouch,PlayerInstrument,playerKeyCode} from 'retro-software-runtime/player';
import type {TextInputRequest} from 'retro-software-runtime';

export function SoftwarePlayer({platform,settings}:{platform:Platform;settings:RuntimeSettingsStore}) {
  const info=programs[platform];
  const frameListener=useRef<(() => void) | null>(null);
  const screenPainted=useCallback(()=>frameListener.current?.(),[]);
  const preferences=useSyncExternalStore(settings.subscribe,settings.getSnapshot);
  const [size,setSize]=useState<[number,number]>(platform==='nes'?[256,240]:[240,320]);
  const display=useRef<LcdUiCanvas|null>(null);
  const canvas=useRef<HTMLCanvasElement>(null), player=useRef<Player|null>(null), current=useRef<AbortController|null>(null);
  const [status,setStatus]=useState('等待启动'),[title,setTitle]=useState(info.demo as string);
  const [jarSha256,setJarSha256]=useState<string>();
  const [active,setActive]=useState(false),[paused,setPaused]=useState(false),[busy,setBusy]=useState(false);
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
    setActive(false);setBusy(false);setPaused(false);setScreen(null);setCommands([]);setEditor(null);setStatus(text);
  }
  async function start(file?:File) {
    stop('正在加载…');setTitle(file?.name ?? info.demo);
    const controller=current.current=new AbortController(), signal=controller.signal;
    try {
      const resolution=platform==='nes'?'256x240':preferences[platform==='java'?'j2me':'mrp'].resolution;
      const [width,height]=resolution.split('x').map(Number);
      setSize([width,height]);
      const session=await openSoftware(platform,file,{
        width,height,settings,screenPainted,
        canvas:canvas.current!,signal,
        ready(name,hash){setJarSha256(hash);setActive(true);setTitle(name);setStatus('运行中');canvas.current?.focus({preventScroll:true});},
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
  return <div className="workbench">
    <div className="instructions">
      <h2>{info.demo}</h2><p>{info.guide}</p>
      <Flex wrap gap="small"><Button type="primary" icon={<PlayCircleOutlined aria-hidden="true"/>} onClick={()=>void start()}>运行 {info.demo}</Button>
      {platform==='java'&&<Button onClick={()=>{
        settings.update('display',{imageMode:'hd',sharp:true});
        void start();
      }}>试玩《蹦球传说》AI 重绘版</Button>}
      <Button icon={<SettingOutlined aria-hidden="true"/>} onClick={()=>settings.open()}>运行设置</Button>
      </Flex>
      <Upload.Dragger className="package-drop" accept={'.'+info.format.toLowerCase()} showUploadList={false}
        beforeUpload={file=>{
          if(file.name.toLowerCase().endsWith('.'+info.format.toLowerCase())){
            setFileError('');
            void start(file);
          }else setFileError('请选择 .'+info.format.toLowerCase()+' 文件');
          return Upload.LIST_IGNORE;
        }}>
        <InboxOutlined aria-hidden="true"/>
        <strong>拖入本地 {info.format}，或点击选择</strong>
        <span>文件仅在当前浏览器中运行</span>
      </Upload.Dragger>
      {fileError&&<p role="alert">{fileError}</p>}
      {active && <div className="session-actions">
        <Button onClick={()=>{if(paused)player.current?.resume();else player.current?.pause();setPaused(!paused);setStatus(paused?'运行中':'已暂停');}}>{paused?'继续':'暂停'}</Button>
        <Button onClick={()=>stop('已退出')}>退出</Button>
        {platform==='nes'&&<><Button disabled={busy} onClick={()=>void snapshot(true)}>保存即时存档</Button><Button disabled={busy} onClick={()=>void snapshot(false)}>读取即时存档</Button></>}
      </div>}
    </div>
    <PlayerInstrument profile={platform} name={info.name} title={active?title:info.format} active={active}
      readout={active&&platform==='java'?<FrameRate listener={frameListener} paused={paused}/>:undefined}
      gameKeyVibration={preferences.j2me.gameKeyVibration!==false} jarSha256={jarSha256}
      lit={active} enabled={active&&!paused&&!editor} send={input} width={size[0]} height={size[1]}
      status={<><p className="status" role="status">{status}</p>
        {platform==='java'&&preferences.display.imageMode==='hd'&&artStatus&&<p role="status">{artStatus}</p>}</>}>
        {!active&&platform==='nes'&&<div className="idle">等待软件画面</div>}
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
