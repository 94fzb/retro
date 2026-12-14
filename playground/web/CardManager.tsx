import {useEffect,useRef,useState} from 'react';
import {Alert,Breadcrumb,Button,Empty,Flex,Input,Modal,Popconfirm,Progress,Table,Typography,Upload} from 'antd';
import {DeleteOutlined,DownloadOutlined,FileOutlined,FolderAddOutlined,FolderOutlined,HddOutlined,ReloadOutlined,UploadOutlined} from '@ant-design/icons';
import {manageCard,exportCardFile} from 'retro-software-runtime';
import {softwareLimit,softwarePlatform,type CardLaunch} from './launch';
import {environments} from '../../web/shared/catalog';

type Listing = Awaited<ReturnType<typeof manageCard>>;
type Action = Parameters<typeof manageCard>[1];
const sizeText=(bytes:number)=>{
  if(bytes<1024)return bytes+' B';
  const unit=bytes<1048576?'KiB':'MiB';
  return (bytes/(unit==='KiB'?1024:1048576)).toLocaleString('zh-CN',{maximumFractionDigits:1})+' '+unit;
};

export function CardManager({initialPath,onOpen,confirmSwitch}:{
  initialPath:string;
  onOpen:(request:CardLaunch)=>void;
  confirmSwitch:boolean;
}){
  const [listing,setListing]=useState<Listing>();
  const [path,setPath]=useState(''),[error,setError]=useState('');
  const [folder,setFolder]=useState<string|null>(null),[folderError,setFolderError]=useState('');
  const [busy,setBusy]=useState(false);
  const lock=useRef(false);

  async function run(operation:()=>Promise<void>,report=setError){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setFolderError('');
    try{await operation();}catch(e){report(e instanceof Error?e.message:String(e));}
    finally{lock.current=false;setBusy(false);}
  }
  function load(dir:string,action?:Action){
    return run(async()=>{
      const result=await manageCard(dir,action);
      setListing(result);setPath(dir);
      if(action?.type==='mkdir')setFolder(null);
    },action?.type==='mkdir'?setFolderError:setError);
  }
  const mounted=useRef(false);
  useEffect(()=>{
    mounted.current=true;
    void load(initialPath);
    return ()=>{mounted.current=false;};
  },[]);

  function fileLink(name:string,size:number){
    const platform=softwarePlatform(name);
    if(!platform)return <span className="file-name"><FileOutlined aria-hidden="true"/>{name}</span>;
    const start=()=>run(async()=>{
      if(size>softwareLimit)throw Error('程序文件不能超过 32 MiB');
      const bytes=await exportCardFile(path+'/'+name);
      if(!bytes.length)throw Error('程序文件为空');
      if(bytes.length>softwareLimit)throw Error('程序文件不能超过 32 MiB');
      if(mounted.current)onOpen({platform,file:new File([bytes],name),cardDirectory:path});
    });
    const button=<Button type="link" className="folder-link" disabled={busy}
      icon={<img width="22" height="22" src={environments[platform].icon} alt=""/>}
      title={'运行 '+name} aria-label={'运行 '+name}
      onClick={confirmSwitch?undefined:start}>{name}</Button>;
    return confirmSwitch?<Popconfirm title="结束当前会话并运行此文件？" okText="运行" cancelText="取消"
      disabled={busy} onConfirm={start}>{button}</Popconfirm>:button;
  }

  function download(name:string){
    void run(async()=>{
      const bytes=await exportCardFile(path+'/'+name);
      const url=URL.createObjectURL(new Blob([bytes])),link=document.createElement('a');
      link.href=url;link.download=name;link.click();setTimeout(()=>URL.revokeObjectURL(url),30000);
    });
  }
  const parts=path.split('/').filter(Boolean);
  const directories=['E:',...parts];
  const entries=listing?.entries.slice().sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
  const unavailable=busy||!listing;
  return <section className="file-manager" aria-label="存储卡文件管理">
    <div className="volume-summary">
      <span className="device-icon"><HddOutlined aria-hidden="true"/></span>
      <div><strong>共享 microSD</strong><p>Java ME 的 E: 盘与 Nokia 5310 共用此卡。</p></div>
      {listing&&<div className="volume-usage">
        <Typography.Text>{sizeText(listing.free)} 可用 / {sizeText(listing.capacity)}</Typography.Text>
        <Progress percent={(1-listing.free/listing.capacity)*100} showInfo={false} size="small" aria-label="存储卡已用空间"/>
      </div>}
    </div>
    <Flex className="file-toolbar" wrap gap="small" align="center">
      <Upload beforeUpload={file=>{void load(path,{type:'import',file});return Upload.LIST_IGNORE;}}
        disabled={unavailable} showUploadList={false} aria-label="选择要导入的文件">
        <Button type="primary" icon={<UploadOutlined aria-hidden="true"/>} disabled={unavailable}>导入文件</Button>
      </Upload>
      <Button icon={<FolderAddOutlined aria-hidden="true"/>} disabled={unavailable} onClick={()=>{setFolder('');setFolderError('');}}>新建文件夹</Button>
      <Button type="text" icon={<ReloadOutlined aria-hidden="true"/>} disabled={busy} onClick={()=>void load(path)} aria-label="刷新目录" title="刷新目录"/>
    </Flex>
    <Breadcrumb aria-label="当前目录" items={directories.map((name,i)=>({
      key:i,title:i===directories.length-1?<span aria-current="page">{name}</span>:
        <Button type="link" size="small" disabled={busy} onClick={()=>void load(i===0?'':'/'+parts.slice(0,i).join('/'))}>{name}</Button>,
    }))}/>
    {error&&<Alert type="error" showIcon title={error}/>}
    <Table<Listing['entries'][number]> rowKey="name" tableLayout="fixed" size="small" loading={busy} dataSource={entries??[]}
      pagination={entries&&entries.length>20?{pageSize:20,showSizeChanger:false,showLessItems:true}:false}
      locale={{emptyText:<Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={listing?'目录为空':error?'无法读取目录':'正在读取目录…'}/>}}
      columns={[
        {title:'名称',key:'name',render:(_,item)=>item.directory?
          <Button className="folder-link" type="link" icon={<FolderOutlined aria-hidden="true"/>} disabled={busy} onClick={()=>void load(path+'/'+item.name)}>{item.name}</Button>:
          fileLink(item.name,item.size)},
        {title:'大小',key:'size',width:76,align:'right',render:(_,item)=>item.directory?'—':sizeText(item.size)},
        {title:'操作',key:'actions',width:76,align:'center',render:(_,item)=><Flex justify="end">
          {!item.directory&&<Button size="small" type="text" icon={<DownloadOutlined aria-hidden="true"/>} title="导出" aria-label={'导出 '+item.name} disabled={busy} onClick={()=>download(item.name)}/>}
          <Popconfirm title={'删除「'+item.name+'」？'} okText="删除" cancelText="取消" okButtonProps={{danger:true}}
            disabled={busy} onConfirm={()=>load(path,{type:'delete',name:item.name})}>
            <Button size="small" type="text" danger icon={<DeleteOutlined aria-hidden="true"/>} title="删除" aria-label={'删除 '+item.name} disabled={busy}/>
          </Popconfirm>
        </Flex>},
      ]}/>
    <Modal open={folder!==null} getContainer={confirmSwitch?false:undefined} title="新建文件夹" okText="创建" cancelText="取消" confirmLoading={busy}
      okButtonProps={{disabled:!folder?.trim()}} onCancel={()=>{if(!busy)setFolder(null);}}
      onOk={()=>folder?.trim()&&void load(path,{type:'mkdir',name:folder.trim()})} focusable={{focusTriggerAfterClose:true}}>
      <label className="folder-label" htmlFor="new-folder">文件夹名</label>
      <Input id="new-folder" value={folder??''} maxLength={255} status={folderError?'error':undefined} disabled={busy}
        onChange={e=>{setFolder(e.target.value);setFolderError('');}}
        onPressEnter={()=>{if(folder?.trim())void load(path,{type:'mkdir',name:folder.trim()});}}/>
      {folderError&&<Alert type="error" showIcon title={folderError}/>}
    </Modal>
  </section>;
}
