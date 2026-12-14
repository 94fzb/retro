import {validateStores, type RecordStores} from '../core/j2me/rms';
import {validateMrpSave} from '../core/mrp/files';
import {NES_ENGINE} from '../core/nes/rom';
import type {NesSnapshot} from './nes';

// These are the existing IndexedDB keys. In particular, RMS has no prefix.
export function saveKey(kind:'j2me'|'mrp'|'nes:battery'|'nes:state', id:string):string {
  return kind==='j2me' ? id : kind+':'+id;
}

function record(value:unknown):value is Record<string,unknown> {
  return !!value && typeof value==='object' && !Array.isArray(value);
}

function checkHash(hash:string){
  if(typeof hash!=='string'||!/^[0-9a-f]{64}$/.test(hash))throw new Error('软件 SHA-256 无效');
}

function formatV1<const Format extends string, const Field extends string, Data>(
  format:Format, field:Field, validate:(value:unknown)=>Data,
){
  return {
    create(sha256:string,name:string,data:Data){
      checkHash(sha256);
      if(!record(data))throw new Error('存档内容无效');
      const payload = {[field]:validate(data)} as Record<Field,Data>;
      return {format,version:1 as const,sha256,name,...payload};
    },
    read(sha256:string,backup:unknown):Data {
      checkHash(sha256);
      if(!record(backup)||backup.format!==format)throw new Error('存档格式与当前平台不匹配');
      if(backup.version!==1)throw new Error('不支持的存档版本');
      if(backup.sha256!==sha256)throw new Error('存档不属于当前软件版本');
      if(!Object.hasOwn(backup,field)||!record(backup[field]))throw new Error('存档内容无效');
      return validate(backup[field]);
    },
  };
}

// Preserve the wire format of backups already exported by the ZrLog host.
export const saveBackups = {
  j2me:formatV1('retro-software-rms','stores',value=>validateStores(value as RecordStores)),
  mrp:formatV1('retro-software-mrp','data',value=>validateMrpSave(value as Record<string,unknown>)),
  nes:formatV1('retro-nes-state','snapshot',(value):NesSnapshot=>{
    if(!record(value)||value.engine!==NES_ENGINE)throw new Error('即时存档的 NES 内核版本不匹配');
    // The active machine checks the full state against the loaded ROM's mapper.
    if(!record(value.state))throw new Error('NES 即时存档内容无效');
    return {engine:NES_ENGINE,state:value.state};
  }),
};
