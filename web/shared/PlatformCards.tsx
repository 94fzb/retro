import {Card} from 'antd';
import {ArrowRightOutlined} from '@ant-design/icons';
import {environments} from './catalog';

export function PlatformCards({base=''}:{base?:string}){
  return <div className="platform-grid">{Object.entries(environments).map(([id,env])=>
    <a key={id} className={'platform-link color-'+id} href={base+'#'+id}>
      <Card className="platform-card">
        <div className="card-top">
          <span className="format-icon"><env.icon aria-hidden="true"/></span>
          <span className="file-format">{env.format}</span>
        </div>
        <h3><span>{env.name}</span><ArrowRightOutlined aria-hidden="true"/></h3>
        <p>{env.description}</p>
        <div className="platform-meta">
          <span className="platform-demo">{env.demo}</span>
        </div>
      </Card>
    </a>)}</div>;
}
