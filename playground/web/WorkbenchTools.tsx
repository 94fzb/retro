import {useLayoutEffect,useRef} from 'react';
import {createPortal} from 'react-dom';
import {Button,Card,ConfigProvider,Form,Select,Tabs} from 'antd';
import {CloseOutlined,HddOutlined,SettingOutlined,ToolOutlined} from '@ant-design/icons';
import type {RuntimeSettingsStore} from 'retro-software-runtime';
import type {FullscreenJavaLayout,HandsetAppearance,PlayerDisplayControls} from 'retro-software-runtime/player';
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

const appearanceOptions: {value:HandsetAppearance;label:string}[] = [
  {value:'5310',label:'Nokia 5310 XpressMusic · 红色'},
  {value:'5310-blue',label:'Nokia 5310 XpressMusic · 蓝色'},
  {value:'keypad',label:'通用键盘'},
];

const javaLayoutOptions: {value:FullscreenJavaLayout;label:string}[] = [
  {value:'touch',label:'触屏模式'},
  {value:'game',label:'游戏模式（虚拟手柄）'},
  {value:'keypad',label:'完整手机键盘'},
];

export function WorkbenchTools({page,section,settings,controls}:Props){
  const dialog=useRef<HTMLDialogElement>(null);
  const panelRef=useRef<HTMLDivElement>(null);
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
      panelRef.current?.focus({preventScroll:true});
      return ()=>panel.close();
    }
  },[open]);

  const displayControls=(controls?.handsetAppearance||controls?.javaLayout)
    ?<Form layout="vertical" component="div" className="settings-form display-controls-form">
      {controls.handsetAppearance&&<Form.Item label="手机外观" htmlFor="handset-appearance">
        <Select<HandsetAppearance> id="handset-appearance" value={controls.handsetAppearance.value}
          options={appearanceOptions} onChange={controls.handsetAppearance.onChange}/>
      </Form.Item>}
      {controls.javaLayout&&<Form.Item label="全屏操作布局" htmlFor="fullscreen-layout">
        <Select<FullscreenJavaLayout> id="fullscreen-layout" value={controls.javaLayout.value}
          options={javaLayoutOptions} onChange={controls.javaLayout.onChange}/>
      </Form.Item>}
    </Form>
    :<>
      {controls?.appearance&&<div className="player-preference">{controls.appearance}</div>}
      {controls?.fullscreenLayout&&<div className="player-preference"><label>全屏操作布局{controls.fullscreenLayout}</label></div>}
    </>;

  const tabs=<Tabs activeKey={active} onChange={show} items={[
    ...(!devicePage?[{key:'settings',label:'运行设置',icon:<SettingOutlined aria-hidden="true"/>,children:<>
      {displayControls}
      {page!=='firmware'&&<PlayerSettings platform={page} settings={settings}/>}
    </>}]:[]),
    {key:'storage',label:'存储卡',icon:<HddOutlined aria-hidden="true"/>,children:<CardManager/>},
    {key:'hardware',label:'硬件检测',icon:<ToolOutlined aria-hidden="true"/>,children:<DeviceLab/>},
  ]}/>;
  if(devicePage)return <Card className="tools-card">{tabs}</Card>;
  return <>
    <button type="button" className="player-settings-btn" aria-haspopup="dialog" aria-expanded={open} onClick={()=>show('settings')}>
      <SettingOutlined aria-hidden="true"/><span>设置</span>
    </button>
    {open&&createPortal(<dialog className="workbench-settings" aria-labelledby="workbench-settings-title" ref={dialog}
      onCancel={event=>{event.preventDefault();close();}}
      onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation();}}
      onClick={event=>{if(event.target===event.currentTarget)close();}}>
      <ConfigProvider getPopupContainer={()=>dialog.current!}>
        <div className="settings-panel" ref={panelRef} tabIndex={-1}>
          <div className="settings-heading">
            <div>
              <h2 id="workbench-settings-title">试玩台设置</h2>
              <p className="settings-subtitle">调整画面、音频、手机外观与共享存储卡</p>
            </div>
            <Button type="text" shape="circle" icon={<CloseOutlined/>} aria-label="关闭设置" onClick={close}/>
          </div>
          {tabs}
        </div>
      </ConfigProvider>
    </dialog>,document.body)}
  </>;
}
