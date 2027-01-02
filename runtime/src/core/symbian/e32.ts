// Static reader for Symbian OS 9 E32ImageHeaderV. The file layout and CPU IDs are
// documented in SymbianSource/oss.FCL.sf.os.kernelhwsrv, f32image.h (TCpu,
// E32ImageHeaderV, E32ImportSection, E32ImportBlock) and e32ldr_private.h.
// This examines structural metadata only. It neither authenticates nor runs code.
import {expandE32Payload} from './e32-compression';

export const maxE32ImageBytes = 64 * 1024 * 1024;
const maxDependencies = 4096, maxImports = 262144;
const arm = {0x2000:'ARMv4', 0x2001:'ARMv5', 0x2002:'ARMv6'} as const;
const formats = ['pe','elf','pe2'] as const;

/** Metadata only. HeaderV stores iTimeLo/iTimeHi before iFlags. Do not
 * inflate the entire program to read its build hint or CPU identifier. */
export function e32BuildInfo(bytes?:Uint8Array){
  if(!bytes||bytes.length<124)return;
  const header=viewOf(bytes);
  if(header.getUint32(16,true)!==0x434f5045||header.getUint32(0,true)!==0x1000007a)return;
  const cpu=arm[header.getUint16(122,true) as keyof typeof arm];
  const stamp=header.getBigUint64(36,true);
  const date=new Date(Number((stamp-62168256000000000n)/1000n));
  // Some SDKs leave this field zero or fill it with a sentinel.
  const builtAt=date.getUTCFullYear()>=1980&&date.getUTCFullYear()<=9999?date.toISOString():undefined;
  return {cpu,builtAt};
}

export interface E32Import {
  name:string;
  ordinals:number[];
  /** Locations of imported words relative to the start of the code section. */
  offsets:number[];
}

export interface E32Image {
  kind:'exe'|'dll';
  uid1:number; uid2:number; uid3:number;
  sid:number; vendorId:number; moduleVersion:number;
  flags:number;
  cpu:typeof arm[keyof typeof arm];
  abi:'EABI'|'GCC98r2';
  compression:'none'|'deflate'|'bytepair';
  /** Offset from codeBase, not a file position or absolute PC. */
  entryPoint:number;
  /** HeaderV iExceptionDescriptor. Bit 0 marks a code-relative offset. */
  exceptionDescriptor?:number;
  codeBase:number; dataBase:number;
  codeOffset:number; codeSize:number;
  dataOffset:number; dataSize:number;
  bssSize:number; stackSize:number; heapMin:number; heapMax:number;
  importFormat:typeof formats[number];
  imports:E32Import[];
}

function viewOf(bytes:Uint8Array){
  return new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
}

// In ELF images the block is a list of offsets, not a list of ordinals.
// The low 16 bits in the pointed-to word give the ordinal. Upper bits hold
// the addend. PE2 omits the list altogether and keeps just the code's IAT.
function dependencies(payload:Uint8Array,start:number,count:number,format:E32Image['importFormat'],
                      codeSize:number,textSize:number):E32Import[]{
  const view=viewOf(payload);
  const word=(p:number)=>view.getUint32(p,true);
  const end=start+word(start);
  if(count>maxDependencies || end<start+4+8*count || end>payload.length)
    throw Error('E32 导入段长度或 DLL 数量无效');
  const imports:E32Import[]=[];
  let cursor=start+4, firstName=end, total=0;
  for(let i=0;i<count;i++){
    if(cursor+8>firstName)throw Error('E32 导入块不完整');
    const nameAt=start+word(cursor), n=word(cursor+4);
    cursor+=8;
    firstName=Math.min(firstName,nameAt);
    if(nameAt>=end || cursor+(format==='pe2'?0:4*n)>firstName || n>maxImports-total)
      throw Error('E32 DLL 名称偏移或导入数量无效');
    let name='';
    for(let p=nameAt;p<end && payload[p];p++){
      const c=payload[p];
      if(name.length>=256 || c<32 || c>126 || c===47 || c===92 || c===58)
        throw Error('E32 DLL 名称无效');
      name+=String.fromCharCode(c);
    }
    if(!name || nameAt+name.length>=end)throw Error('E32 DLL 名称不完整');
    const offsets:number[]=[], ordinals:number[]=[];
    for(let j=0;j<n;j++){
      const offset=format==='elf'?word(cursor):textSize+4*total;
      if(offset%4 || offset+4>codeSize)throw Error('E32 导入地址超出代码段或未对齐');
      const item=word(offset);
      if(format==='pe' && item!==word(cursor))throw Error('E32 PE 导入表与 IAT 不符');
      offsets.push(offset);
      ordinals.push(format==='elf'?item&0xffff:item);
      if(format!=='pe2')cursor+=4;
      total++;
    }
    imports.push({name,ordinals,offsets});
  }
  return imports;
}

export function readE32Image(bytes:Uint8Array):E32Image{
  return readE32Layout(bytes).image;
}

/** Internal loader view. File offsets include the header, payload does not. */
export function readE32Layout(bytes:Uint8Array){
  if(bytes.length<156 || bytes.length>maxE32ImageBytes)throw Error('E32 文件长度无效');
  const view=viewOf(bytes);
  const u16=(p:number)=>view.getUint16(p,true), word=(p:number)=>view.getUint32(p,true);
  if(word(16)!==0x434f5045)throw Error('E32 缺少 EPOC 标记');
  const flags=word(44), kind=flags&1?'dll':'exe', uid1=word(0);
  if(uid1!==(kind==='dll'?0x10000079:0x1000007a))throw Error('E32 UID1 与文件类型不符');
  if((flags&0x0f000000)!==0x02000000 || (flags&0xe0)!==0x20)
    throw Error('仅支持 E32 V 格式的 EKA2 入口');
  const cpu=arm[u16(122) as keyof typeof arm];
  if(!cpu)throw Error('不支持的 E32 CPU 类型 0x'+u16(122).toString(16));
  const importFormat=formats[flags>>>28];
  if(!importFormat || (flags&0x10))throw Error('不支持的 E32 导入格式或 ABI');
  const compressionUid=word(28);
  const compression=compressionUid===0?'none':compressionUid===0x101f7afc?'deflate':
    compressionUid===0x102822aa?'bytepair':undefined;
  if(!compression)throw Error('不支持的 E32 压缩类型 0x'+compressionUid.toString(16));

  const codeOffset=word(100), codeSize=word(48), textSize=word(96), entryPoint=word(72);
  const dataOffset=word(104), dataSize=word(52), importOffset=word(108), count=word(84);
  // The optional export bitmap extends the V header, rounded up to a word.
  if(codeOffset!==Math.ceil((155+u16(152))/4)*4 || codeOffset>bytes.length)
    throw Error('E32 文件头长度无效');
  const payloadSize=compressionUid?word(124):bytes.length-codeOffset;
  if(!payloadSize || payloadSize+codeOffset>maxE32ImageBytes)throw Error('E32 解压大小无效');
  if(codeSize>payloadSize || textSize>codeSize || entryPoint%4 || entryPoint+4>codeSize)
    throw Error('E32 代码段或入口偏移无效');
  const codeEnd=codeOffset+codeSize, imageEnd=codeOffset+payloadSize;
  const codeBase=word(76), dataBase=word(80), bssSize=word(68);
  const heapMin=word(56), heapMax=word(60), stackSize=word(64);
  if(codeBase%4 || dataBase%4 || codeBase+codeSize>0x100000000 ||
      dataBase+dataSize+bssSize>0x100000000 || bssSize>=0x80000000 ||
      stackSize>=0x80000000 || heapMax>=0x80000000 || heapMin>heapMax)
    throw Error('E32 地址或堆栈大小无效');
  if((dataOffset || dataSize) && (dataOffset<codeEnd || dataOffset+dataSize>imageEnd))
    throw Error('E32 数据段越界');
  const exportStart=word(88), exportCount=word(92);
  if(exportCount && (exportCount>65535 || exportStart%4 || exportStart<codeOffset ||
      exportStart+4*exportCount>codeEnd))throw Error('E32 导出表越界');
  if((count || importOffset) && (importOffset<codeEnd || importOffset%4 || importOffset+4>imageEnd))
    throw Error('E32 导入段偏移无效');
  const source=bytes.subarray(codeOffset);
  const payload=compressionUid?expandE32Payload(source,compressionUid,payloadSize,codeSize):source;
  if(payload.length!==payloadSize)throw Error('E32 解压长度与声明不符');
  const imports=importOffset?dependencies(payload,importOffset-codeOffset,count,importFormat,codeSize,textSize):[];
  const image:E32Image={
    kind,uid1,uid2:word(4),uid3:word(8),sid:word(128),vendorId:word(132),moduleVersion:word(24),
    flags,cpu,abi:flags&8?'EABI':'GCC98r2',compression,entryPoint,codeBase,dataBase,
    codeOffset,codeSize,dataOffset,dataSize,bssSize,stackSize,heapMin,heapMax,importFormat,imports,
    exceptionDescriptor:word(144),
  };
  return {
    image,payload,importOffset,exportStart,exportCount,codeReloc:word(112),dataReloc:word(116),
    exportType:bytes[154],exportDescription:bytes.subarray(155,155+u16(152)),
  };
}
