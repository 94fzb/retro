import {ArrowRightOutlined,HddOutlined,SafetyCertificateOutlined} from '@ant-design/icons';
import {PlatformCards} from '../../web/shared/PlatformCards';

export function Playground(){
  return <section className="bench-page playground-hub">
    <div className="hub-hero">
      <div className="hub-eyebrow"><SafetyCertificateOutlined aria-hidden="true"/> 浏览器本地执行 · 本地文件不上传</div>
      <h1>在线试玩</h1>
      <p className="hub-lead">选择一个经典运行环境直接体验内置示例，或拖入你自己的 JAR、MRP、NES 与 Nokia 5310 固件文件。</p>
    </div>
    <PlatformCards/>
    <section className="hub-tools" aria-label="共享存储卡">
      <a className="hub-tool-card" href="#devices/storage">
        <span className="hub-tool-icon tone-storage"><HddOutlined aria-hidden="true"/></span>
        <div className="hub-tool-copy">
          <h3>共享 microSD 存储卡</h3>
          <p>管理 256 MiB FAT16 虚拟存储卡，导入文件供 Java ME（E: 盘）与 Nokia 5310 共同访问。</p>
        </div>
        <span className="hub-tool-action">打开管理 <ArrowRightOutlined aria-hidden="true"/></span>
      </a>
    </section>
  </section>;
}
