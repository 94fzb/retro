import {lazy,Suspense,useCallback,useLayoutEffect,useRef} from 'react';
import {createPortal} from 'react-dom';
import {Button,Card,ConfigProvider,Tabs} from 'antd';
import {CloseOutlined,HddOutlined,SettingOutlined,ToolOutlined} from '@ant-design/icons';
import type {RuntimeSettingsStore} from 'retro-software-runtime';
import type {PlayerDisplayControls} from 'retro-software-runtime/player';
import {showSettings} from './settingsRoute';
import type {Environment} from '../../web/shared/catalog';
import type {CardLaunch} from './launch';

interface Props {
  page:Environment|'devices';
  section?:string;
  settings:RuntimeSettingsStore;
  controls?:PlayerDisplayControls;
  cardDirectory:string;
  onOpen:(request:CardLaunch)=>void;
}

const CardManager=lazy(()=>import('./CardManager').then(m=>({default:m.CardManager})));
const DeviceLab=lazy(()=>import('./DeviceLab').then(m=>({default:m.DeviceLab})));
const DisplaySettings=lazy(()=>import('./PlayerSettings').then(m=>({default:m.DisplaySettings})));
const PlayerSettings=lazy(()=>import('./PlayerSettings').then(m=>({default:m.PlayerSettings})));
const KeySettings=lazy(()=>import('./KeySettings').then(m=>({default:m.KeySettings})));
const loading=<p className="loading-note" role="status">正在加载…</p>;

export function WorkbenchTools({page,section,settings,controls,cardDirectory,onOpen}:Props){
  const trigger=useRef<HTMLButtonElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const panelRef=useRef<HTMLDivElement>(null);
  const devicePage=page==='devices';
  const active=section==='storage'||section==='hardware'?section:devicePage?'storage':'settings';
  const open=!devicePage && ['settings','storage','hardware'].includes(section??'');
  const show=useCallback((key:string)=>{
    if(devicePage)location.hash=page+'/'+key;
    else showSettings(page,key);
  },[page,devicePage]);
  const close=()=>{
    if(history.state?.retroDrawer===page)history.back();
    else location.replace('#'+page);
  };
  useLayoutEffect(()=>settings.subscribeOpen(section=>show(section==='saves'?'storage':'settings')),[show,settings]);
  useLayoutEffect(()=>{
    const panel=dialog.current;
    if(open&&panel){
      const opener=document.activeElement;
      panel.showModal();
      panelRef.current?.focus({preventScroll:true});
      return ()=>{
        panel.close();
        if(location.hash!=='#'+page)return;
        const player=trigger.current?.closest<HTMLElement>('.retro-player[data-state="running"]');
        const previous=opener instanceof HTMLElement&&opener.isConnected&&opener!==document.body?opener:trigger.current;
        (player?.querySelector<HTMLElement>('form input')??player??previous)?.focus({preventScroll:true});
      };
    }
  },[open,page]);
  useLayoutEffect(()=>{if(dialog.current)dialog.current.scrollTop=0;},[active]);

  const tabs=<Tabs activeKey={active} tabBarGutter={20} onChange={show} items={[
    ...(!devicePage?[{key:'settings',label:'运行设置',icon:<SettingOutlined aria-hidden="true"/>,children:<Suspense fallback={loading}>
      <DisplaySettings controls={controls}/>
      {page!=='firmware'&&<PlayerSettings platform={page} settings={settings}/>}
      {controls?.keyboard&&<KeySettings controls={controls}/>}
    </Suspense>}]:[]),
    {key:'storage',label:'存储卡',icon:<HddOutlined aria-hidden="true"/>,children:<Suspense fallback={loading}>
      <CardManager initialPath={cardDirectory} onOpen={onOpen} confirmSwitch={!devicePage}/>
    </Suspense>},
    {key:'hardware',label:'硬件检测',icon:<ToolOutlined aria-hidden="true"/>,children:<Suspense fallback={loading}><DeviceLab/></Suspense>},
  ]}/>;
  if(devicePage)return <Card className="tools-card">{tabs}</Card>;
  return <>
    <button type="button" className="player-settings-btn" ref={trigger} aria-haspopup="dialog" aria-expanded={open} onClick={()=>settings.open()}>
      <SettingOutlined aria-hidden="true"/><span>设置</span>
    </button>
    {open&&createPortal(<dialog className="workbench-settings" aria-labelledby="workbench-settings-title" ref={dialog}
      onCancel={event=>{event.preventDefault();close();}}
      onKeyDownCapture={event=>{
        if(event.key==='Escape'&&event.target instanceof Element&&event.target.closest('[role="combobox"][aria-expanded="true"]'))event.preventDefault();
      }}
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
