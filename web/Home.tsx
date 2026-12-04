import {Button, Card, Tabs, Typography} from 'antd';
import {ArrowRightOutlined, CodeOutlined, CopyOutlined, PlayCircleOutlined, ToolOutlined} from '@ant-design/icons';
import {environments} from './catalog';
import counterPreview from './assets/pocket-counter.png';

const boot = [
  'cd retro-software-runtime',
  './mvnw clean install',
  'cd ../retro-software-quickstart',
  './mvnw clean package',
  'java -jar target/retro-software-quickstart-0.0.1-SNAPSHOT.jar',
].join('\n');
const dependency = [
  '<dependency>',
  '  <groupId>com.hibegin</groupId>',
  '  <artifactId>retro-software-runtime</artifactId>',
  '  <version>0.0.1-SNAPSHOT</version>',
  '</dependency>',
].join('\n');
function CodeSample({text,label}:{text:string;label:string}){
  return <div className="code-sample"><div className="code-head"><span>{label}</span>
    <Typography.Text copyable={{text,icon:<CopyOutlined/>,tooltips:['复制','已复制']}}/></div>
    <pre><code>{text}</code></pre></div>;
}
export function Home(){
  return <>
    <section className="hero">
      <div className="hero-copy"><h1>Retro Software<br/><em>Runtime</em></h1>
        <p>在浏览器里运行经典手机软件与游戏。</p>
        <div className="hero-detail">从 Java ME、冒泡 MRP 和 NES 卡带，到 Nokia S40 原厂固件。直接试玩，也可以将运行时接入自己的应用。</div>
        <div className="hero-actions"><Button type="primary" size="large" href="#platforms" icon={<PlayCircleOutlined/>}>选择试玩环境</Button>
          <Button size="large" href="#start" icon={<CodeOutlined/>}>本地快速开始</Button></div>
      </div>
      <figure className="device-poster"><div className="poster-ring" aria-hidden="true"/><div className="poster-ring inner" aria-hidden="true"/>
        <span className="poster-model">NOKIA <b>5310</b></span>
        <div className="poster-handset" role="img" aria-label="Nokia 5310 外壳中显示 Pocket Counter 的实际运行画面">
          <img className="poster-case" src="./engine/5310-case.svg" alt=""/><img className="poster-screen" src={counterPreview} alt=""/>
        </div>
        <figcaption><span><b>Pocket Counter</b><br/>Java ME · 240 × 320</span><a href="#java" aria-label="进入 Java ME 试玩"><ArrowRightOutlined/></a></figcaption>
      </figure>
    </section>
    <section id="platforms" className="platform-section"><div className="section-heading"><h2>选择运行环境</h2><a href="#devices"><ToolOutlined/> 硬件验证 <ArrowRightOutlined/></a></div>
      <div className="platform-grid">{Object.entries(environments).map(([id,env])=>
        <a key={id} className={'platform-link color-'+id} href={'#'+id}>
          <Card className="platform-card"><div className="card-top"><span className="format-icon"><env.icon/></span><span className="file-format">{env.format}</span></div>
            <h3>{env.name}<ArrowRightOutlined/></h3><p>{env.description}</p></Card>
        </a>)}</div>
    </section>
    <section id="start" className="start-section"><div><div className="doc-label"><CodeOutlined/> Quick Start</div><h2>在本地启动</h2>
      <p>准备 JDK 17+、Node.js 22.12+ 和 npm。将 runtime 与 quickstart 的源码放在同一父目录，从该目录执行命令。</p>
      <p>启动后访问 <code>http://localhost:6068/</code>。当前 Maven 版本通过本机仓库分发。</p></div>
      <Tabs defaultActiveKey="run" items={[
        {key:'run',label:'运行示例站',children:<CodeSample label="终端" text={boot}/>},
        {key:'dependency',label:'Maven 接入',children:<><CodeSample label="pom.xml" text={dependency}/><p>浏览器模块位于 JAR 的 <code>META-INF/retro-runtime/browser/</code>，将整个目录挂载到宿主的同源路径。</p></>},
      ]}/>
    </section>
    <section className="compat"><h2>兼容性说明</h2><p>RM-303 09.42 已支持固件启动、LCD、键盘、音频和共享 microSD。基带注册、信号强度模拟及 S40 原厂浏览器上网目前暂缓。</p></section>
  </>;
}
