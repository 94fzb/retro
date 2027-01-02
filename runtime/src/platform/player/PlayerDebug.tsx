import {useId,useImperativeHandle,useLayoutEffect,useRef,useState,useSyncExternalStore,type ReactNode,type Ref} from 'react';
import type {SessionMetrics} from './session-metrics';
import {restorePlayerFocus} from '../handset/playerFocus';
import {appendPlayerStatus,copyPlayerDebug,playerDebugReport,type PlayerDebugData} from './diagnostics';
import './player-debug.css';

export interface PlayerDebugHandle {close():void}
export interface PlayerDebugProps extends PlayerDebugData {
  metrics?:SessionMetrics;
  ref?:Ref<PlayerDebugHandle>;
  /** Optional ReactDOM createPortal to place the modal outside the player's focus region. */
  portal?:(dialog:ReactNode,container:HTMLElement)=>ReactNode;
  icons?:Partial<Record<'trigger'|'close'|'copy'|'copied'|'failed',ReactNode>>;
  children?:ReactNode;
  frame?:ReactNode;
  footer?:ReactNode;
  expanded?:boolean;
  className?:string;
  onOpen?():void;
  onClose?():void;
}

// Dismissing a diagnostic view must not replace the active player session.
export function PlayerDebug({ref,portal,icons,children,frame,footer,expanded=false,className='',
  onOpen,onClose,metrics,...data}:PlayerDebugProps){
  const {platform,title,status,source,file}=data;
  const heading=useId();
  const trigger=useRef<HTMLButtonElement>(null);
  const dialog=useRef<HTMLDialogElement>(null);
  const scroll=useRef<HTMLDivElement>(null);
  const [open,setOpen]=useState(false);
  const [notice,setNotice]=useState('');
  const [history,setHistory]=useState<string[]>([]);
  useLayoutEffect(()=>{
    if(!notice)return;
    const timer=window.setTimeout(()=>setNotice(''),2000);
    return ()=>window.clearTimeout(timer);
  },[notice]);
  useLayoutEffect(()=>setHistory([]),[platform,file,source]);
  useLayoutEffect(()=>{
    const now=new Date();
    setHistory(prior=>appendPlayerStatus(prior,status,now));
  },[platform,file,source,status]);

  function close(){
    if(!open)return;
    // An extension may immediately reopen the workbench's native file picker.
    dialog.current?.close();
    setOpen(false);
    onClose?.();
  }
  useImperativeHandle(ref,()=>({close}));
  useLayoutEffect(()=>{
    const panel=dialog.current;
    if(!open||!panel)return;
    panel.showModal();
    return ()=>{
      panel.close();
      queueMicrotask(()=>restorePlayerFocus(trigger.current));
    };
  },[open]);
  useLayoutEffect(()=>{if(scroll.current)scroll.current.scrollTop=0;},[expanded,!!frame]);

  const live=open?metrics:undefined;
  const snapshot=useSyncExternalStore(live?.subscribe??noSubscription,live?.getSnapshot??emptySnapshot,emptySnapshot);
  const report=open?playerDebugReport({...data,session:snapshot??data.session},history):undefined;
  async function copy(){
    const panel=dialog.current;
    if(!panel||!report)return;
    try{
      await copyPlayerDebug(report,panel);
      if(panel.open)setNotice('已复制');
    }catch{if(panel.open)setNotice('复制失败');}
  }
  const modal=report&&<dialog ref={dialog} className={'player-debug '+className} aria-labelledby={heading}
      data-expanded={expanded} data-frame={!!frame}
      onCancel={event=>{event.preventDefault();close();}}
      onKeyDown={event=>{if(event.key==='Escape')event.stopPropagation();}}
      onClick={event=>{if(event.target===event.currentTarget)close();}}>
      <header>
        <h2 id={heading}>{platform} · 运行调试</h2>
        <button type="button" aria-label="关闭调试" onClick={close}>{icons?.close??'×'}</button>
      </header>
      <div className="debug-body" ref={scroll}>
        <div className="debug-main">
          {!expanded&&<section className="debug-summary">
            <h3>{title}</h3>
            <p className="debug-status" role="status">{status}</p>
            <dl>{report.details.map(([label,value])=><div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
          </section>}
          {children&&<div className="debug-content">{children}</div>}
          {!expanded&&<details className="debug-log">
            <summary>运行记录（{report.records.length}）</summary>
            <ol>{report.records.map((line,i)=><li key={i}>{line}</li>)}</ol>
          </details>}
        </div>
        {frame}
      </div>
      {(!expanded||footer)&&<footer>
        {!expanded&&<button type="button" className="action-key secondary debug-copy" aria-label="复制调试信息"
          title={notice||'复制调试信息'} onClick={()=>void copy()}>
          {notice==='已复制'?icons?.copied:notice?icons?.failed:icons?.copy}
          <span role="status">{notice||'复制调试信息'}</span>
        </button>}
        {footer}
      </footer>}
    </dialog>;
  return <>
    <button type="button" className="player-debug-btn" ref={trigger} title="调试" aria-label="调试"
      aria-haspopup="dialog" aria-expanded={open} onClick={()=>{setNotice('');setOpen(true);onOpen?.();}}>
      {icons?.trigger}<span>调试</span>
    </button>
    {modal&&portal?portal(modal,document.body):modal}
  </>;
}

const noSubscription=()=>()=>{};
const emptySnapshot=()=>undefined;
