import {PhoneShowcase} from '../../web/shared/Site';
import {
  ArrowRightOutlined,
  GithubOutlined,
  HddOutlined,
  LaptopOutlined,
  PictureOutlined,
  PlayCircleOutlined,
} from '@ant-design/icons';
import {PlatformCards} from '../../web/shared/PlatformCards';
import {environments,repository,type Environment} from '../../web/shared/catalog';
import {playgroundUrl} from './url';

const features = [
  {
    icon: LaptopOutlined,
    tone: 'cobalt',
    title: '浏览器本地运行',
    summary: '浏览器通过 WebAssembly、Canvas 2D 和 Web Audio 运行经典程序。本地文件保留在设备上。',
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
    summary: 'Java ME 的 E: 盘和 Nokia 5310 共用一张 256 MiB microSD 卡。试玩台可从卡内打开程序，支持触屏、键盘和标准手柄。',
  },
] as const;

const checks:Record<Environment,{sample:string;result:string}>={
  java:{sample:'口袋计数器',result:'软键计数、表单重绘，重新打开后读取 RMS 记录。'},
  mrp:{sample:'方块采集',result:'方向键移动、确定键得分，重启后保留分数。'},
  firmware:{sample:'5310 · RM-303 09.42',result:'红色版固件启动、进入事务管理器、浏览共享卡目录并返回待机。'},
  nes:{sample:'棋盘测试卡',result:'按键变色、电池存档与三个即时存档槽位的独立读写。'},
};

export function Home(){
  return <>
    <PhoneShowcase base={playgroundUrl}>
      <div className="showcase-actions">
        <a className="action-key" href={playgroundUrl}><PlayCircleOutlined aria-hidden="true"/>在线试玩</a>
        <a className="action-key secondary" href={repository}><GithubOutlined aria-hidden="true"/>GitHub 源码</a>
      </div>
    </PhoneShowcase>
    <div className="site-wrap">
    <section id="platforms" className="home-section">
      <div className="library-heading"><h2>支持的平台</h2></div>
      <PlatformCards base={playgroundUrl}/>
    </section>

    <section id="features" className="home-section">
      <div className="library-heading"><h2>核心能力</h2></div>
      <div className="feature-grid">
        {features.map(item=><article key={item.title} className={'feature-card tone-'+item.tone}>
          <span className="feature-icon"><item.icon aria-hidden="true"/></span>
          <h3>{item.title}</h3>
          <p>{item.summary}</p>
        </article>)}
      </div>
    </section>

    <section id="compat" className="home-section compat">
      <div className="library-heading">
        <h2>兼容性实测</h2>
        <a className="compat-link" href={repository+'/tree/main/playground/test'}>测试方法 <ArrowRightOutlined aria-hidden="true"/></a>
      </div>
      <ul className="compat-list">
        {(Object.keys(checks) as Environment[]).map(id=><li key={id}>
          <a href={playgroundUrl+'#'+id}>
            <img width="30" height="30" src={environments[id].icon} alt=""/>
            <strong>{environments[id].name}</strong>
            <span>{checks[id].sample}</span>
            <p>{checks[id].result}</p>
            <ArrowRightOutlined aria-hidden="true"/>
          </a>
        </li>)}
      </ul>
      <p className="compat-note">以上结果仅覆盖所列样本。S40 基带注册、信号强度模拟与原厂浏览器联网暂未开放。</p>
    </section>
    </div>
  </>;
}
