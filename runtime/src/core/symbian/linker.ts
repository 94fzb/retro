import {type ArmCpu,RAM_BASE,TRAP_BASE} from '../handset/arm';
import {handsetMemory} from '../handset/memory';
import {loadE32,type LoadedE32} from './e32-loader';
import type {SymbianDrives} from './drives';
import {hasHandler,hasService} from './services';
import {systemLibrary} from './system-library';

export const S60_RAM_SIZE=handsetMemory.s60Ram;
const align=(n:number)=>Math.ceil(n/4096)*4096;
interface ModuleSpace {reserve:(size:number)=>number;release:(ptr:number)=>void}
export interface LibraryCall {
  library:string;
  identity:string;
  ordinal:number;
}
function parseLibrary(name:string){
  const identity=name.toLowerCase();
  const parts=/^([^{}[\]\\/:]+?)(?:\{([\da-f]{8})\})?(?:\[([\da-f]{8})\])?\.dll$/.exec(identity);
  if(!parts)throw Error('无法识别 S60 DLL 名称 '+identity);
  return {library:parts[1]+'.dll',identity,version:parseInt(parts[2],16),uid:parseInt(parts[3],16)};
}

/** Bind an EXE and its reachable package DLLs. With no CPU, perform the same
 * relocations and dependency checks without writing to guest memory.
 * Resolve external imports to traps, never to native code in the host process.
 * Unsupported functions stop execution on first use, not on first import. */
export function linkS60(cpu:ArmCpu|undefined,drives:SymbianDrives,exe:string){
  const limit=RAM_BASE+(cpu?.size??S60_RAM_SIZE);
  const calls:LibraryCall[]=[];
  let addresses=new Map<string,number>();
  const modules=new Map<string,LoadedE32>();
  const loading=new Set<string>();
  let services=new Map<string,string>();
  let next=RAM_BASE+4096,linked=0;
  function trap(library:string,identity:string,ordinal:number){
    const key=identity+'#'+ordinal;
    let address=addresses.get(key);
    if(address===undefined){
      if(calls.length>=16384)throw Error('S60 外部导入超过地址空间');
      address=TRAP_BASE+calls.length*4;
      addresses.set(key,address);
      if(library.endsWith('.dll'))services.set(library,identity);
      calls.push({library,identity,ordinal});
    }
    return address;
  }
  function map(path:string,bytes:Uint8Array,main=false,reserve?:ModuleSpace['reserve']):LoadedE32 {
    if(loading.has(path))throw Error('尚不支持循环 DLL 依赖 '+path);
    if(modules.size+loading.size>=128 || bytes.length<156)throw Error('S60 模块数量或长度无效');
    loading.add(path);
    // Reserve space before recursively loading dependencies. The E32 reader
    // validates all field values and actual segment lengths before mapping.
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const code=align(view.getUint32(48,true)),size=code+align(view.getUint32(52,true)+view.getUint32(68,true));
    const codeBase=reserve?reserve(size):next,dataBase=codeBase+code;
    if(!codeBase||codeBase+size>limit)throw Error('S60 进程装载空间不足');
    if(!reserve)next+=size;
    const loaded=loadE32(bytes,codeBase,dataBase,(name,ordinal)=>{
      const {library,identity,uid,version}=parseLibrary(name);
      const key=identity+'#'+ordinal;
      const cached=addresses.get(key);
      if(cached!==undefined)return cached;
      const local='C:\\sys\\bin\\'+library;
      let dll=modules.get(local);
      if(!dll){
        const file=drives.read(local);
        if(file)dll=map(local,file,false,reserve);
      }
      let address:number;
      if(dll){
        if((uid && uid!==dll.image.uid3) || (version && ((version>>>16)!==(dll.image.moduleVersion>>>16) ||
            version>dll.image.moduleVersion)))throw Error('S60 DLL 身份或版本不符 '+name);
        address=dll.exports[ordinal-1];
        if(!address)throw Error('S60 DLL 缺少导出 '+key);
        linked++;
      }else{
        address=trap(library,identity,ordinal);
      }
      addresses.set(key,address);
      return address;
    });
    if(loaded.image.kind!==(main?'exe':'dll') || loaded.image.abi!=='EABI')
      throw Error('S60 模块类型或 ABI 不匹配 '+path);
    cpu?.write(codeBase,loaded.code);
    cpu?.write(dataBase,loaded.data);
    loading.delete(path);
    modules.set(path,loaded);
    return loaded;
  }

  if(!drives.executables.includes(exe))throw Error('未找到已安装的 S60 EXE');
  const main=map(exe,drives.read(exe)!,true);
  const stackTop=limit-256;
  const stackStart=stackTop-align(Math.max(main.image.stackSize,4096));
  const heapStart=next,heapEnd=Math.min(stackStart,next+main.image.heapMax);
  if(heapEnd-heapStart<main.image.heapMin)throw Error('S60 进程堆栈空间不足');
  // A game can import its engine statically but request the game module
  // through RLibrary::Load only after the EXE heap is already live. Relocate
  // into separately metered guest pages. Keep successful modules resident
  // for the process lifetime, since other DLLs can retain their addresses.
  const corrupt=new Set<string>();
  function loadModule(path:string,bytes:Uint8Array,space:ModuleSpace){
    const before={addresses,services,modules:new Set(modules.keys()),calls:calls.length,linked};
    const pages:number[]=[];
    let exhausted=false;
    addresses=new Map(addresses);
    services=new Map(services);
    try{
      return map(path,bytes,false,size=>{
        if(!size||size>S60_RAM_SIZE)throw Error('S60 DLL 大小无效');
        const ptr=space.reserve(size);
        if(ptr)pages.push(ptr);
        else exhausted=true;
        return ptr;
      });
    }catch{
      // Optional DLLs may be absent or malformed. Roll back dependency
      // mappings and traps before the guest tries its fallback.
      for(const p of pages)space.release(p);
      for(const key of modules.keys())if(!before.modules.has(key))modules.delete(key);
      loading.clear();
      addresses=before.addresses;
      services=before.services;
      calls.length=before.calls;
      linked=before.linked;
      if(exhausted)return -4;
      corrupt.add(path);
      return -20;
    }
  }
  function openLibrary(name:string,uid?:number,space?:ModuleSpace,version=0xfffffffe,uid2=0){
    // RLibrary::Load accepts a stem (e.g. z:euser), as well as a full name.
    // Only sys/bin in this installation is eligible. Never interpret an
    // arbitrary guest path, load code from FAT or open a host library.
    const match=/^(?:([cez]):(?:\\sys\\bin\\)?)?([\w.-]+)$/i.exec(name);
    if(!match)return;
    const lib=match[2].toLowerCase().replace(/\.dll$/,'')+'.dll';
    const drive=match[1]?.toUpperCase()??'C',path=drive+':\\sys\\bin\\'+lib;
    // Match the major and at least the requested minor. The two special
    // values are KModuleVersionWild and KModuleVersionNull (e32const_private.h).
    const compatible=(actual:number)=>version>=0xfffffffe||
      (version>>>16)===(actual>>>16)&&version<=actual;
    let local=modules.get(path);
    if(!local&&space&&cpu&&drive!=='Z'&&path.length<=256){
      if(corrupt.has(path))return -20;
      const file=drives.read(path);
      if(file){
        if(file.length<28)return -20;
        const header=new DataView(file.buffer,file.byteOffset,file.byteLength);
        if(uid&&header.getUint32(8,true)!==uid||uid2&&header.getUint32(4,true)!==uid2||
            !compatible(header.getUint32(24,true)))return;
        const loaded=loadModule(path,file,space);
        if(typeof loaded==='number')return loaded;
        local=loaded;
      }
    }
    if(local){
      if((!uid||uid===local.image.uid3)&&(!uid2||uid2===local.image.uid2)&&compatible(local.image.moduleVersion))
        return (ordinal:number)=>local.exports[ordinal-1]??0;
      return;
    }
    if(drive==='E')return;
    const identity=systemLibrary(lib)??services.get(lib);
    // Unlike mandatory static imports, RLibrary::Lookup is a feature
    // probe. A fake non-null address would make the guest call a missing
    // function instead of using its own fallback.
    if(identity&&hasService(lib)&&!uid2){
      const actual=parseLibrary(identity);
      if((!uid||uid===actual.uid)&&compatible(actual.version))
        return (ordinal:number)=>hasHandler(lib,ordinal)?trap(lib,identity,ordinal):0;
    }
  }
  function library(name:string,uid?:number){
    const result=openLibrary(name,uid);
    if(typeof result!=='number')return result;
  }
  const virtual=(type:string,slot:number)=>trap(type,type,slot);
  return {main,modules,calls,get linked(){return linked;},stackTop,stackStart,heapStart,heapEnd,library,openLibrary,virtual};
}
export type S60Link=ReturnType<typeof linkS60>;
