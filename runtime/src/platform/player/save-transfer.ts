/** Platform implementations validate the backup and its application identity. */
export interface SaveTransferOperations {
  read:(signal:AbortSignal)=>Promise<Blob>;
  restore:(file:File,signal:AbortSignal)=>Promise<void>;
}

export interface SaveTransferState {
  readonly busy:boolean;
  readonly pending?:File;
  readonly notice:string;
}

/** One transfer per stopped application. Abort when changing or closing it. */
export function createSaveTransfer(onChange?:(state:SaveTransferState)=>void){
  let state:SaveTransferState={busy:false,notice:''};
  let task:AbortController|undefined;
  function update(next:SaveTransferState){
    state=next;
    onChange?.(state);
  }
  async function run(importing:boolean,work:(signal:AbortSignal)=>Promise<void>){
    if(task)return;
    const controller=task=new AbortController();
    update({...state,busy:true,notice:importing?'正在校验存档…':'正在读取存档…'});
    let notice:string;
    try{
      if(!controller.signal.aborted)await work(controller.signal);
      notice=importing?'已导入存档，下次启动时读取。':'已导出本地存档。';
    }catch(error){
      notice=error instanceof Error?error.message:String(error);
    }
    if(task===controller){
      task=undefined;
      update({busy:false,notice});
    }
  }
  return {
    get state(){return state;},
    /** Selecting a backup never invokes restore. Clear it by calling select() without a file. */
    select(file?:File){
      if(!task)update({busy:false,pending:file,notice:''});
    },
    async confirm(restore:SaveTransferOperations['restore']){
      const file=state.pending;
      if(file)await run(true,signal=>restore(file,signal));
    },
    export(read:SaveTransferOperations['read'],save:(blob:Blob)=>void|Promise<void>){
      return run(false,async signal=>{
        const blob=await read(signal);
        if(!signal.aborted)await save(blob);
      });
    },
    abort(){
      if(!task&&!state.pending)return;
      const previous=task;
      task=undefined;
      update({busy:false,notice:''});
      previous?.abort();
    },
  };
}
