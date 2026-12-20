import {useSyncExternalStore} from 'react';
import {handsetSizes,type RuntimeSettingsStore} from './settings.js';

interface Props {
  settings:RuntimeSettingsStore;
  id?:string;
  label?:string;
  detected?:string;
}

export function HandsetResolution({settings,id,label,detected}:Props){
  const {resolution}=useSyncExternalStore(settings.subscribe,settings.getSnapshot,settings.getSnapshot).screen;
  const select=<select id={id} value={resolution} onChange={event=>{
    settings.update('screen',{resolution:event.currentTarget.value});
  }}>
    <option value="auto">自动适配{detected?' · '+detected.replace('x',' × '):''}</option>
    {handsetSizes.map(size=><option key={size} value={size}>{size.replace('x',' × ')}</option>)}
  </select>;
  return label?<label>{label} {select}</label>:select;
}
