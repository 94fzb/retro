import {createRuntimeSettings} from 'retro-software-runtime';
import {useEffect,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {SoftwarePlayer} from './SoftwarePlayer';
import {FirmwarePlayer} from './FirmwarePlayer';
import {CardManager} from './CardManager';
import {DeviceLab} from './DeviceLab';
import {programs,type Platform} from './software';
import './style.css';

const platforms={...programs,firmware:{name:'手机固件',format:'Nokia S40',detail:'原厂 LCD、键盘与声音'}};
type Page=Platform|'firmware';
function currentPage():Page {
  const id=location.hash.slice(1);
  return Object.hasOwn(platforms,id)?id as Page:'java';
}
const settings=createRuntimeSettings();
function App(){
  const [page,setPage]=useState(currentPage);
  useEffect(()=>{const changed=()=>setPage(currentPage());window.addEventListener('hashchange',changed);return ()=>window.removeEventListener('hashchange',changed);},[]);
  return <article>
    <header className="masthead"><span>Retro Software Runtime</span><a href="./NOTICE">开源许可</a></header>
    <h1>浏览器试玩台</h1><p className="intro">选择运行环境，打开内置示例或自己的软件。</p>
    <nav aria-label="运行环境">{(Object.entries(platforms) as [Page,typeof platforms[Page]][]).map(([id,p])=>
      <a key={id} href={'#'+id} aria-current={page===id?'page':undefined}><span className="format">{p.format}</span><strong>{p.name}</strong><small>{p.detail}</small></a>)}</nav>
    {page==='firmware'?<FirmwarePlayer/>:<SoftwarePlayer key={page} platform={page} settings={settings}/>}
    <CardManager/>
    <DeviceLab/>
  </article>;
}
createRoot(document.getElementById('root')!).render(<App/>);
