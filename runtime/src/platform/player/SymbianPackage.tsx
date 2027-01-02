import {useCallback,useId,useLayoutEffect,useRef,useState,useSyncExternalStore,type SetStateAction} from 'react';
import {handsetAppAccess,type HandsetAppPolicy,type RuntimePreferences,type RuntimeSettingsStore} from '../handset/settings';
import {NetworkSwitch} from '../handset/HandsetNetworkSetting';
import type {inspectSymbian,LaunchReport,NetworkEvent,SymbianInfo,SymbianMemory,SymbianNetwork} from '../../symbian';
import {selectApplication} from '../../core/package-info';
import {playerHttpStatus} from './diagnostics';
import type {SessionMetrics} from './session-metrics';

export type SymbianPackage={file:File;info:SymbianInfo;exe:string};
export type SymbianSession=ReturnType<typeof useSymbianPackage>;
export type SymbianNetworkReport=NetworkEvent&{count:number};

/** Inject the S60 entry points so importing the player never loads the guest worker. */
export interface SymbianPackageHost extends Pick<HandsetAppPolicy,'sharedCard'|'browserBattery'|'browserAudio'> {
  inspectSymbian:typeof inspectSymbian;
  selectSymbianEntry:(info:SymbianInfo,previous?:string)=>string;
  network?:Omit<SymbianNetwork,'onResult'>;
  onlineByDefault?:boolean;
  /** Opt into the shared app setting. Omit to keep the standalone one-run checkbox. */
  appVibration?:boolean;
  /** Requested installed application. It still has to exist in this package. */
  entry?:string;
  /** Share launch preferences with the other players. */
  settings?:RuntimeSettingsStore;
}

export interface SymbianPackageLabels {
  artworkNotice:string;
  networkLabel?:string;
  networkNotice?:string;
}

const noSubscribe=()=>()=>{};
const noSettings=()=>undefined;

// A restart can happen before React commits the state reset in finish().
// Consume one-run choices synchronously, keeping the public checkbox setters.
function useRunChoice(){
  const [checked,setChecked]=useState(false);
  const pending=useRef(false);
  const select=useCallback((next:SetStateAction<boolean>)=>{
    pending.current=(typeof next==='function'?next(pending.current):next)===true;
    setChecked(pending.current);
  },[]);
  function take(){
    const selected=pending.current;
    pending.current=false;
    return selected;
  }
  return [checked,select,take] as const;
}

/** Mount a fresh session for each file. Inspection does not execute guest code. */
export function useSymbianPackage({inspectSymbian,selectSymbianEntry,network,onlineByDefault,settings,appVibration,entry,
    sharedCard:offerCard,browserBattery,browserAudio}:SymbianPackageHost,local?:File){
  const [pkg,setPkg]=useState<SymbianPackage>();
  const [options,setOptions]=useState<readonly number[]>();
  const [inspecting,setInspecting]=useState(!!local);
  const [error,setError]=useState('');
  const preferences=useSyncExternalStore<RuntimePreferences|undefined>(settings?.subscribe??noSubscribe,
    settings?.getSnapshot??noSettings,settings?.getSnapshot??noSettings);
  const [localChoice,setLocalChoice]=useState<boolean>();
  // Existing standalone pickers require opt-in unless their host enabled it.
  const [selectedCard,selectCard,takeCard]=useRunChoice();
  const policy={
    httpBridge:network?.httpBridge??null,
    onlineByDefault:settings?onlineByDefault:localChoice??onlineByDefault??false,
    appVibration,sharedCard:offerCard,browserBattery,browserAudio,
  };
  const {http,vibration:motor,sharedCard:card}=handsetAppAccess('s60',preferences??{},policy,{sharedCard:selectedCard});
  const online=http.enabled;
  const [hd,setHd]=useState(false);
  const [localVibration,setLocalVibration,takeVibration]=useRunChoice();
  const standaloneVibration=appVibration===undefined;
  const vibration=standaloneVibration?localVibration:motor.enabled;
  function setVibration(value:SetStateAction<boolean>){
    if(standaloneVibration)setLocalVibration(value);
    else if(motor.available&&settings){
      const current=settings.getSnapshot().device?.vibration===true;
      settings.update('device',{vibration:(typeof value==='function'?value(current):value)===true});
    }
  }
  const sharedCard=card.enabled;
  const setSharedCard=useCallback((value:SetStateAction<boolean>)=>{
    selectCard(card.available?value:false);
  },[card.available,selectCard]);
  useLayoutEffect(()=>{if(!card.available)selectCard(false);},[card.available,selectCard]);
  const [report,setReport]=useState<LaunchReport>();
  const [memory,setMemory]=useState<SymbianMemory>();
  const [metrics,setMetrics]=useState<SessionMetrics>();
  const [event,setEvent]=useState<SymbianNetworkReport>();
  const networkStatus=playerHttpStatus(online,event);

  useLayoutEffect(()=>setEvent(undefined),[online]);
  function setOnline(allowed:boolean){
    if(settings)settings.update('network',{http:allowed});
    else setLocalChoice(allowed);
  }

  useLayoutEffect(()=>{
    if(!local)return;
    const controller=new AbortController(),{signal}=controller;
    setInspecting(true);
    setError('');
    inspectSymbian(local,signal,options).then(info=>{
      if(signal.aborted)return;
      setPkg(old=>({file:local,info,exe:selectSymbianEntry(info,old?.file===local?old.exe:entry)}));
    }).catch(e=>{
      if(signal.aborted)return;
      setPkg(old=>old&&{...old,exe:''});
      setError('无法读取安装包。'+(e instanceof Error?e.message:String(e)));
    }).finally(()=>{if(!signal.aborted)setInspecting(false);});
    return ()=>controller.abort();
  },[local,options,inspectSymbian,selectSymbianEntry,entry]);

  const finish=useCallback((result?:LaunchReport)=>{
    selectCard(false);
    setLocalVibration(false);
    setReport(result);
    setMemory(undefined);
  },[selectCard,setLocalVibration]);
  function clear(){
    finish();
    setMetrics(undefined);
    setEvent(undefined);
  }
  function begin(signal:AbortSignal,observer?:SessionMetrics):SymbianNetwork|undefined{
    setMetrics(observer);
    setReport(undefined);
    setMemory(undefined);
    setEvent(undefined);
    if(online&&network)return {...network,onResult:result=>{
      if(!signal.aborted)setEvent(last=>({...result,count:(last?.count??0)+1}));
    }};
  }
  function beginRun(signal:AbortSignal,observer?:SessionMetrics){
    const access=handsetAppAccess('s60',preferences??{},policy,{sharedCard:takeCard()});
    return {network:begin(signal,observer),sharedCard:access.sharedCard.enabled,vibration:standaloneVibration?takeVibration():vibration,
      browserBattery:access.battery.enabled,browserAudio:access.audio.available};
  }
  function choose(exe:string){
    if(!pkg?.info.executables.includes(exe))return;
    clear();
    setPkg({...pkg,exe});
  }
  function changeOption(id:number,checked:boolean){
    const selected=new Set(options);
    if(checked)selected.add(id);
    else selected.delete(id);
    clear();
    setOptions(selected.size?[...selected]:undefined);
  }
  return {local,pkg,setPkg,options,inspecting,error,networkAvailable:http.available,sharedNetworkSetting:!!settings,online,setOnline,hd,setHd,
    vibration,setVibration,standaloneVibration,sharedCardAvailable:card.available,sharedCard,setSharedCard,report,memory,setMemory,metrics,event,networkStatus,
    begin,beginRun,finish,clear,choose,changeOption};
}

export function SymbianProgramChoice({session,disabled,debug=false}:{session:SymbianSession;disabled:boolean;debug?:boolean}){
  const {pkg,options,changeOption,choose}=session;
  if(!pkg)return null;
  const {info,exe}=pkg;
  return <>
    {!!info.options.length&&<fieldset className="s60-options" disabled={disabled}>
      <legend>可选组件</legend>
      {info.options.map(({id,label})=><label key={id}>
        <input type="checkbox" checked={!!options?.includes(id)}
          onChange={event=>changeOption(id,event.target.checked)}/>{label}
      </label>)}
      <p>各组件组合分别存档，重开时请勾选相同的组件。</p>
    </fieldset>}
    {info.executables.length===0?<p>安装包内没有可运行的 EXE 文件。</p>:
      (debug||info.executables.length>1)&&<label>启动程序
        <select disabled={disabled||!!session.error} value={exe} onChange={event=>choose(event.target.value)}>
          {!exe&&<option value="" disabled>请选择应用入口</option>}
          {info.executables.map(path=>{
            const name=selectApplication(info,path)?.name;
            return <option key={path} value={path}>{name?name+' · '+path:path}</option>;
          })}
        </select>
      </label>}
  </>;
}

export function SymbianLocalArtwork({hd,onChange,notice}:{hd:boolean;onChange:(hd:boolean)=>void;notice:string}){
  const note=useId();
  return <div className="s60-artwork">
    <label><input type="checkbox" checked={hd} onChange={event=>onChange(event.target.checked)}
      aria-describedby={note}/>优先使用高清素材</label>
    <p id={note}>{notice}</p>
  </div>;
}

export function SymbianCardChoice({session,running=false}:{session:SymbianSession;running?:boolean}){
  const card=useId();
  const {sharedCardAvailable,sharedCard,setSharedCard,online}=session;
  if(!sharedCardAvailable)return null;
  return <div className="s60-card">
    <label><input type="checkbox" checked={sharedCard} disabled={running} aria-describedby={card}
      onChange={event=>setSharedCard(event.target.checked)}/>挂载共享存储卡为 E 盘</label>
    <p id={card}>仅本次运行可读写整张共享卡，正常退出时保存更改。普通存档无需挂卡。</p>
    {online&&sharedCard&&<p>联网应用可以发送卡上的文件，请只为可信应用挂卡。</p>}
  </div>;
}

export function SymbianPackageSettings({session,running=false,labels}:{
  session:SymbianSession;running?:boolean;labels:SymbianPackageLabels;
}){
  const {hd,setHd,vibration,setVibration,online,setOnline}=session;
  return <div className="s60-permissions">
    <SymbianLocalArtwork hd={hd} onChange={setHd} notice={labels.artworkNotice}/>
    {session.standaloneVibration&&typeof navigator!=='undefined'&&typeof navigator.vibrate==='function'&&<div className="s60-motor">
      <label><input type="checkbox" checked={vibration} disabled={running} onChange={event=>setVibration(event.target.checked)}/>
        允许本次运行使用设备振动</label>
    </div>}
    <SymbianCardChoice session={session} running={running}/>
    {session.networkAvailable&&!session.sharedNetworkSetting&&<NetworkSwitch running={running}
      online={online} onChange={setOnline} label={labels.networkLabel} notice={online?labels.networkNotice:'应用将离线运行。'}/>}
  </div>;
}
