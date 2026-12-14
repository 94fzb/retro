import {ArrowRightOutlined,MobileOutlined,PlayCircleFilled} from '@ant-design/icons';
import {environments,type Environment} from './catalog';

type Software=Exclude<Environment,'firmware'>;

export function PlatformCards({base='',play}:{base?:string;play?:(platform:Software)=>void}){
  return <div className="platform-grid">{(Object.keys(environments) as Environment[]).map(id=>{
    const env=environments[id];
    const href=base+'#'+id;
    return <article className={'platform-card color-'+id} key={id}>
      <a className="platform-link" href={href}>
        <div className="platform-art"><img src={env.icon} width="76" height="76" alt=""/></div>
        <div className="platform-title">
          <h3>{env.name}<ArrowRightOutlined aria-hidden="true"/></h3>
          <span>{env.badge}</span>
        </div>
        {!play&&<p>{env.description}</p>}
      </a>
      {play&&(id==='firmware'
        ?<a href={href} className="platform-demo"><MobileOutlined aria-hidden="true"/>Nokia 5310</a>
        :<button type="button" className="platform-demo" onClick={()=>play(id)}>
          <PlayCircleFilled aria-hidden="true"/>试玩《{env.demo}》
        </button>)}
    </article>;
  })}</div>;
}
