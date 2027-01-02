import {useId,useSyncExternalStore} from 'react';
import {handsetAppAccess,type HandsetAppPolicy,type HandsetHttpPolicy,type HttpPlatform,type RuntimeSettingsStore} from './settings';

interface SwitchProps {
  id?:string;
  label?:string;
  notice?:string;
  running?:boolean;
  checked:boolean;
  onChange:(enabled:boolean)=>void;
}

function SettingSwitch({id,label,notice,running,checked,onChange,showLock=true}:SwitchProps&{showLock?:boolean}){
  const key=useId(),control=id??key;
  return <div className="retro-network-setting">
    <div>
      <label htmlFor={control}>{label}</label>
      <div id={key+'-notice'}>
        {notice&&<span>{notice}</span>}
        {running&&showLock&&<span>退出应用后可修改。</span>}
      </div>
    </div>
    <input type="checkbox" id={control} role="switch" aria-checked={checked} checked={checked}
      aria-describedby={key+'-notice'} disabled={running} onChange={event=>onChange(event.currentTarget.checked)}/>
  </div>;
}

export function NetworkSwitch({online,label='允许应用联网（HTTP）',...props}:Omit<SwitchProps,'checked'>&{online:boolean}){
  return <SettingSwitch {...props} label={label} checked={online}/>;
}

type SettingsProps=Omit<SwitchProps,'checked'|'onChange'>&{
  platform:HttpPlatform;
  settings:RuntimeSettingsStore;
};

/** Shared launch preference. Only the host can make a bridge available. */
export function HandsetNetworkSetting({policy,...props}:SettingsProps&{policy?:HandsetHttpPolicy}){
  return <HandsetAppSettings {...props} policy={{httpBridge:policy?.httpBridge,onlineByDefault:policy?.onlineByDefault}}/>;
}

export function HandsetAppSettings({platform,policy,settings,vibrationId,...props}:SettingsProps&{
  policy?:HandsetAppPolicy;
  vibrationId?:string;
}){
  const preferences=useSyncExternalStore(settings.subscribe,settings.getSnapshot,settings.getSnapshot);
  const {http,vibration}=handsetAppAccess(platform,preferences,policy);
  return <>
    {http.available&&<NetworkSwitch {...props} online={http.enabled} onChange={http=>settings.update('network',{http})}/>}
    {vibration.available&&<SettingSwitch id={vibrationId} label="应用振动" notice="Java ME、MRP 和 S60 共用，仅在前台生效。"
      running={props.running} showLock={!http.available} checked={vibration.enabled} onChange={vibration=>settings.update('device',{vibration})}/>}
  </>;
}
