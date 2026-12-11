import {lazy,Suspense,useLayoutEffect,useSyncExternalStore} from 'react';
import {createRoot} from 'react-dom/client';
import {ConfigProvider} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {GithubOutlined} from '@ant-design/icons';
import {Playground} from './Playground';
import {environments,repository,type Environment} from '../../web/shared/catalog';
import '../../web/shared/home.css';
import './style.css';

const Workbench=lazy(()=>import('./Workbench'));
const hash=()=>location.hash.slice(1);
function subscribe(change:()=>void){window.addEventListener('hashchange',change);return ()=>window.removeEventListener('hashchange',change);}
function Logo(){return <a className="brand" href="#playground" aria-label="在线试玩首页"><span className="brand-mark" aria-hidden="true">R</span><span>在线试玩</span></a>;}
function App(){
  const [route,section]=useSyncExternalStore(subscribe,hash).split('/');
  const bench=route==='devices'||Object.hasOwn(environments,route);
  useLayoutEffect(()=>{
    window.scrollTo(0,0);
    document.title=bench?(route==='devices'?'共享存储卡':environments[route as Environment].name)+' · 在线试玩':'在线试玩';
  },[route,bench]);
  return <ConfigProvider locale={zhCN} theme={{token:{colorPrimary:'#394ecb',colorLink:'#394ecb',borderRadius:10,fontFamily:'"Inter","Noto Sans CJK SC",system-ui,sans-serif',colorText:'#161e2e',colorBorder:'#d7dde6'}}}>
    <div className="site-shell">
      <header className="site-header-bar">
        <div className="site-wrap site-header">
          <Logo/>
          <nav className="header-links" aria-label="试玩导航">
            <a href="#playground" aria-current={!bench?'page':undefined}>全部平台</a>
            <a className="source-link" href={repository}><GithubOutlined aria-hidden="true"/><span>GitHub</span></a>
          </nav>
        </div>
      </header>
      <div className="site-wrap site-body">
        <main>{bench?<Suspense fallback={<p className="loading-note" role="status">正在打开试玩台…</p>}><Workbench page={route as Environment|'devices'} section={section}/></Suspense>:<Playground/>}</main>
        <footer className="site-footer">
          <div className="footer-brand"><span className="footer-mark" aria-hidden="true">R</span><span>怀旧运行库</span></div>
          <div className="footer-links"><a href="./LICENSE">Apache-2.0</a><a href="./THIRD_PARTY.md">第三方许可</a><a href="./NOTICE">NOTICE</a></div>
        </footer>
      </div>
    </div>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<App/>);
