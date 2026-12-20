import {useSyncExternalStore} from 'react';
import {phoneResolutions,type RuntimeSettingsStore} from './settings.js';

interface Props {
  platform:keyof typeof phoneResolutions;
  settings:RuntimeSettingsStore;
  id?:string;
  label?:string;
  detected?:string;
}

export function HandsetResolution({platform,settings,id,label,detected}:Props){
  const preference=useSyncExternalStore(settings.subscribe,settings.getSnapshot,settings.getSnapshot)[platform];
  const value=preference.autoResolution===false?preference.resolution:'auto';
  const select=<select id={id} value={value} onChange={event=>{
    const resolution=event.currentTarget.value;
    settings.update(platform,resolution==='auto'?{autoResolution:true}:{autoResolution:false,resolution});
  }}>
    <option value="auto">自动适配{detected?' · '+detected.replace('x',' × '):''}</option>
    {phoneResolutions[platform].map(size=><option key={size} value={size}>{size.replace('x',' × ')}</option>)}
  </select>;
  return label?<label>{label} {select}</label>:select;
}
