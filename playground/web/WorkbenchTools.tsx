import {useLayoutEffect,useRef} from 'react';
import {createPortal} from 'react-dom';
import {Button,Card,ConfigProvider,Tabs} from 'antd';
import {CloseOutlined,HddOutlined,SettingOutlined,ToolOutlined} from '@ant-design/icons';
import type {RuntimeSettingsStore} from 'retro-software-runtime';
import type {PlayerDisplayControls} from 'retro-software-runtime/player';
import {CardManager} from './CardManager';
import {DeviceLab} from './DeviceLab';
import {PlayerSettings} from './PlayerSettings';
import type {Environment} from '../../web/shared/catalog';

interface Props {
  page:Environment|'devices';
  section?:string;
  settings:RuntimeSettingsStore;
  controls?:PlayerDisplayControls;
}

export function WorkbenchTools({page,section,settings,controls}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const devicePage=page==='devices';
  const active=section==='storage'||section==='hardware'?section:devicePage?'storage':'settings';
  const open=!devicePage && ['settings','storage','hardware'].includes(section??'');
  const show=(key:string)=>{location.hash=page+'/'+key;};
  const close=()=>{location.hash=page;};
  useLayoutEffect(()=>settings.subscribeOpen(section=>{
    location.hash=page+'/'+(section==='saves'?'storage':'settings');
  }),[page,settings]);
  useLayoutEffect(()=>{
    const panel=dialog.current;
    if(open&&panel){
      panel.showModal();
      return ()=>panel.close();
    }
  },[open]);

  const tabs=<Tabs activeKey={active} onChange={show} items={[
    ...(!devicePage?[{key:'settings',label:'运行设置',icon:<SettingOutlined aria-hidden="true"/>,children:<>
      {controls?.appearance&&<div className="player-preference">{controls.appearance}</div>}
      {controls?.fullscreenLayout&&<div className="player-preference"><label>全屏操作布局{controls.fullscreenLayout}</label></div>}
      {page!=='firmware'&&<PlayerSettings platform={page} settings={settings}/>}
    </>}]:[]),
    {key:'storage',label:'存储卡',icon:<HddOutlined aria-hidden="true"/>,children:<CardManager/>},
    {key:'hardware',label:'硬件检测',icon:<ToolOutlined aria-hidden="true"/>,children:<DeviceLab/>},
  ]}/>;
  if(devicePage)return <Card className="tools-card">{tabs}</Card>;
  return <>
    <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={()=>show('settings')}>设置</button>
    {open&&createPortal(<dialog className="workbench-settings" aria-labelledby="workbench-settings-title" ref={dialog}
      onCancel={event=>{event.preventDefault();close();}}
      onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation();}}
      onClick={event=>{if(event.target===event.currentTarget)close();}}>
      <ConfigProvider getPopupContainer={()=>dialog.current!}>
        <div className="settings-panel">
          <div className="settings-heading"><h2 id="workbench-settings-title">设置</h2>
            <Button type="text" icon={<CloseOutlined/>} aria-label="关闭设置" onClick={close}/>
          </div>
          {tabs}
        </div>
      </ConfigProvider>
    </dialog>,document.body)}
  </>;
}
