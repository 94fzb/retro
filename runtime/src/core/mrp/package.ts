// SPDX-License-Identifier: MIT
// Independent parser for the documented MRPG container. No executable package code runs here.
export const MAX_MRP_BYTES=16*1024*1024,MAX_EXPANDED_BYTES=64*1024*1024;
const MAX_FILES=4096,MAX_NAME=256;
const decoder=new TextDecoder('gbk');
export function crc32(bytes: Uint8Array<ArrayBuffer>,zeroStart=-1,zeroLength=0){
  let crc=0xffffffff;
  for(let i=0;i<bytes.length;i++){
    crc^=i>=zeroStart&&i<zeroStart+zeroLength?0:bytes[i];
    for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  return (crc^0xffffffff)>>>0;
}
function cstring(bytes: Uint8Array){const end=bytes.indexOf(0);return decoder.decode(end<0?bytes:bytes.subarray(0,end));}
async function unpack(bytes: Uint8Array<ArrayBuffer>,limit: number){
  if(bytes[0]!==0x1f||bytes[1]!==0x8b){if(bytes.length>limit)throw new Error('MRP 解包大小超过上限');return bytes.slice();}
  if(bytes.length<18)throw new Error('MRP gzip 资源不完整');
  const expected=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(bytes.length-4,true);
  if(expected>limit)throw new Error('MRP 解包大小超过上限');
  const reader=new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const chunks=[];let size=0;
  try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>limit)throw new Error('MRP 解包大小超过上限');chunks.push(value);}}
  catch(error){await reader.cancel().catch(()=>{});throw error;}finally{reader.releaseLock();}
  const result=new Uint8Array(size);let offset=0;for(const c of chunks){result.set(c,offset);offset+=c.length;}return result;
}
// A registry may have less remaining space than the per-package limit.
// Enforce that tighter bound during decompression, before retaining a file.
function expansionLimit(bytes:number) {
  if(!Number.isSafeInteger(bytes)||bytes<0||bytes>MAX_EXPANDED_BYTES)throw new Error('MRP 解包上限无效');
  return bytes;
}
export async function readMrp(input: Iterable<number>,{verifyCrc=true,maxExpandedBytes=MAX_EXPANDED_BYTES}={}){
  const limit=expansionLimit(maxExpandedBytes);
  const bytes=input instanceof Uint8Array?new Uint8Array(input):new Uint8Array(input).slice();
  if(bytes.length<240||bytes.length>MAX_MRP_BYTES)throw new Error('MRP 文件大小无效（240 字节至 16 MiB）');
  if(String.fromCharCode(...bytes.subarray(0,4))!=='MRPG')throw new Error('不是 MRPG 格式的 MRP 文件');
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),u32=(p: number)=>view.getUint32(p,true);
  const declared=u32(8),trailer=bytes.length-declared;
  const warnings:string[]=[];
  const checksum=u32(84),validCrc=!!checksum&&checksum===crc32(bytes.subarray(0,declared),84,4);
  if(trailer){
    if(declared<240||!(trailer===16&&validCrc ||
      trailer===1&&bytes[declared]===13))throw new Error('MRP 文件长度与包头不符');
    warnings.push('忽略包头声明范围外的尾部数据，长度 '+trailer);
  }
  const begin=u32(12),end=u32(4)+8;
  if(begin<240||begin>end||end>declared)throw new Error('MRP 索引范围无效或使用尚未支持的旧包格式');

  if(checksum&&!validCrc){if(verifyCrc)throw new Error('MRP CRC32 校验失败');warnings.push('MRP 包头 CRC32 不一致；继续按文件索引读取，请核对软件来源。');}
  const entries=[],names=new Set<string>(),duplicates=new Set<string>();let p=begin;
  while(p<end){
    if(entries.length>=MAX_FILES||p+4>end)throw new Error('MRP 文件索引无效');
    const length=u32(p);p+=4;
    if(length<2||length>MAX_NAME||p+length+12>end||bytes[p+length-1]!==0)throw new Error('MRP 资源名称无效');
    const nul=bytes.subarray(p,p+length).indexOf(0);
    if(nul<1||nul<length-2)throw new Error('MRP 资源名称无效');
    const name=cstring(bytes.subarray(p,p+length));p+=length;
    if(!name||/[\x00-\x1f\\]/.test(name)||name.startsWith('/')||name.split('/').some(s=>!s||s==='.'||s==='..'))throw new Error('MRP 资源路径无效或重复：'+name);
    if(names.has(name)){duplicates.add(name);warnings.push('MRP 存在重复资源，使用首个索引：'+name);}
    names.add(name);
    const offset=u32(p),size=u32(p+4);p+=12;
    if(offset<end||offset>declared||size>declared-offset)throw new Error('MRP 资源越界：'+name);
    entries.push({name,offset,size});
  }
  const ranges=entries.filter(e=>e.size).sort((a,b)=>a.offset-b.offset);
  const last=ranges.at(-1);
  if(trailer===1&&(!last||last.offset+last.size!==declared))throw new Error('MRP 文件长度与包头不符');
  for(let i=1;i<ranges.length;i++)if(ranges[i-1].offset+ranges[i-1].size>ranges[i].offset)throw new Error('MRP 资源范围重叠');
  const files=new Map();
  const gzipMembers=new Map<number,{size:number;expanded:number;data:Uint8Array}>();
  let expanded=0;
  for(const e of entries){
    if(files.has(e.name))continue;
    const raw=bytes.subarray(e.offset,e.offset+e.size);
    let data;
    try{data=await unpack(raw,limit-expanded);}
    catch(error){throw new Error('MRP 资源解压或校验失败：'+e.name+'（'+(error instanceof Error ? error.message || error.name : String(error))+'）',{cause:error});}
    expanded+=data.length;files.set(e.name,data);
    // Use actual decoded sizes only after gzip validation, never a guest
    // supplied length or the untrusted ISIZE trailer.
    if(raw[0]===0x1f&&raw[1]===0x8b)gzipMembers.set(e.offset,{size:e.size,expanded:data.length,data});
  }
  return {files,warnings,duplicates,gzipMembers,packageFilename:cstring(bytes.subarray(16,28)),name:cstring(bytes.subarray(28,52)),vendor:cstring(bytes.subarray(88,128)),description:cstring(bytes.subarray(128,192)),appId:u32(68),version:u32(72),width:view.getUint16(204,true),height:view.getUint16(206,true),platform:bytes[208]};
}

// SDK loaders also construct compact sequential MRPG buffers in guest RAM:
// magic, header-size (4), total-size, then name-length/name/data-length/data.
// Keep this distinct from external package metadata and retain gzip validation.
export async function readMrpRamResources(bytes: Uint8Array<ArrayBuffer>,maxExpandedBytes=MAX_EXPANDED_BYTES){
  const limit=expansionLimit(maxExpandedBytes);
  if(bytes.length<12||bytes.length>MAX_MRP_BYTES)throw new Error('MRP 内存包大小无效');
  const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  if(String.fromCharCode(...bytes.subarray(0,4))!=='MRPG'||v.getUint32(4,true)!==4||v.getUint32(8,true)!==bytes.length)throw new Error('MRP 内存包头无效');
  const files=new Map();let p=12,total=0;
  const word=()=>{if(p>bytes.length-4)throw new Error('MRP 内存包截断');const n=v.getUint32(p,true);p+=4;return n;};
  while(p<bytes.length){
    if(files.size>=MAX_FILES)throw new Error('MRP 内存包资源过多');
    const n=word();if(n<2||n>MAX_NAME||p>bytes.length-n||bytes[p+n-1]!==0||bytes.subarray(p,p+n-1).includes(0))throw new Error('MRP 内存包资源名无效');
    const name=cstring(bytes.subarray(p,p+n));p+=n;
    if(!name||/[\x00-\x1f\\]/.test(name)||name.startsWith('/')||name.split('/').some(s=>!s||s==='.'||s==='..')||files.has(name))throw new Error('MRP 内存包资源路径无效');
    const size=word();if(size>bytes.length-p)throw new Error('MRP 内存包资源越界');
    const data=await unpack(bytes.subarray(p,p+size),limit-total);p+=size;total+=data.length;files.set(name,data);
  }
  return {files};
}
