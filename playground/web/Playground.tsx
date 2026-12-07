import {ToolOutlined} from '@ant-design/icons';
import {PlatformCards} from '../../web/shared/PlatformCards';
export function Playground(){
  return <section className="bench-page">
    <h1>在线试玩</h1>
    <div className="section-heading"><p>在浏览器里试玩经典游戏和软件，也可以打开自己的文件。</p><a href="#devices"><ToolOutlined/> 硬件验证</a></div>
    <PlatformCards/>
  </section>;
}
