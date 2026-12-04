import {useLayoutEffect,useRef,useSyncExternalStore} from 'react';
import {handsetFontFamily} from '../../src/core/handset/font';
import type {FirmwareNetwork} from './handsets';

function subscribe(change:()=>void) {
  window.addEventListener('online',change);
  window.addEventListener('offline',change);
  return ()=>{window.removeEventListener('online',change);window.removeEventListener('offline',change);};
}
export function useBrowserOnline() {
  return useSyncExternalStore(subscribe,()=>navigator.onLine);
}
const names=['已注册','漫游','漫游','无服务','正在搜网','未搜网','无 SIM 卡',undefined,'无线已关闭','无服务（省电）','无覆盖','入网被拒绝'];
function showSimulated({standby,registration}:FirmwareNetwork) {
  return standby && registration!==undefined && registration>=3 && registration!==6 && registration!==8;
}
export function networkDescription(state:FirmwareNetwork,online:boolean) {
  const parts=['虚拟 SIM · '+state.operator];
  if(state.registration!==undefined)parts.push('固件报告'+(names[state.registration]??'未知注册状态'));
  if(state.strength!==undefined)parts.push('固件信号 '+state.strength+'%');
  if(showSimulated(state))parts.push('待机信号由浏览器模拟（'+(online?'在线':'离线')+'）');
  return parts.join(' · ');
}
export function StandbyNetwork({state,online}:{state:FirmwareNetwork;online:boolean}) {
  const ref=useRef<HTMLCanvasElement>(null);
  const visible=showSimulated(state);
  useLayoutEffect(()=>{
    const ctx=ref.current?.getContext('2d');
    if(!ctx||!visible)return;
    const font='bold 16px '+handsetFontFamily;
    const paint=()=>{
      ctx.clearRect(0,0,240,320);
      // Preserve the stock aerial and battery on either side of the bars.
      for(let i=0;i<4;i++){
        const height=3+i*3;
        ctx.fillStyle='#333';ctx.fillRect(13+i*4,17-height,4,height+1);
        ctx.fillStyle=online?'#fff':'#888';ctx.fillRect(13+i*4,17-height,3,height);
      }
      ctx.font=font;ctx.lineWidth=2;ctx.strokeStyle='#333';ctx.fillStyle='#fff';
      ctx.strokeText(state.operator,3,38);ctx.fillText(state.operator,3,38);
    };
    paint();
    let active=true;
    if(!document.fonts.check(font,state.operator))
      void document.fonts.load(font,state.operator).then(()=>{if(active)paint();},()=>{});
    return ()=>{active=false;};
  },[visible,online,state.operator]);
  if(!visible)return null;
  return <canvas ref={ref} className="standby-network" width={240} height={320}
    aria-label={state.operator+'，浏览器模拟信号'+(online?'满格':'零格')}/>;
}
