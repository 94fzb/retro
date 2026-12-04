import {useEffect, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {AudioEngine,J2meCore,Renderer,loadSave,saveData,loadPhoneFiles,savePhoneFiles,type RuntimeMessage,type UIScreen} from 'retro-software-runtime';
import {HighLevelScreen} from './HighLevelScreen';
import './style.css';

const keys: Record<string, number> = {ArrowUp:-1, ArrowDown:-2, ArrowLeft:-3, ArrowRight:-4, Enter:-5, F1:-6, F2:-7, '*':42, '#':35};
const keyCode = (key:string) => keys[key] ?? (/^\d$/.test(key) ? key.charCodeAt(0) : undefined);

function App() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const core = useRef<J2meCore | null>(null);
  const painter = useRef<Renderer | null>(null);
  const sound = useRef<AudioEngine | null>(null);
  const generation = useRef(0);
  const saves = useRef(Promise.resolve());
  const [status,setStatus] = useState('选择本地 JAR，或打开示例。');
  const [screen,setScreen] = useState<UIScreen | null>(null);
  const [commands,setCommands] = useState<{label:string}[]>([]);
  const [running,setRunning] = useState(false);
  function stop() {
    generation.current++;
    core.current?.dispose(); core.current=null;
    painter.current?.dispose(); painter.current=null;
    sound.current?.dispose(); sound.current=null;
  }
  useEffect(() => () => stop(), []);
  async function start(file?: File) {
    stop();
    const current = generation.current;
    setScreen(null); setCommands([]); setRunning(false); setStatus('正在打开…');
    const audio = sound.current = new AudioEngine();
    void audio.unlock();
    try {
      if (file && file.size > 16*1024*1024) throw Error('JAR 超过 16 MiB');
      const response = file || await fetch('./counter.jar');
      if (response instanceof Response && !response.ok) throw Error('示例加载失败');
      const bytes = new Uint8Array(await response.arrayBuffer());
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)), b => b.toString(16).padStart(2,'0')).join('');
      await saves.current;
      const [stores,files] = await Promise.all([loadSave(hash),loadPhoneFiles(hash)]);
      if (generation.current!==current) return;
      const display = painter.current = new Renderer(canvas.current!);
      const ctx = canvas.current!.getContext('2d')!;
      ctx.clearRect(0,0,240,320);
      let paint = Promise.resolve();
      function receive(data: RuntimeMessage) {
        if (generation.current!==current) return;
        switch(data.type) {
          case 'ready': setStatus(data.title || file?.name || '运行中'); setRunning(true); canvas.current?.focus(); break;
          case 'image': display.image(data.id,data.payload); break;
          case 'frame': paint=paint.then(()=>display.frame(data.commands || [])).catch(err=>{if(current===generation.current)setStatus(String(err));}); break;
          case 'ui': setScreen(data.ui ?? null); break;
          case 'commands': setCommands(data.commands as {label:string}[]); break;
          case 'store': case 'files': {
            const files = data.type==='files';
            const kind = files?'filesResult':'storeResult';
            saves.current=saves.current.then(()=>files?savePhoneFiles(hash,data.files):saveData(hash,data.stores))
              .then(()=>session.storeResult(data.requestId!,undefined,kind),error=>session.storeResult(data.requestId!,error,kind));
            break;
          }
          case 'error': case 'exited':
            stop(); setScreen(null); setCommands([]); setRunning(false); setStatus(data.message || '已退出'); break;
        }
      }
      const session = core.current = new J2meCore(receive, audio);
      await session.load(bytes,{width:240,height:320,stores,files,httpBridge:null});
    } catch(error) {
      if(current===generation.current){stop();setStatus(error instanceof Error?error.message:String(error));}
    }
  }
  return <article>
    <h1>Retro Software Runtime</h1>
    <p>在浏览器里运行 Java ME 软件。</p>
    <section aria-label="启动软件"><button onClick={()=>void start()}>运行 Pocket Counter 示例</button>
    <label>打开本地 JAR <input type="file" accept=".jar" onChange={e=>{const f=e.target.files?.[0];e.target.value='';if(f)void start(f);}}/></label></section>
    <p role="status">{status}</p>
    <div className="device" onKeyDown={e=>{const k=keyCode(e.key);if(k!==undefined && e.target===canvas.current){e.preventDefault();if(!e.repeat)core.current?.input(k,true);}}}
      onKeyUp={e=>{const k=keyCode(e.key);if(k!==undefined && e.target===canvas.current){e.preventDefault();core.current?.input(k,false);}}}>
      <canvas hidden={!!screen} ref={canvas} width="240" height="320" tabIndex={0} aria-label="软件屏幕"/>
      {screen && <HighLevelScreen screen={screen} scale={1} disabled={!running} send={input=>core.current?.uiInput(input)} imageSource={id=>painter.current?.images.get(id)}/>}
      {running && commands.map((command,i)=><button key={i} onClick={()=>core.current?.command(i)}>{command.label}</button>)}
    </div>
  </article>;
}
createRoot(document.getElementById('root')!).render(<App/>);
