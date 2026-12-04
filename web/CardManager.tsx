import {useRef,useState} from 'react';
import {manageCard,exportCardFile} from 'retro-software-runtime';

export function CardManager(){
  const [listing,setListing]=useState<Awaited<ReturnType<typeof manageCard>>>();
  const [path,setPath]=useState(''),[folder,setFolder]=useState(''),[error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);
  async function run(operation:()=>Promise<void>){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await operation();}catch(e){setError(e instanceof Error?e.message:String(e));}
    finally{lock.current=false;setBusy(false);}
  }
  function load(dir:string,action?:Parameters<typeof manageCard>[1]){
    void run(async()=>{const result=await manageCard(dir,action);setListing(result);setPath(dir);if(action?.type==='mkdir')setFolder('');});
  }
  function download(name:string){
    void run(async()=>{
      const bytes=await exportCardFile(path+'/'+name);
      const url=URL.createObjectURL(new Blob([bytes])),link=document.createElement('a');
      link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
    });
  }
  const mib=(bytes:number)=>(bytes/1048576).toLocaleString(undefined,{maximumFractionDigits:1})+' MiB';
  return <section className="lab"><div><h2>共享 microSD</h2><p>Java ME 的 E: 盘和 Nokia 5310 使用同一张卡。</p></div>
    <div><button disabled={busy} onClick={()=>load(path)}>{listing?'刷新目录':'管理存储卡'}</button>
    {listing&&<fieldset disabled={busy}><legend>E:{path}/</legend>
      <p>{mib(listing.capacity)} · 可用 {mib(listing.free)}</p>
      {path&&<button onClick={()=>load(path.slice(0,path.lastIndexOf('/')))}>上一级</button>}
      <label className="file-label">导入文件<input type="file" onChange={e=>{const file=e.target.files?.[0];e.target.value='';if(file)load(path,{type:'import',file});}}/></label>
      <form onSubmit={e=>{e.preventDefault();load(path,{type:'mkdir',name:folder});}}>
        <label>文件夹名 <input value={folder} maxLength={255} onChange={e=>setFolder(e.target.value)}/></label>
        <button disabled={!folder.trim()}>新建文件夹</button>
      </form>
      {listing.entries.length===0?<p>目录为空</p>:<ul>{listing.entries.map(item=><li key={item.name}>
        {item.directory?<button onClick={()=>load(path+'/'+item.name)}>{item.name}/</button>:<><span>{item.name} · {mib(item.size)} </span><button onClick={()=>download(item.name)}>导出</button></>}
        <button onClick={()=>{if(confirm('删除 '+item.name+'？'))load(path,{type:'delete',name:item.name});}}>删除</button>
      </li>)}</ul>}
    </fieldset>}{error&&<p role="alert">{error}</p>}</div></section>;
}
