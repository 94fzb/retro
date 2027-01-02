// SPDX-License-Identifier: MIT
const legacyHeader=[27,77,82,80,80,1,4,4,4,6,8,9,9,4,118,94,223,1];
const compactHeader=[27,77,82,80,128,1];

/** Shared by the metadata probe and the full MR bytecode reader. */
export function mrScriptHeader(bytes:Uint8Array){
  if(bytes.length>2*1024*1024)return 0;
  if(legacyHeader.every((b,i)=>bytes[i]===b))return legacyHeader.length;
  return compactHeader.every((b,i)=>bytes[i]===b)?compactHeader.length:0;
}

/** Select by guest file names without loading executable code. Even when an
 * MR script launches first, the ABI still exposes the selected EXT name. */
export function resolveMrpEntry(files:ReadonlyMap<string,Uint8Array<ArrayBuffer>>,start='start.mr',entry?:string){
  const names=[...files.keys()].filter(name=>name.endsWith('.ext'));
  const hasExtensions=names.length>0;
  if(!entry&&!hasExtensions&&start==='start.mr'&&!files.has(start)&&files.has('shell.mr'))start='shell.mr';
  // A launcher may initialize globals before loading start.mr. Only
  // use a small compiled shell explicitly delegating to that script.
  if(!entry && start==='start.mr' && files.has(start)){
    const shell=files.get('shell.mr');
    if(shell && shell.length<=4096 && mrScriptHeader(shell)){
      const names=String.fromCharCode(...shell);
      if(names.includes('loadfile\0') && names.includes('start.mr\0'))start='shell.mr';
    }
  }
  const selected=entry||(names.includes('cfunction.ext')?'cfunction.ext':names.length===1?names[0]:undefined);
  const script=entry?undefined:files.get(start);
  const ext=script||!selected?undefined:files.get(selected);
  let mainEntry:string|undefined,error:string|undefined;
  if(script){
    // A prototype needs 12 bytes of fields, six counts and a first
    // instruction. Only the VM parses and validates the prototype itself.
    const header=mrScriptHeader(script);
    if(header&&script.length>=header+40)mainEntry=start;
  }else if(!selected){
    error=hasExtensions?'MRP 有多个 EXT 入口，请指定 entry':'尚未支持此 MRP：缺少 ARM EXT 入口（Lua/MR 脚本暂未实现）';
  }else if(!ext||ext.length<12||String.fromCharCode(...ext.subarray(0,8))!=='MRPGCMAP'){
    error='尚未支持此 EXT 格式：'+selected;
  }else if(ext.length>4*1024*1024){
    error='MRP EXT 超过 4 MiB';
  }else mainEntry=selected;
  return {mainEntry,start,selected,script,ext,hasExtensions,error};
}

// Older archives omit the platform. Require every EXT to use a known
// big-endian CMAP startup sequence before switching the entire guest.
export function mrpBigEndian(platform:number,files:ReadonlyMap<string,Uint8Array>){
  if(platform!==0)return platform===2;
  let found=false;
  for(const [name,data] of files){
    if(!name.endsWith('.ext'))continue;
    if(data.length<20||String.fromCharCode(...data.subarray(0,8))!=='MRPGCMAP')return false;
    const view=new DataView(data.buffer,data.byteOffset,data.length);
    const a=view.getUint32(8),b=view.getUint32(12),c=view.getUint32(16);
    if(!(a===0xe92d4010 && ((b===0xe59f40d4 && c===0xe08f4004)||(b===0xe1a04000 && c===0xe59f1010))
      || a===0xe59f002c && b===0xe92d4008 && c===0xe08f0000))return false;
    found=true;
  }
  return found;
}
