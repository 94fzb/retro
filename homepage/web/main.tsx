import {createRoot} from 'react-dom/client';
import {ConfigProvider} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {GithubOutlined} from '@ant-design/icons';
import {Home} from './Home';
import {playgroundUrl} from './url';
import {repository} from '../../web/shared/catalog';
import {Brand,Footer,theme} from '../../web/shared/Site';
import '../../web/shared/home.css';

function Homepage(){
  return <ConfigProvider locale={zhCN} theme={theme}>
    <div className="site-shell">
      <header className="site-header-bar">
        <div className="site-wrap site-header">
          <Brand href="./"/>
          <nav className="header-links" aria-label="主导航">
            <a href="#platforms">支持的平台</a>
            <a href="#features">核心能力</a>
            <a className="nav-cta" href={playgroundUrl}>在线试玩</a>
            <a className="source-link" aria-label="GitHub" href={repository}><GithubOutlined aria-hidden="true"/><span>GitHub</span></a>
          </nav>
        </div>
      </header>
      <div className="site-body">
        <main><Home/></main>
        <Footer play={playgroundUrl}/>
      </div>
    </div>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Homepage/>);
