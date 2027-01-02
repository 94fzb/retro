/// <reference lib="webworker" />
import {loadArmWasm} from '../../platform/handset/arm-wasm';
import {loadHandsetFont} from '../../platform/handset/font-file';
import {SessionClock} from '../handset/clock';
import {decodeHandsetPixels} from '../handset/image';
import {simulatedBattery,type BatteryState} from '../handset/devices';
import {readSis,SIS_INPUT_LIMIT} from './sis';
import {SymbianDrives} from './drives';
import {probeS60} from './process';
import {auditS60} from './coverage';
import {symbianPackageInfo} from './package-info';
import {sha256Hex} from '../sha256';
import {loadSave,saveData} from '../../platform/storage';
import {symbianSaveKey,transferSymbianSave,type SaveTransfer} from '../../platform/symbian-save';
import type {SymbianDriveSnapshot} from './drives';
import type {FrameHost,HostInput} from './input';
import {symbianHttp,type NetworkPolicy} from '../../platform/symbian-network';
import {RemoteHdImagePack} from '../../platform/remote-hd-image-pack';
import {SymbianHd} from '../../platform/symbian-hd';

const worker=self as unknown as DedicatedWorkerGlobalScope;
interface DisplayRequest {imageMode?:'hd'|'original';hdLibrary?:string;suspend?:boolean;battery?:BatteryState}
interface Request extends DisplayRequest {
  startupFrame?:boolean;
  file:File;exe?:string;live?:boolean;audit?:boolean;selectedOptions?:readonly number[];
  policy?:NetworkPolicy;sharedCard?:boolean;vibration?:boolean;transfer?:SaveTransfer;monitorMemory?:boolean;
}
worker.onmessageerror=()=>worker.postMessage({error:'S60 内核无法读取安装包或运行参数'});
worker.onmessage=async ({data}:MessageEvent<Request>)=>{
  const {file,exe,live,audit,selectedOptions,policy,imageMode,hdLibrary,sharedCard,vibration,transfer}=data;
  worker.onmessage=null;
  let hd:SymbianHd|undefined;
  let closeCard:(()=>void)|undefined;
  try{
    if(file.size>SIS_INPUT_LIMIT)throw Error('SIS 文件不能超过 64 MiB');
    const bytes=new Uint8Array(await file.arrayBuffer());
    const pkg=await readSis(bytes,{selectedOptions});
    if(exe===undefined){
      worker.postMessage({result:symbianPackageInfo(pkg)});
    }else if(audit){
      worker.postMessage({result:auditS60(new SymbianDrives(pkg,{installer:bytes}),exe)});
    }else{
      // UID/SID alone are guest-supplied and do not establish identity.
      const hash=await sha256Hex(bytes);
      if(live)worker.postMessage({softwareId:hash});
      // Optional components can install a different EXE or change read-only
      // paths. Keep their volumes separate while retaining existing save keys.
      const choices=pkg.options?.length?selectedOptions:undefined;
      if(transfer){
        worker.postMessage({result:await transferSymbianSave(pkg,bytes,exe,hash,choices,transfer)});
        return;
      }
      const key=(sid:number)=>symbianSaveKey(hash,sid,choices);
      const clock=new SessionClock();
      let last=clock.monotonicMs(),battery=data.battery??simulatedBattery;
      let progressAt=last+1000;
      const next:FrameHost=(frame,editor)=>new Promise(resolve=>{
        if(editor)clock.pause();
        worker.onmessage=({data}:MessageEvent<HostInput&DisplayRequest>)=>{
          if(data.suspend)return clock.pause();
          clock.resume();
          if(data.battery)battery=data.battery;
          worker.onmessage=null;
          hd?.setEnabled(data.imageMode==='hd');
          const now=clock.monotonicMs();
          resolve({...data,elapsedUs:editor?0:Math.round((now-last)*1000)});
          last=now;
        };
        worker.postMessage({tick:true,frame,editor},frame?[frame.rgba.buffer as ArrayBuffer]:[]);
      });
      const card=sharedCard?await (await import('../../platform/handset/symbian-card')).openSymbianCard():undefined;
      closeCard=card?.close;
      if(card&&live&&data.monitorMemory)worker.postMessage({cardMountBytes:card.allocatedBytes});
      const result=await probeS60(pkg,await loadArmWasm(),exe,{
        card,
        async load(sid){
          return (await loadSave<{volume?:SymbianDriveSnapshot}>(key(sid))).volume;
        },
        save:(sid,volume)=>saveData(key(sid),{volume}),
      },live?next:undefined,bytes,policy?symbianHttp(policy,network=>worker.postMessage({network})):undefined,
      {clock,battery:{read:()=>battery},decodeImage:decodeHandsetPixels,loadSystemFont:loadHandsetFont,
      onStartupProgress(startupInstructions){
        const now=clock.monotonicMs();
        if(now<progressAt)return;
        progressAt=now+1000;
        worker.postMessage({startupInstructions});
      },
      onStartupFrame:live&&data.startupFrame?frame=>worker.postMessage({startupFrame:frame},[frame.rgba.buffer as ArrayBuffer]):undefined,
      onMemory:live&&data.monitorMemory?memory=>worker.postMessage({memory}):undefined,
      vibrate:vibration===undefined?undefined:vibration?ms=>worker.postMessage({vibrate:{ms,expires:clock.wallMs()+1000}}):null,
      audio:live?audio=>worker.postMessage({audio},audio.action==='create'?[audio.bytes.buffer]:
        audio.action==='pcm'?[audio.samples.buffer]:[]):undefined,
      createPresenter:live&&hdLibrary?invalidate=>{
        const pack=new RemoteHdImagePack(hash,new URL(hdLibrary),undefined,{
          fetchImpl:(input,init)=>fetch(input,{...init,mode:'same-origin',redirect:'error',referrerPolicy:'no-referrer'}),
        });
        hd=new SymbianHd(pack,invalidate,hdStatus=>worker.postMessage({hdStatus}));
        hd.setEnabled(imageMode==='hd');
        return hd;
      }:undefined});
      worker.postMessage({result});
    }
  }catch(error){
    worker.postMessage({error:error instanceof Error?error.message:String(error),stack:error instanceof Error?error.stack:undefined});
  }finally{hd?.dispose();closeCard?.();}
};
