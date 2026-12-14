import type {ReactNode} from 'react';
import {handsetFace} from '../../runtime/src/platform/handset/nokia5310-artwork';
import bouncePreview from '../../homepage/web/assets/bounce-tales.png';
import brand from './phones/brand.png';
import mtk from './phones/mtk.png';

export const theme={token:{
  colorPrimary:'#086cbd',colorLink:'#005a9c',colorText:'#163451',colorBorder:'#9fb5c8',
  borderRadius:6,fontFamily:'"Inter","Noto Sans CJK SC","PingFang SC",system-ui,sans-serif',
}};

export function Brand({href}:{href:string}){
  return <a className="brand" href={href}>
    <img width="40" height="40" src={brand} alt=""/>
    <strong>Retro</strong><span>· 功能机模拟器</span>
  </a>;
}

export function PhoneShowcase({base='',children}:{base?:string;children:ReactNode}){
  return <div className="phone-showcase">
    <div className="site-wrap showcase-inner">
      <div className="showcase-copy">
        <p className="era">2005–2012</p>
        <h1>{base?'功能机模拟器':'在线试玩'}</h1>
        <p className="hero-lead">重温功能机的黄金年代</p>
        {children}
      </div>
      <div className="handsets">
        <a className="mtk-device" href={base+'#mrp'} title="进入冒泡 MRP 试玩台" aria-label="MTK 触屏手机，进入冒泡 MRP 试玩台">
          <img src={mtk} alt=""/>
        </a>
        <a className="nokia-device" href={base+'#java'} title="进入 Java ME 试玩台" aria-label="Nokia 5310 上的《蹦球传说》，进入 Java ME 试玩台">
          <img src={handsetFace} alt=""/>
          <img className="phone-display" src={bouncePreview} alt=""/>
        </a>
      </div>
    </div>
  </div>;
}

export function Footer({play}:{play?:string}){
  return <footer className="site-wrap site-footer">
    <span className="footer-brand"><img src={brand} width="26" height="26" alt=""/>Retro</span>
    <div className="footer-links">
      {play&&<a href={play}>在线试玩</a>}
      <a href="./LICENSE">Apache-2.0</a>
      <a href="./THIRD_PARTY.md">第三方许可</a>
      <a href="./NOTICE">NOTICE</a>
    </div>
  </footer>;
}
