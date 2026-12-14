import {lazy,Suspense,useLayoutEffect,useState,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {ConfigProvider} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {GithubOutlined,HddOutlined} from '@ant-design/icons';
import {Playground} from './Playground';
import type {Launch} from './launch';
import {showSettings} from './settingsRoute';
import {registerOffline} from './offline';
import {environments,repository,type Environment} from '../../web/shared/catalog';
import {Brand,Footer,theme} from '../../web/shared/Site';
import '../../web/shared/home.css';
import './style.css';

const loadWorkbench=()=>import('./Workbench');
const Workbench=lazy(loadWorkbench);
const hash=()=>location.hash.slice(1);
function subscribe(change:()=>void){window.addEventListener('hashchange',change);return ()=>window.removeEventListener('hashchange',change);}
function App(){
  const [route,section]=useSyncExternalStore(subscribe,hash).split('/');
  const bench=route==='devices'||Object.hasOwn(environments,route);
  const [launch,setLaunch]=useState<Launch>();
  const [cardDirectory,setCardDirectory]=useState('');
  const [session,newSession]=useState(0);
  function open(request:Launch){
    if('cardDirectory' in request&&request.cardDirectory!==undefined){
      setCardDirectory(request.cardDirectory);
      // Back from a card app returns to its directory, including launches from the drawer.
      if(route!=='devices')history.replaceState(null,'','#devices/storage');
    }
    newSession(n=>n+1);
    setLaunch(request);
    location.hash=request.platform;
  }
  useLayoutEffect(()=>{
    setLaunch(request=>request?.platform===route?request:undefined);
    window.scrollTo({top:0,behavior:'instant'});
  },[route]);
  useLayoutEffect(()=>{
    const title=route==='devices'?(section==='hardware'?'硬件检测':'共享存储卡'):environments[route as Environment]?.name;
    document.title=(bench?title:'在线试玩')+' · Retro · 功能机模拟器';
  },[route,section,bench]);
  return <ConfigProvider locale={zhCN} theme={theme}>
    <div className="site-shell">
      <header className="site-header-bar">
        <div className="site-wrap site-header">
          <Brand href="#playground"/>
          <nav className="header-links" aria-label="试玩导航">
            <a href="#playground" aria-current={!bench?'page':undefined}>全部平台</a>
            {bench&&route!=='devices'
              ?<button type="button" aria-haspopup="dialog" onClick={()=>showSettings(route as Environment,'storage')}><HddOutlined aria-hidden="true"/> 存储卡</button>
              :<a href="#devices/storage" aria-current={route==='devices'?'page':undefined}><HddOutlined aria-hidden="true"/> 存储卡</a>}
            <a className="source-link" aria-label="GitHub" href={repository}><GithubOutlined aria-hidden="true"/><span>GitHub</span></a>
          </nav>
        </div>
      </header>
      <div className="site-body">
        <main className={bench?'site-wrap':undefined}>{bench?<Suspense fallback={<p className="loading-note" role="status">正在打开试玩台…</p>}>
          <Workbench page={route as Environment|'devices'} section={section} launch={launch}
            session={session} cardDirectory={cardDirectory} onOpen={open}/>
        </Suspense>:<Playground onOpen={open} onIntent={loadWorkbench}/>}</main>
        <Footer/>
      </div>
    </div>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
registerOffline();
