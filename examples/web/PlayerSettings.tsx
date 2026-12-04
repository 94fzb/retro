import {useLayoutEffect,useRef,useSyncExternalStore} from 'react';
import type {RuntimeSettingsStore} from 'retro-software-runtime';
import type {Platform} from './software';

export function PlayerSettings({settings,platform}:{settings:RuntimeSettingsStore;platform:Platform}) {
  const ref=useRef<HTMLDialogElement>(null);
  const {display,audio,j2me,mrp}=useSyncExternalStore(settings.subscribe,settings.getSnapshot);
  const group=platform==='java'?'j2me':'mrp';
  const resolution=platform==='java'?j2me.resolution:mrp.resolution;
  useLayoutEffect(()=>settings.subscribeOpen(()=>ref.current?.showModal()),[settings]);
  return <>
    <button type="button" onClick={()=>settings.open()}>设置</button>
    <dialog ref={ref} className="player-settings" aria-label="运行设置" onKeyDown={e=>{
      e.stopPropagation();
      if(e.key==='F2'){e.preventDefault();ref.current?.close();}
    }}>
      <h2>运行设置</h2>
      {platform!=='nes'&&<fieldset><legend>显示</legend>
        <label><input type="checkbox" checked={display.sharp} onChange={e=>settings.update('display',e.target.checked?{sharp:true}:{sharp:false,imageMode:'original'})}/> 清晰绘制</label>
        <label>图片效果<select value={platform==='mrp'&&display.imageMode==='hd'?'xbr':display.imageMode} onChange={e=>{
          const mode=e.target.value;
          settings.update('display',mode==='hd'||mode==='xbr'?{imageMode:mode,sharp:true}:{imageMode:'original'});
        }}>
          <option value="original">原始像素</option><option value="xbr">xBR 边缘增强</option>
          {platform==='java'&&<option value="hd">AI 重绘（按游戏版本匹配）</option>}
        </select></label>
        <label><input type="checkbox" disabled={display.imageMode==='original'} checked={display.protectSmall} onChange={e=>settings.update('display',{protectSmall:e.target.checked})}/> 小字清晰优先</label>
        <label>下次启动分辨率<select value={resolution} onChange={e=>settings.update(group,{resolution:e.target.value})}>
          {['240x320','176x208','320x240',...(platform==='mrp'?['320x480']:[]),'360x640'].map(v=><option key={v}>{v}</option>)}</select></label>
      </fieldset>}
      <fieldset><legend>声音</legend>
        <label><input type="checkbox" checked={audio.muted} onChange={e=>settings.update('audio',{muted:e.target.checked})}/> 静音</label>
        <label>音量 <input aria-label="音量" type="range" min="0" max="100" value={audio.volume} onChange={e=>settings.update('audio',{volume:Number(e.target.value)})}/> {audio.volume}%</label>
      </fieldset>
      {!settings.stored&&<p role="status">当前浏览器只能在本次会话保留设置。</p>}
      <button type="button" onClick={()=>ref.current?.close()}>关闭设置</button>
    </dialog>
  </>;
}
