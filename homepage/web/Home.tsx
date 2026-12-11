import {Button} from 'antd';
import {
  ArrowRightOutlined,
  CheckCircleOutlined,
  ClockCircleOutlined,
  GithubOutlined,
  HddOutlined,
  LaptopOutlined,
  PictureOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons';
import {PlatformCards} from '../../web/shared/PlatformCards';
import {repository} from '../../web/shared/catalog';
import {playgroundUrl} from './url';
import {handsetFace} from '../../runtime/src/platform/handset/nokia5310-artwork';
import bouncePreview from './assets/bounce-tales.png';

const features = [
  {
    icon: LaptopOutlined,
    tone: 'cobalt',
    title: '纯浏览器本地运行',
    summary: '基于 WebAssembly、Canvas 2D 与 Web Audio 直接执行经典程序。拖入本地 .jar、.mrp、.nes 或固件文件时，数据始终保留在你的设备中。',
  },
  {
    icon: PictureOutlined,
    tone: 'emerald',
    title: '高清重绘与像素保护',
    summary: '支持原始像素、xBR 边缘增强与按版本校验匹配的 AI 重绘素材包，并提供「小字清晰优先」保护和自适应帧率渲染。',
  },
  {
    icon: HddOutlined,
    tone: 'violet',
    title: '共享存储卡与外设交互',
    summary: '内置 256 MiB FAT16 共享 microSD（Java ME E: 盘与 Nokia 5310 互通），提供多款机壳皮肤与移动端全屏手柄模式。',
  },
] as const;

export function Home(){
  return <>
    <section className="hero">
      <div className="hero-copy">
        <div className="hero-eyebrow"><span className="eyebrow-dot" aria-hidden="true"/>开源浏览器运行库 · 无需安装插件</div>
        <h1>怀旧<br/><em>运行库</em></h1>
        <p className="hero-lead">在浏览器里运行经典手机软件与游戏。</p>
        <p className="hero-detail">从 Java ME 和冒泡 MRP，到 NES 卡带和 Nokia S40 原厂固件，Web 应用可以通过 Runtime 接收按键、绘制画面、播放声音和读写存储卡。</p>
        <div className="hero-actions">
          <Button type="primary" size="large" href={playgroundUrl} icon={<PlayCircleOutlined aria-hidden="true"/>}>在线试玩</Button>
          <Button size="large" href={repository} icon={<GithubOutlined aria-hidden="true"/>}>GitHub 源码</Button>
        </div>
        <ul className="hero-specs" aria-label="项目特性概览">
          <li><strong>4</strong> 大运行环境</li>
          <li><strong>100%</strong> 浏览器本地执行</li>
          <li><strong>256 MiB</strong> 共享存储卡</li>
        </ul>
      </div>
      <figure className="device-poster">
        <div className="poster-glow" aria-hidden="true"/>
        <div className="poster-ring" aria-hidden="true"/>
        <div className="poster-ring inner" aria-hidden="true"/>
        <div className="poster-meta">
          <span className="poster-model">NOKIA <b>5310</b> · RM-303</span>
          <span className="poster-spec">240×320 QVGA</span>
        </div>
        <div className="poster-handset" role="img" aria-label="Nokia 5310 外壳中显示 蹦球传说 的实际运行画面">
          <img className="poster-case" src={handsetFace} alt=""/>
          <img className="poster-screen" src={bouncePreview} alt=""/>
        </div>
        <figcaption>
          <div>
            <b>蹦球传说</b>
            <span>Java ME · AI 重绘试玩画面</span>
          </div>
          <a className="poster-play" href={playgroundUrl+'#java'} aria-label="试玩《蹦球传说》">
            <ArrowRightOutlined aria-hidden="true"/>
          </a>
        </figcaption>
      </figure>
    </section>

    <section id="platforms" className="home-section">
      <div className="section-heading">
        <div>
          <h2>支持的平台</h2>
          <p className="section-sub">选择运行环境直接试玩内置示例，或打开你的本地程序包。</p>
        </div>
      </div>
      <PlatformCards base={playgroundUrl}/>
    </section>

    <section id="features" className="home-section">
      <div className="section-heading">
        <div>
          <h2>核心能力</h2>
          <p className="section-sub">一套面向经典移动端与掌机软件的模块化浏览器运行库。</p>
        </div>
      </div>
      <div className="feature-grid">
        {features.map(item=><article key={item.title} className={'feature-card tone-'+item.tone}>
          <span className="feature-icon"><item.icon aria-hidden="true"/></span>
          <h3>{item.title}</h3>
          <p>{item.summary}</p>
        </article>)}
      </div>
    </section>

    <section id="compat" className="home-section compat">
      <div className="section-heading">
        <div>
          <h2>兼容性说明</h2>
          <p className="section-sub">Nokia 5310（RM-303 09.42）当前固件支持范围与暂缓项。</p>
        </div>
      </div>
      <div className="compat-grid">
        <div className="compat-item compat-ready">
          <div className="compat-label"><CheckCircleOutlined aria-hidden="true"/> 已支持能力</div>
          <p>RM-303 09.42 固件启动、QVGA LCD 渲染、实体与虚拟键盘、提示音与音频输出，以及与 Java ME E: 盘互通的 256 MiB 共享 microSD。</p>
        </div>
        <div className="compat-item compat-deferred">
          <div className="compat-label"><ClockCircleOutlined aria-hidden="true"/> 当前暂缓</div>
          <p>基带网络注册、真实信号强度模拟以及 S40 原厂浏览器访问互联网暂未开放。</p>
        </div>
      </div>
    </section>
  </>;
}
