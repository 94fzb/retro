import {lazy,Suspense} from 'react';
import {ArrowLeftOutlined} from '@ant-design/icons';
import {createRuntimeSettings} from 'retro-software-runtime';
import 'retro-software-runtime/nokia5310.css';
import 'retro-software-runtime/lcdui.css';
import 'retro-software-runtime/player.css';
import type {PlayerDisplayControls} from 'retro-software-runtime/player';
import {SoftwarePlayer} from './SoftwarePlayer';
import {WorkbenchTools} from './WorkbenchTools';
import type {Launch,CardLaunch} from './launch';
import {environments,type Environment} from '../../web/shared/catalog';

const Firmware=lazy(()=>import('./FirmwarePlayer').then(m=>({default:m.FirmwarePlayer})));
const settings=createRuntimeSettings();

interface Props {
  page:Environment|'devices';
  section?:string;
  launch?:Launch;
  session:number;
  cardDirectory:string;
  onOpen:(request:CardLaunch)=>void;
}

export default function Workbench({page,section,launch,session,cardDirectory,onOpen}:Props){
  const tools={page,section,settings,cardDirectory,onOpen};
  const renderSettings=(controls:PlayerDisplayControls)=><WorkbenchTools {...tools} controls={controls}/>;
  const current=page==='devices'?null:environments[page];
  return <section className={'player-page color-'+page}>
    <div className="workbench-top">
      <div className="workbench-heading">
        <a className="back-link" href="#playground" aria-label="返回全部平台" title="返回全部平台"><ArrowLeftOutlined aria-hidden="true"/></a>
        <div className="workbench-title-row">
          <h1>{current?current.name+' 试玩台':section==='hardware'?'硬件检测':'共享存储卡'}</h1>
          {current&&<span className={'bench-format color-'+page}>{current.format}</span>}
        </div>
      </div>
      {page!=='devices'&&<nav className="bench-switch" aria-label="切换运行环境">
        {Object.entries(environments).map(([id,env])=>
          <a href={'#'+id} className={'color-'+id} key={id} aria-current={page===id?'page':undefined}>
            <img src={env.icon} width="22" height="22" alt=""/>
            <span>{env.name}</span>
          </a>)}
      </nav>}
    </div>
    {page!=='devices'&&(page==='firmware'
      ?<Suspense fallback={<p className="loading-note" role="status">正在加载固件运行器…</p>}><Firmware initialFiles={launch?.platform==='firmware'?launch.files:undefined} renderSettings={renderSettings}/></Suspense>
      :<SoftwarePlayer key={page+session} platform={page} settings={settings} launch={launch?.platform===page?launch:undefined} renderSettings={renderSettings}/>)}
    {page==='devices'&&<WorkbenchTools {...tools}/>}
  </section>;
}
