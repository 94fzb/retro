import {useLayoutEffect,useRef,useState,useSyncExternalStore,type ReactNode} from 'react';
import {cardSize,createCardBrowser} from '../handset/card-browser';
import {downloadBlob} from './download';

export function useCardBrowser(initialPath=''){
  const [card]=useState(createCardBrowser);
  const state=useSyncExternalStore(card.subscribe,card.getSnapshot);
  useLayoutEffect(()=>{
    void card.open(initialPath);
    return ()=>card.detach();
  },[card,initialPath]);
  function download(name:string){
    return card.file(name,file=>downloadBlob(file,name));
  }
  return {...state,open:card.open,file:card.file,download};
}

/** Compact optional UI. The host places this in its existing settings
 * dialog. File management and the guest's one-run choice are independent. */
interface CardFilesProps {busy:boolean;setBusy:(value:boolean)=>void}
export function SharedCardFiles({children,...props}:CardFilesProps&{children?:ReactNode}){
  const [opened,setOpened]=useState(false);
  return <details className="shared-card" onToggle={event=>{if(event.currentTarget.open)setOpened(true);}}>
    <summary>共享存储卡</summary>
    {children}
    {opened&&<FileList {...props}/>}
  </details>;
}

function FileList({busy,setBusy}:CardFilesProps){
  const card=useCardBrowser();
  const input=useRef<HTMLInputElement>(null);
  const [folder,setFolder]=useState<string|null>(null);
  const [deleting,setDeleting]=useState('');
  const [start,setStart]=useState(0);
  const {listing,path,error}=card;
  const entries=listing?.entries??[];
  const disabled=busy||card.busy;
  const offset=Math.min(start,Math.floor(Math.max(0,entries.length-1)/20)*20);
  useLayoutEffect(()=>{
    if(!card.busy)return;
    setBusy(true);
    return ()=>setBusy(false);
  },[card.busy,setBusy]);
  function navigate(path:string){
    setFolder(null);setDeleting('');setStart(0);
    void card.open(path);
  }
  async function mkdir(){
    if(folder&&await card.open(path,{type:'mkdir',name:folder}))setFolder(null);
  }
  return <section className="shared-card-files" aria-label="存储卡文件管理">
    <p>{'E:'+path+'/'}{listing&&' · 可用 '+cardSize(listing.free)}</p>
    <input ref={input} hidden disabled={disabled||!listing} type="file" onChange={event=>{
      const file=event.currentTarget.files?.[0];
      event.currentTarget.value='';
      if(file){setDeleting('');setFolder(null);void card.open(path,{type:'import',file});}
    }}/>
    <div className="card-actions">
      {path&&<button type="button" disabled={disabled} onClick={()=>navigate(path.slice(0,path.lastIndexOf('/')))}>上一级</button>}
      <button type="button" disabled={disabled||!listing} onClick={()=>input.current?.click()}>导入文件</button>
      <button type="button" disabled={disabled||!listing} onClick={()=>{setFolder('');setDeleting('');}}>新建文件夹</button>
      <button type="button" disabled={disabled} onClick={()=>navigate(path)}>刷新</button>
    </div>
    {folder!==null&&<div className="card-actions">
      <input aria-label="文件夹名" value={folder} disabled={disabled} onChange={e=>setFolder(e.target.value)}
        onKeyDown={e=>{if(e.key==='Enter'&&folder.trim()&&!e.nativeEvent.isComposing){e.preventDefault();void mkdir();}}}/>
      <button type="button" disabled={disabled||!folder.trim()} onClick={()=>void mkdir()}>创建</button>
      <button type="button" disabled={disabled} onClick={()=>setFolder(null)}>取消</button>
    </div>}
    {error&&<p role="alert">{error}</p>}
    {listing&&!entries.length&&<p>目录为空</p>}
    {entries.slice(offset,offset+20).map(({name,size,directory})=><div className="card-entry" key={name}>
      {directory?<button type="button" disabled={disabled} onClick={()=>navigate(path+'/'+name)}>{name}/</button>:
        <span>{name} · {cardSize(size)}</span>}
      {deleting===name?<div className="card-actions">
        <span>删除「{name}」？</span>
        <button type="button" disabled={disabled} onClick={async()=>{
          if(await card.open(path,{type:'delete',name}))setDeleting('');
        }}>确认删除</button>
        <button type="button" disabled={disabled} onClick={()=>setDeleting('')}>取消</button>
      </div>:<div className="card-actions">
        {!directory&&<button type="button" disabled={disabled} aria-label={'导出 '+name} onClick={()=>void card.download(name)}>导出</button>}
        <button type="button" disabled={disabled} aria-label={'删除 '+name} onClick={()=>{setDeleting(name);setFolder(null);}}>删除</button>
      </div>}
    </div>)}
    {entries.length>20&&<div className="card-actions">
      <button type="button" disabled={disabled||offset===0} onClick={()=>{setDeleting('');setStart(offset-20);}}>上一页</button>
      <span>{1+offset/20} / {Math.ceil(entries.length/20)}</span>
      <button type="button" disabled={disabled||offset+20>=entries.length} onClick={()=>{setDeleting('');setStart(offset+20);}}>下一页</button>
    </div>}
  </section>;
}
