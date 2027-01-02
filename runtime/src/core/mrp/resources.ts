// SPDX-License-Identifier: MIT
import {crc32} from '../handset/crc32.js';
import {loadSave,saveData} from '../../platform/storage.js';

export type MrpResource={path:string;size:number;crc:number;sha:string};
export type MrpResources={
  entries:readonly MrpResource[];
  load:(entry:MrpResource)=>Promise<Uint8Array<ArrayBuffer>>;
};
declare const __MRP_RESOURCES__:MrpResource[];

export function validResource(spec:MrpResource,bytes:unknown):bytes is Uint8Array<ArrayBuffer>{
  return bytes instanceof Uint8Array && bytes.length===spec.size && crc32(bytes)===spec.crc;
}

async function matches(spec:MrpResource,bytes:Uint8Array<ArrayBuffer>){
  if(!validResource(spec,bytes))return false;
  if(!globalThis.crypto?.subtle)return true;
  const digest=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(digest),n=>n.toString(16).padStart(2,'0')).join('')===spec.sha;
}

// Only paths supplied by the build index reach this loader. Keep guest saves
// and the shared cache separate. Private browsing may disable persistence.
async function load(spec:MrpResource){
  const key='asset:mrp:'+spec.path;
  const cached=await loadSave<Uint8Array<ArrayBuffer>>(key).catch(()=>null);
  if(cached instanceof Uint8Array && await matches(spec,cached))return cached;
  const base=import.meta.env.DEV?'../../vendor/mrp/mythroad/':'../mrp/mythroad/';
  const url=new URL(base+spec.path.split('/').map(encodeURIComponent).join('/'),import.meta.url);
  url.searchParams.set('v',spec.sha);
  const controller=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),8000);
  try{
    const response=await fetch(url,{mode:'same-origin',redirect:'error',signal:controller.signal,cache:'no-cache'});
    if(!response.ok)throw Error('MRP 资源读取失败 '+response.status);
    const bytes=new Uint8Array(await response.arrayBuffer());
    if(!await matches(spec,bytes))throw Error('MRP 资源校验失败');
    await saveData(key,bytes).catch(()=>{});
    return bytes;
  }finally{clearTimeout(timeout);}
}

export const bundledResources:MrpResources={
  entries:typeof __MRP_RESOURCES__==='undefined'?[]:__MRP_RESOURCES__,load,
};
