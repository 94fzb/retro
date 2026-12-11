import {createRoot} from 'react-dom/client';
import {ConfigProvider} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {GithubOutlined} from '@ant-design/icons';
import {Home} from './Home';
import {playgroundUrl} from './url';
import {repository} from '../../web/shared/catalog';
import '../../web/shared/home.css';

function Homepage(){
  return <ConfigProvider locale={zhCN} theme={{token:{colorPrimary:'#394ecb',colorLink:'#394ecb',borderRadius:10,fontFamily:'"Inter","Noto Sans CJK SC",system-ui,sans-serif',colorText:'#161e2e',colorBorder:'#d7dde6'}}}>
    <div className="site-shell">
      <header className="site-header-bar">
        <div className="site-wrap site-header">
          <a className="brand" href="./" aria-label="怀旧运行库首页"><span className="brand-mark" aria-hidden="true">R</span><span>怀旧运行库</span></a>
          <nav className="header-links" aria-label="主导航">
            <a href="#platforms">支持的平台</a>
            <a href="#features">核心能力</a>
            <a className="nav-cta" href={playgroundUrl}>在线试玩</a>
            <a className="source-link" href={repository}><GithubOutlined aria-hidden="true"/><span>GitHub</span></a>
          </nav>
        </div>
      </header>
      <div className="site-wrap site-body">
        <main><Home/></main>
        <footer className="site-footer">
          <div className="footer-brand"><span className="footer-mark" aria-hidden="true">R</span><span>怀旧运行库</span></div>
          <div className="footer-links"><a href={playgroundUrl}>在线试玩</a><a href="./LICENSE">Apache-2.0</a><a href="./THIRD_PARTY.md">第三方许可</a><a href="./NOTICE">NOTICE</a></div>
        </footer>
      </div>
    </div>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Homepage/>);
