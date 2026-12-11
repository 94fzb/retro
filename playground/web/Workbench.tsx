import {lazy,Suspense} from 'react';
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
  return <section className="bench-page"><a className="back-link" href="#playground">← 在线试玩</a>
    <h1>{page==='devices'?'浏览器硬件验证':environments[page].name+' 试玩台'}</h1>
    {page!=='devices'&&<>
      <div className="bench-switch" aria-label="切换运行环境">{Object.entries(environments).map(([id,env])=>
        <a href={'#'+id} key={id} aria-current={page===id?'page':undefined}>{env.name}</a>)}</div>
      {page==='firmware'?<Suspense fallback={<p role="status">正在加载固件运行器…</p>}><Firmware renderSettings={renderSettings}/></Suspense>:<SoftwarePlayer key={page} platform={page} settings={settings} renderSettings={renderSettings}/>}
    </>}
    {page==='devices'&&<WorkbenchTools page={page} section={section} settings={settings}/>}
  </section>;
}
