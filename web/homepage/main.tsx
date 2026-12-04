import {createRoot} from 'react-dom/client';
import {ConfigProvider} from 'antd';
import {GithubOutlined} from '@ant-design/icons';
import {Home} from './Home';
import {playgroundUrl} from './url';
import {repository} from '../shared/catalog';
import '../shared/home.css';

function Homepage(){
  return <ConfigProvider theme={{token:{colorPrimary:'#394ecb',borderRadius:8,fontFamily:'Inter, system-ui, sans-serif',colorText:'#1b2332'}}}>
    <div className="site-wrap"><header className="site-header">
      <a className="brand" href="./" aria-label="Retro Software 首页"><span className="brand-mark" aria-hidden="true">R</span>Retro Software</a>
      <div className="header-links"><a href="#platforms">支持的平台</a><a href={playgroundUrl}>Playground</a>
        <a className="source-link" href={repository}><GithubOutlined/><span>GitHub</span></a></div></header>
      <main><Home/></main>
      <footer className="site-footer"><span>Retro Software Runtime</span><div><a href="./LICENSE">Apache-2.0</a><a href="./THIRD_PARTY.md">第三方许可</a><a href="./NOTICE">NOTICE</a></div></footer>
    </div>
  </ConfigProvider>;
}
createRoot(document.getElementById('root')!).render(<Homepage/>);
