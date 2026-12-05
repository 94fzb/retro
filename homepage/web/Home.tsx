import {Button} from 'antd';
import {ArrowRightOutlined, ToolOutlined} from '@ant-design/icons';
import {PlatformCards} from '../../web/shared/PlatformCards';
import {playgroundUrl} from './url';
import {handsetFace} from '../../runtime/src/platform/handset/nokia5310-artwork';
import bouncePreview from './assets/bounce-tales.png';

export function Home(){
  return <>
    <section className="hero">
      <div className="hero-copy"><h1>Retro<br/><em>Runtime</em></h1>
        <p>在浏览器里运行经典手机软件与游戏的开源运行库。</p>
        <div className="hero-detail">从 Java ME 和冒泡 MRP，到 NES 卡带和 Nokia S40 原厂固件，Web 应用可以通过 Runtime 接收按键、绘制画面、播放声音和读写存储卡。</div>
        <div className="hero-actions"><Button type="primary" size="large" href={playgroundUrl} icon={<ArrowRightOutlined/>}>打开 Playground</Button></div>
      </div>
      <figure className="device-poster"><div className="poster-ring" aria-hidden="true"/><div className="poster-ring inner" aria-hidden="true"/>
        <span className="poster-model">NOKIA <b>5310</b></span>
        <div className="poster-handset" role="img" aria-label="Nokia 5310 外壳中显示 蹦球传说 的实际运行画面">
          <img className="poster-case" src={handsetFace} alt=""/><img className="poster-screen" src={bouncePreview} alt=""/>
        </div>
        <figcaption><span><b>蹦球传说</b><br/>Java ME · AI 重绘试玩画面</span><a href={playgroundUrl+'#java'} aria-label="试玩《蹦球传说》"><ArrowRightOutlined/></a></figcaption>
      </figure>
    </section>
    <section id="platforms" className="platform-section"><div className="section-heading"><h2>支持的平台</h2><a href={playgroundUrl+'#devices'}><ToolOutlined/> 硬件验证 <ArrowRightOutlined/></a></div>
      <PlatformCards base={playgroundUrl}/>
    </section>
    <section className="compat"><h2>兼容性说明</h2><p>RM-303 09.42 已支持固件启动、LCD、键盘、音频和共享 microSD。基带注册、信号强度模拟及 S40 原厂浏览器上网目前暂缓。</p></section>
  </>;
}
