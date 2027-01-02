import {exportCardFile,manageCard} from './card-files';

export type CardListing=Awaited<ReturnType<typeof manageCard>>;
export type CardAction=NonNullable<Parameters<typeof manageCard>[1]>;
export interface CardBrowserState {
  readonly path:string;
  readonly listing?:CardListing;
  readonly busy:boolean;
  readonly error:string;
}
export function cardSize(bytes:number){
  if(bytes<1024)return bytes+' B';
  const unit=bytes<1048576?'KiB':'MiB';
  return (bytes/(unit==='KiB'?1024:1048576)).toLocaleString('zh-CN',{maximumFractionDigits:1})+' '+unit;
}

/** Serialize file operations for one view. Browsing the FAT image never
 * grants the running software access. Other views retain revision checks. */
export function createCardBrowser(){
  const initial:CardBrowserState={path:'',busy:false,error:''};
  let state=initial;
  const listeners=new Set<()=>void>();
  function publish(next:CardBrowserState){
    state=next;
    for(const fn of listeners)fn();
  }
  async function run(operation:()=>Promise<Partial<CardBrowserState>|void>){
    if(state.busy)return false;
    const request={...state,busy:true,error:''};
    publish(request);
    if(state!==request)return false;
    try{
      const result=await operation();
      if(state!==request)return false;
      publish({...state,...result,busy:false});
      return true;
    }catch(error){
      if(state===request)publish({...state,busy:false,error:error instanceof Error?error.message:String(error)});
      return false;
    }
  }
  return {
    getSnapshot:()=>state,
    subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};},
    /** Ignore late directory results and file callbacks on teardown. A
     * write already submitted to IndexedDB still completes atomically. */
    detach(){publish(initial);},
    open(path:string,action?:CardAction){
      return run(async()=>{
        const listing=await manageCard(path,action);
        listing.entries.sort((a,b)=>Number(b.directory)-Number(a.directory)||a.name.localeCompare(b.name,'zh-CN',{numeric:true}));
        return {path,listing};
      });
    },
    file(name:string,receive:(file:File)=>void,limit?:{bytes:number;message:string}){
      return run(async()=>{
        const request=state;
        const entry=request.listing?.entries.find(item=>item.name===name&&!item.directory);
        if(!entry)throw Error('文件不在当前目录中');
        if(limit&&entry.size>limit.bytes)throw Error(limit.message);
        const bytes=await exportCardFile(request.path+'/'+name,limit);
        if(request===state)receive(new File([bytes],name));
      });
    },
  };
}
export type CardBrowser=ReturnType<typeof createCardBrowser>;
