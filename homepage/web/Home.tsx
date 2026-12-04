import {Button, Card} from 'antd';
import {ArrowRightOutlined, PlayCircleOutlined, ToolOutlined} from '@ant-design/icons';
import {environments} from './catalog';
import bouncePreview from './assets/bounce-tales.png';

export function Home(){
  return <>
    <section className="hero">
      <div className="hero-copy"><h1>Retro Software<br/><em>Runtime</em></h1>
        <p>在浏览器里运行经典手机软件与游戏。</p>
        <div className="hero-detail">在游玩场里重玩《蹦球传说》，打开自己的游戏文件，或启动 Nokia 5310 体验原厂 S40。</div>
        <div className="hero-actions"><Button type="primary" size="large" href="#platforms" icon={<PlayCircleOutlined/>}>进入游玩场</Button></div>
      </div>
      <figure className="device-poster"><div className="poster-ring" aria-hidden="true"/><div className="poster-ring inner" aria-hidden="true"/>
        <span className="poster-model">NOKIA <b>5310</b></span>
        <div className="poster-handset" role="img" aria-label="Nokia 5310 外壳中显示 蹦球传说 的实际运行画面">
          <img className="poster-case" src="./engine/5310-case.svg" alt=""/><img className="poster-screen" src={bouncePreview} alt=""/>
        </div>
        <figcaption><span><b>蹦球传说</b><br/>Java ME · AI 重绘试玩画面</span><a href="#java" aria-label="试玩《蹦球传说》"><ArrowRightOutlined/></a></figcaption>
      </figure>
    </section>
    <section id="platforms" className="platform-section"><div className="section-heading"><h2>选择运行环境</h2><a href="#devices"><ToolOutlined/> 硬件验证 <ArrowRightOutlined/></a></div>
      <div className="platform-grid">{Object.entries(environments).map(([id,env])=>
        <a key={id} className={'platform-link color-'+id} href={'#'+id}>
          <Card className="platform-card"><div className="card-top"><span className="format-icon"><env.icon/></span><span className="file-format">{env.format}</span></div>
            <h3>{env.name}<ArrowRightOutlined/></h3><p>{env.description}</p></Card>
        </a>)}</div>
    </section>
    <section className="compat"><h2>兼容性说明</h2><p>RM-303 09.42 已支持固件启动、LCD、键盘、音频和共享 microSD。基带注册、信号强度模拟及 S40 原厂浏览器上网目前暂缓。</p></section>
  </>;
}
