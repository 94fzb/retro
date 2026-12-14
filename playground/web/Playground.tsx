import {useRef,useState} from 'react';
import {ArrowRightOutlined,CheckCircleOutlined,FolderOpenOutlined,SafetyCertificateOutlined} from '@ant-design/icons';
import {PhoneShowcase} from '../../web/shared/Site';
import sd from '../../web/shared/phones/sd.png';
import {PlatformCards} from '../../web/shared/PlatformCards';
import {environments} from '../../web/shared/catalog';
import {offlineCounter,useOfflineReady} from './offline';
import {softwareLimit,softwarePlatform,type Launch} from './launch';

export function Playground({onOpen,onIntent}:{onOpen:(request:Launch)=>void;onIntent:()=>Promise<unknown>}){
  const picker=useRef<HTMLInputElement>(null);
  const [error,setError]=useState('');
  const [dragging,setDragging]=useState(false);
  const offlineReady=useOfflineReady();
  const [opening,setOpening]=useState(false);
  async function openCounter(){
    setOpening(true);setError('');
    try{
      const file=await offlineCounter();
      if(picker.current)onOpen({platform:'java',file});
    }catch{
      setError('无法读取口袋计数器，请联网刷新后重试。');
    }finally{setOpening(false);}
  }
  const prepare=()=>{void onIntent().catch(()=>{/* Retry the import on navigation. */});};

  function choose(files:File[]){
    if(!files.length)return;
    if(files.every(file=>/\.(mcusw|(?:ppm|image)(?:_\w+)?)$/i.test(file.name))){
      if(files.some(file=>file.size>64*1024*1024))return setError('每个固件文件不能超过 64 MiB');
      return onOpen({platform:'firmware',files});
    }
    if(files.length>1)return setError('请一次打开一个程序，或同一版本的 Nokia 5310 固件文件。');
    const file=files[0];
    const platform=softwarePlatform(file.name);
    if(!platform)return setError('请选择 JAR、MRP、NES 或 RM-303 固件文件（.mcusw、.ppm_*、.image_*）。');
    if(file.size>softwareLimit)return setError('程序文件不能超过 32 MiB');
    onOpen({platform,file});
  }

  return <section className="playground-hub" onPointerEnter={prepare} onFocus={prepare}
    onDragOver={event=>{
      if(!event.dataTransfer.types.includes('Files'))return;
      event.preventDefault();
      event.dataTransfer.dropEffect='copy';
      setDragging(true);
    }}
    onDragLeave={event=>{if(!event.currentTarget.contains(event.relatedTarget as Node|null))setDragging(false);}}
    onDrop={event=>{
      event.preventDefault();
      setDragging(false);
      choose(Array.from(event.dataTransfer.files));
    }}>
    <PhoneShowcase>
      <input hidden multiple type="file" ref={picker} onChange={event=>{
        choose(Array.from(event.target.files??[]));
        event.target.value='';
      }}/>
      <div className="showcase-actions">
        <button type="button" className="action-key hub-open" data-dragging={dragging} onClick={()=>picker.current?.click()}>
          <FolderOpenOutlined aria-hidden="true"/>
          {dragging?'松开以打开文件':'打开本地文件'}
        </button>
        <span className="hub-drop-label">或拖入文件</span>
      </div>
    </PhoneShowcase>
    <div className="site-wrap hub-library">
      {error&&<p className="hub-error" role="alert">{error}</p>}
      <div className="library-heading">
        <h2>选择平台</h2>
        <span><SafetyCertificateOutlined aria-hidden="true"/> 本地运行，文件不上传</span>
      </div>
      <PlatformCards play={platform=>onOpen({platform})}/>
      <div className="hub-tools">
        <a className="hub-tool-card" href="#devices/storage">
          <img src={sd} width="36" height="36" alt=""/>
          <strong>共享 microSD 存储卡</strong>
          <span>256 MiB · FAT16</span>
          <ArrowRightOutlined aria-hidden="true"/>
        </a>
        <button type="button" className="hub-tool-card" onClick={openCounter} disabled={opening}>
          <img src={environments.java.icon} width="36" height="36" alt=""/>
          <strong>{opening?'正在打开…':'口袋计数器'}</strong>
          <span>Java ME</span>
          {offlineReady&&<small><CheckCircleOutlined aria-hidden="true"/> 离线可用</small>}
          <ArrowRightOutlined aria-hidden="true"/>
        </button>
      </div>
    </div>
  </section>;
}
