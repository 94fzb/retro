import {lazy,Suspense,useLayoutEffect,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {ConfigProvider} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {GithubOutlined} from '@ant-design/icons';
import {Home} from './Home';
import {environments,repository,type Environment} from './catalog';
import './style.css';
import './home.css';

const Workbench=lazy(()=>import('./Workbench'));
const hash=()=>location.hash.slice(1);
function subscribe(change:()=>void){window.addEventListener('hashchange',change);return ()=>window.removeEventListener('hashchange',change);}
function Logo(){return <a className="brand" href="#home" aria-label="Retro Software 首页"><span className="brand-mark" aria-hidden="true">R</span>Retro Software</a>;}
function App(){
  const [route,section]=useSyncExternalStore(subscribe,hash).split('/');
  const bench=route==='devices'||Object.hasOwn(environments,route);
  useLayoutEffect(()=>{
    if(route==='platforms'||route==='start')document.getElementById('platforms')?.scrollIntoView();
    else window.scrollTo(0,0);
    document.title=bench?(route==='devices'?'硬件验证':environments[route as Environment].name)+' · Retro Software':'Retro Software · 项目主页';
  },[route,bench]);
  return <ConfigProvider locale={zhCN} theme={{token:{colorPrimary:'#394ecb',borderRadius:8,fontFamily:'Inter, system-ui, sans-serif',colorText:'#1b2332'}}}>
    <div className="site-wrap"><header className="site-header"><Logo/><div className="header-links"><a href="#platforms">支持的平台</a><a href="#devices">硬件验证</a>
      <a className="source-link" href={repository}><GithubOutlined/><span>GitHub</span></a></div></header>
    <main>{bench?<Suspense fallback={<p role="status">正在打开试玩台…</p>}><Workbench page={route as Environment|'devices'} section={section}/></Suspense>:<Home/>}</main>
    <footer className="site-footer"><span>Retro Software Runtime</span><div><a href="./LICENSE">Apache-2.0</a><a href="./THIRD_PARTY.md">第三方许可</a><a href="./NOTICE">NOTICE</a></div></footer></div>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
