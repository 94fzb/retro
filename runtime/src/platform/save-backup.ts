import {formatV1,record} from './save-format';
import {validateStores, type RecordStores} from '../core/j2me/rms';
import {validateMrpSave} from '../core/mrp/files';
import {NES_ENGINE} from '../core/nes/rom';
import type {NesSnapshot} from './nes';

// These are the existing IndexedDB keys. In particular, RMS has no prefix.
export function saveKey(kind:'j2me'|'mrp'|'nes:battery'|'nes:state', id:string):string {
  return kind==='j2me' ? id : kind+':'+id;
}

// Older JAR exports are indented. MRP has a larger file budget and compact JSON.
function fileBackup<const Format extends string,const Field extends string,Data>(
  platform:'JAR'|'MRP',format:Format,field:Field,validate:(value:unknown)=>Data,
){
  const codec=formatV1(format,field,validate);
  const limit=(platform==='JAR'?24:80)*1024*1024;
  return {
    ...codec,
    blob(sha256:string,name:string,data:unknown){
      // create validates the underlying store before serializing persisted data.
      const backup=codec.create(sha256,name,data as Data);
      return new Blob([JSON.stringify(backup,null,platform==='JAR'?2:undefined)],{type:'application/json'});
    },
    async readFile(sha256:string,file:Blob,signal?:AbortSignal){
      signal?.throwIfAborted();
      if(file.size>limit)throw Error(platform==='JAR'?'备份文件过大':'MRP 备份文件过大');
      const text=await file.text();
      signal?.throwIfAborted();
      const backup:unknown=JSON.parse(text);
      if(record(backup)&&backup.sha256!==sha256)throw Error('这个存档不属于当前 '+platform+' 版本');
      return codec.read(sha256,backup);
    },
  };
}

// Preserve the wire format of backups already exported by the ZrLog host.
export const saveBackups = {
  j2me:fileBackup('JAR','retro-software-rms','stores',value=>validateStores(value as RecordStores)),
  mrp:fileBackup('MRP','retro-software-mrp','data',value=>validateMrpSave(value as Record<string,unknown>)),
  nes:formatV1('retro-nes-state','snapshot',(value):NesSnapshot=>{
    if(!record(value)||value.engine!==NES_ENGINE)throw new Error('即时存档的 NES 内核版本不匹配');
    // The active machine checks the full state against the loaded ROM's mapper.
    if(!record(value.state))throw new Error('NES 即时存档内容无效');
    return {engine:NES_ENGINE,state:value.state};
  }),
};
