import {useLayoutEffect,useRef,useState} from 'react';
import {downloadBlob} from './download';
import {createSaveTransfer,type SaveTransferOperations,type SaveTransferState} from './save-transfer';

export interface SaveTransferProps extends SaveTransferOperations {
  name:string;
  busy:boolean;
  setBusy:(value:boolean)=>void;
}

/** Mount only while stopped, keyed by application. */
export function SaveTransfer({name,busy,setBusy,read,restore}:SaveTransferProps){
  const input=useRef<HTMLInputElement>(null);
  const [state,setState]=useState<SaveTransferState>({busy:false,notice:''});
  const [transfer]=useState(()=>createSaveTransfer(setState));
  useLayoutEffect(()=>()=>transfer.abort(),[transfer]);
  useLayoutEffect(()=>{
    if(!state.busy)return;
    setBusy(true);
    return ()=>setBusy(false);
  },[state.busy,setBusy]);
  const disabled=busy||state.busy;
  return <details className="save-transfer">
    <summary>本地存档</summary>
    <p>备份仅包含当前应用的独立存档，共享存储卡需单独备份。</p>
    <input ref={input} type="file" accept=".json,application/json" hidden disabled={disabled} onChange={event=>{
      transfer.select(event.target.files?.[0]);event.target.value='';
    }}/>
    {state.pending&&<p>使用「{state.pending.name}」覆盖当前存档？</p>}
    <div className="save-actions">
      <button type="button" disabled={disabled} onClick={()=>void transfer.export(read,blob=>downloadBlob(blob,name,'json'))}>导出存档</button>
      {state.pending?<><button type="button" className="save-confirm" disabled={disabled} onClick={()=>void transfer.confirm(restore)}>确认导入</button>
        <button type="button" disabled={disabled} onClick={()=>transfer.select()}>取消导入</button></>:
        <button type="button" disabled={disabled} onClick={()=>input.current?.click()}>导入存档</button>}
    </div>
    <p role="status">{state.notice}</p>
  </details>;
}
