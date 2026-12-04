import {ToolOutlined} from '@ant-design/icons';
import {PlatformCards} from '../../web/shared/PlatformCards';
export function Playground(){
  return <section className="bench-page">
    <h1>Playground</h1>
    <div className="section-heading"><p>选择运行环境，试玩示例或打开自己的文件。</p><a href="#devices"><ToolOutlined/> 硬件验证</a></div>
    <PlatformCards/>
  </section>;
}
