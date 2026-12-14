import {useRef,useState,useEffect} from 'react';
import {openHandsetDevices,createCanvasLcd,createToneOutput} from 'retro-software-runtime';
import {parseFirmwareManifest,readFirmwarePackage,type FirmwareManifest} from 'retro-software-runtime/firmware';
import {canvasTouch,PlayerInstrument,type PlayerInstrumentProps,type PlayerStatusTone} from 'retro-software-runtime/player';
import type {FirmwareControls,FirmwareNetwork} from './handsets';
import {environments} from '../../web/shared/catalog';
import {CaptureTools} from './CaptureTools';

import {Alert,Button,Flex,Spin,Upload,type UploadFile} from 'antd';
import {InboxOutlined,PlayCircleOutlined,PoweroffOutlined,ReloadOutlined} from '@ant-design/icons';

const model = 'rm303';
const info = {name:'Nokia 5310 XpressMusic',family:'Nokia S40'};
const names=['已注册','漫游','漫游','无服务','正在搜网','未搜网','无 SIM 卡',undefined,'无线已关闭','无服务（省电）','无覆盖','入网被拒绝'];
type Part={name:string;url:string};

export function FirmwarePlayer({renderSettings,initialFiles=[]}:Pick<PlayerInstrumentProps,'renderSettings'>&{initialFiles?:File[]}){
  const [library,setLibrary]=useState<{rm303?:Part[]}>({}),[catalogError,setCatalogError]=useState('');
  const [network,setNetwork]=useState<FirmwareManifest|null>(null);
  const [loading,setLoading]=useState(true),[attempt,retry]=useState(0);
  const [selected,setFiles]=useState<(UploadFile&{initialFile?:File})[]>(()=>initialFiles.map((file,index)=>({
    name:file.name,uid:'initial-'+index,initialFile:file,
  })));
  const [running,setRunning]=useState(false),[painted,setPainted]=useState(false);
  const [status,setStatus]=useState('等待启动'),[log,setLog]=useState<string[]>([]),[warning,setWarning]=useState('');
  const canvas=useRef<HTMLCanvasElement>(null),current=useRef<AbortController|null>(null),inputs=useRef<FirmwareControls>({});
  const [radio,setRadio]=useState<FirmwareNetwork|null>(null);
  useEffect(()=>{
    const controller=new AbortController();
    void fetch('firmware-catalog.json',{signal:controller.signal}).then(async r=>{
      if(!r.ok)throw Error('暂时无法读取示例固件目录');
      setLibrary(await r.json());
    }).catch(()=>{/* Local developer presets are optional. */});
    return ()=>{controller.abort();current.current?.abort();};
  },[]);
  useEffect(()=>{
    const controller=new AbortController();
    setNetwork(null);setLoading(true);setCatalogError('');
    (async()=>{
      const res=await fetch('firmware-library/'+model+'.json',{signal:controller.signal,cache:'no-cache'});
      if(res.status===404)return;
      if(!res.ok)throw Error('暂时无法读取网络镜像清单 · HTTP '+res.status);
      const manifest=parseFirmwareManifest(await res.json(),model);
      if(!controller.signal.aborted)setNetwork(manifest);
    })().catch(e=>{if(!controller.signal.aborted)setCatalogError(String(e));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return ()=>controller.abort();
  },[attempt]);
  useEffect(()=>{if(painted)canvas.current?.focus({preventScroll:true});},[painted]);
  function stop(){current.current?.abort();inputs.current={};setRunning(false);setPainted(false);setRadio(null);}
  async function start(preset?:Part[]|FirmwareManifest) {
    stop();
    const controller=current.current=new AbortController(), signal=controller.signal;
    const note=(text:string)=>{if(!signal.aborted)setStatus(text);};
    const warn=(text:string)=>{if(!signal.aborted)setWarning(text);};
    setPainted(false);setRunning(true);setLog([]);setWarning('');note('正在读取固件…');
    const audio=createToneOutput(undefined,warn);
    void audio.unlock().catch(e=>warn(String(e)));
    let devices:Awaited<ReturnType<typeof openHandsetDevices>>|undefined;
    try{
      let files:File[]=selected.flatMap(entry=>entry.originFileObj??entry.initialFile??[]);
      if(preset && !Array.isArray(preset)){
        note('正在下载 '+info.name+' '+preset.version+' · '+(preset.bytes/1048576).toFixed(1)+' MiB');
        const res=await fetch('firmware-library/'+preset.sha256+'.zip',{signal});
        if(!res.ok)throw Error('镜像下载失败 · HTTP '+res.status);
        const bytes=await res.arrayBuffer();
        signal.throwIfAborted();
        note('正在校验镜像包并解压');
        files=await readFirmwarePackage(bytes,preset);
      }else if(preset)files=await Promise.all(preset.map(async part=>{
        const url=new URL(part.url,document.baseURI);
        if(url.origin!==location.origin)throw Error('示例固件需要同源地址');
        const res=await fetch(url,{signal});
        if(!res.ok)throw Error('无法读取 '+part.name+' · HTTP '+res.status);
        return new File([await res.blob()],part.name);
      }));
      if(!files.length||files.some(f=>f.size>64*1024*1024))throw Error('请选择所需固件，每个文件最大 64 MiB');
      signal.throwIfAborted();
      const {runFirmware}=await import('./handsets');
      devices=await openHandsetDevices('RM-303',warn,audio);
      signal.throwIfAborted();
      const paint=createCanvasLcd(canvas.current!);
      let shown=false;
      note('正在校验并启动 '+info.name);
      await runFirmware(files,{signal,devices,status:note,
        network(state){if(!signal.aborted)setRadio(state);},
        frame(frame){if(signal.aborted)return;paint(frame);if(!shown){shown=true;setPainted(true);}},
        controls(controls){if(!signal.aborted)inputs.current=controls;},
        events(events){if(!signal.aborted)setLog(events.slice(-12));},
      });
    }catch(e){note(e instanceof Error?e.message:String(e));}
    finally{
      if(devices)await devices.close();else audio.close();
      if(!signal.aborted)stop();
    }
  }
  const preset=network?.model===model?network:null;
  const local=library[model];
  const statusTone:PlayerStatusTone = running ? (painted ? 'running' : 'loading') : 'idle';

  return <div className="workbench"><div className="instructions">
    <div className="panel-meta">
      <span className="panel-tag">Nokia S40</span>
      {preset&&<span className="panel-size">{(preset.bytes/1048576).toFixed(1)} MiB</span>}
    </div>
    <h2>Nokia 5310</h2>
    {running?<div className="launch-actions" role="group" aria-label="固件运行控制">
      <Button danger icon={<PoweroffOutlined aria-hidden="true"/>} onClick={()=>{stop();setStatus('已停止');}}>{painted?'停止固件':'取消启动'}</Button>
    </div>:<>
    <Flex gap="small" wrap align="center" className="launch-actions">
      {preset
        ?<Button type="primary" icon={<PlayCircleOutlined aria-hidden="true"/>} onClick={()=>void start(preset)}>启动网络镜像 · {preset.version}</Button>
        :loading
          ?<span className="manifest-loading" role="status"><Spin size="small"/> 正在读取机型清单…</span>
          :!catalogError&&<span className="manifest-empty">此机型暂无网络镜像。</span>}
      {catalogError&&<Button icon={<ReloadOutlined aria-hidden="true"/>} onClick={()=>retry(n=>n+1)}>重试网络镜像</Button>}
      {!preset&&!loading&&!!local?.length&&<Button type="primary" ghost onClick={()=>void start(local)}>启动本机预设</Button>}
    </Flex>
    {catalogError&&<Alert className="panel-alert" type="warning" showIcon title={catalogError}/>}
    <Upload.Dragger className="package-drop" multiple fileList={selected}
      beforeUpload={()=>false} onChange={({fileList})=>setFiles(fileList)}>
      <InboxOutlined aria-hidden="true"/>
      <strong>拖入本地固件，或点击选择</strong>
      <span>同一版本的 RM-303 文件各一份<br/>.mcusw、.ppm_*、.image_*</span>
    </Upload.Dragger>
    {!!selected.length&&<Button className="selected-launch-btn" type="primary" ghost icon={<PlayCircleOutlined/>} onClick={()=>void start()}>运行所选固件（{selected.length} 个文件）</Button>}
    </>}
    {running&&painted&&<CaptureTools canvas={canvas} name={info.name}/>}
    {!!log.length&&<details className="boot-log"><summary>查看启动日志（{log.length}）</summary><ul className="events">{log.map((entry,i)=><li key={i}>{entry}</li>)}</ul></details>}
    {warning&&<Alert className="panel-alert" type="warning" title={warning} showIcon/>}
  </div><PlayerInstrument renderSettings={renderSettings} profile="firmware" name={info.family} title={running?info.name:undefined} active={running&&painted} enabled={running&&painted}
    statusTone={statusTone}
    placeholder={<div className="standby-screen">
      <img className="standby-icon" src={environments.firmware.icon} width="52" height="52" alt=""/>
      <strong>RM-303</strong>
      <span>{running?'正在引导 S40 固件…':'启动网络镜像或选择本地固件'}</span>
    </div>}
    lit={running&&painted} send={(k,d)=>inputs.current.key?.(k,d)} width={240} height={320}
    status={<><p className="status" role="status">{status}</p>
    {running&&radio&&<p className="firmware-radio">{'SIM · '+radio.operator}{radio.registration!==undefined && ' · 固件报告'+(names[radio.registration]??'未知注册状态')}{radio.strength!==undefined && ' · 固件信号 '+radio.strength+'%'}</p>}</>}>
      <canvas hidden={!painted} ref={canvas} width={240} height={320} tabIndex={0} aria-label="固件 LCD"
        onPointerDown={e=>canvasTouch(e,'pointerPressed',inputs.current.touch)} onPointerMove={e=>canvasTouch(e,'pointerDragged',inputs.current.touch)}
        onPointerUp={e=>canvasTouch(e,'pointerReleased',inputs.current.touch)} onPointerCancel={e=>canvasTouch(e,'pointerReleased',inputs.current.touch)}/>
  </PlayerInstrument></div>;
}
