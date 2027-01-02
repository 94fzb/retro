// SPDX-License-Identifier: MIT
import {NES_SAVE_SLOTS, type NesSaveSlot} from '../nes-storage';
import type {Player} from '../software-session';

type SlotPlayer=Pick<Player,'slotInfo'|'state'|'exportNesState'|'importNesState'>;

export interface NesSlotState {
  readonly slot:NesSaveSlot;
  readonly info?:{readonly savedAt:number|null};
  readonly loading:boolean;
  readonly pending?:'save'|'load'|'export'|'import';
  readonly error:string;
  readonly canSelect:boolean;
  readonly canSave:boolean;
  readonly canLoad:boolean;
}

export interface NesSlotController {
  getSnapshot():NesSlotState;
  subscribe(listener:()=>void):()=>void;
  /** Bind a session and inspect its first slot. The returned cleanup only detaches this binding. */
  connect(player:SlotPlayer|null):()=>void;
  select(slot:NesSaveSlot):Promise<void>;
  /** A completion hook (e.g. restoring focus) runs only if the operation still belongs to this session. */
  save(onSettled?:()=>void):Promise<void>;
  load(onSettled?:()=>void):Promise<void>;
  /** Backup the running machine without overwriting an IndexedDB slot. */
  exportSave(download:(blob:Blob)=>void):Promise<void>;
  importSave(file:File):Promise<void>;
}

const message=(error:unknown)=>error instanceof Error?error.message:String(error);
const initial:NesSlotState={slot:1,loading:false,error:'',canSelect:false,canSave:false,canLoad:false};

/** Coordinates the three live snapshot slots. Cartridge battery RAM has its own storage path. */
export function createNesSlotController():NesSlotController {
  const listeners=new Set<()=>void>();
  let state=initial;
  let player:SlotPlayer|null=null;
  let binding=0;
  function publish(next:Pick<NesSlotState,'slot'|'loading'|'info'|'error'|'pending'>){
    const canSelect=!!player?.slotInfo&&!!player.state&&!next.pending;
    const canSave=canSelect&&!next.loading;
    state={...next,canSelect,canSave,canLoad:canSave&&!!next.info};
    const published=state;
    for(const listener of listeners){
      try{listener();}catch(error){globalThis.reportError?.(error);}
    }
    return published;
  }
  // Each transition replaces the snapshot. An older request can never republish after
  // a slot switch, reconnect or cleanup, even if the same slot is selected again.
  async function select(slot:NesSaveSlot){
    const session=player;
    if(!session?.slotInfo||!session.state||state.pending||!NES_SAVE_SLOTS.includes(slot))return;
    const request=publish({slot,loading:true,error:''});
    if(state!==request)return;
    try{
      const info=await session.slotInfo(slot);
      if(state===request)publish({slot,loading:false,error:'',info});
    }catch(error){
      if(state===request)publish({slot,loading:false,error:message(error)});
    }
  }
  async function run(action:'save'|'load'|'export'|'import',onSettled?:()=>void,
      transfer?:(session:SlotPlayer,current:()=>boolean)=>Promise<void>){
    const session=player;
    if(!session?.state||!(action==='load'?state.canLoad:state.canSave))return;
    const {slot}=state;
    const request=publish({...state,pending:action,error:''});
    if(state!==request)return;
    let info=state.info,error='';
    try{
      if(transfer)await transfer(session,()=>state===request);
      else info=await session.state(action==='save',slot);
    }
    catch(reason){error=message(reason);}
    if(state!==request)return;
    const result=publish({slot,info,loading:false,error});
    if(state===result)onSettled?.();
  }
  return {
    getSnapshot:()=>state,
    subscribe(listener){
      listeners.add(listener);
      return ()=>{listeners.delete(listener);};
    },
    connect(next){
      const id=++binding;
      player=next;
      state=initial;
      if(next?.slotInfo&&next.state)void select(initial.slot);
      else publish(initial);
      return ()=>{
        if(binding!==id)return;
        binding++;
        player=null;
        publish(initial);
      };
    },
    select,
    save:onSettled=>run('save',onSettled),
    load:onSettled=>run('load',onSettled),
    exportSave:download=>run('export',undefined,async(session,current)=>{
      if(!session.exportNesState)throw Error('当前会话不支持导出即时存档');
      const blob=await session.exportNesState();
      if(current())download(blob);
    }),
    importSave:file=>run('import',undefined,async session=>{
      if(!session.importNesState)throw Error('当前会话不支持导入即时存档');
      await session.importNesState(file);
    }),
  };
}
