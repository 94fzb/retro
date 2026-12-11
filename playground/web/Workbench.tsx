import {lazy,Suspense} from 'react';
import {ArrowLeftOutlined} from '@ant-design/icons';
import {createRuntimeSettings} from 'retro-software-runtime';
import 'retro-software-runtime/nokia5310.css';
import 'retro-software-runtime/lcdui.css';
import 'retro-software-runtime/player.css';
import type {PlayerDisplayControls} from 'retro-software-runtime/player';
import {SoftwarePlayer} from './SoftwarePlayer';
import {WorkbenchTools} from './WorkbenchTools';
import {environments,type Environment} from '../../web/shared/catalog';

const Firmware=lazy(()=>import('./FirmwarePlayer').then(m=>({default:m.FirmwarePlayer})));
const settings=createRuntimeSettings();

export default function Workbench({page,section}:{page:Environment|'devices';section?:string}){
  const renderSettings=(controls:PlayerDisplayControls)=><WorkbenchTools page={page} section={section} settings={settings} controls={controls}/>;
  const current=page==='devices'?null:environments[page];
  return <section className="bench-page">
    <div className="workbench-top">
      <div className="workbench-heading">
        <a className="back-link" href="#playground"><ArrowLeftOutlined aria-hidden="true"/> 在线试玩</a>
        <div className="workbench-title-row">
          <h1>{current?current.name+' 试玩台':section==='hardware'?'硬件检测':'共享存储卡'}</h1>
          {current&&<span className={'bench-format color-'+page}>{current.format}</span>}
        </div>
      </div>
      {page!=='devices'&&<nav className="bench-switch" aria-label="切换运行环境">
        {Object.entries(environments).map(([id,env])=>
          <a href={'#'+id} key={id} aria-current={page===id?'page':undefined}>
            <env.icon aria-hidden="true"/>
            <span>{env.name}</span>
          </a>)}
      </nav>}
    </div>
    {page!=='devices'&&(page==='firmware'
      ?<Suspense fallback={<p className="loading-note" role="status">正在加载固件运行器…</p>}><Firmware renderSettings={renderSettings}/></Suspense>
      :<SoftwarePlayer key={page} platform={page} settings={settings} renderSettings={renderSettings}/>)}
    {page==='devices'&&<WorkbenchTools page={page} section={section} settings={settings}/>}
  </section>;
}
