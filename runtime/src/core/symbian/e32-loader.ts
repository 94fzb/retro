// Symbian OS 9 E32Image loader. Layout and relocation semantics follow
// f32image.h and sf_lepoc.cpp in SymbianSource/oss.FCL.sf.os.kernelhwsrv.
import {maxE32ImageBytes,readE32Layout,type E32Image} from './e32';

type Layout=ReturnType<typeof readE32Layout>;
export interface LoadedE32 {
  /** Original preferred bases and unbound import metadata. */
  image:E32Image;
  code:Uint8Array;
  /** Initialized bytes followed by zero-filled BSS. */
  data:Uint8Array;
  entry:number;
  /** Index = ordinal - 1. Missing ordinals are zero. Preserve the Thumb bit. */
  exports:number[];
}

function address(n:number){
  return Number.isInteger(n) && n>=0 && n<=0xffffffff;
}

function within(addr:number,base:number,length:number){
  return addr>=base && addr<base+length;
}

// The sparse format stores one bit per bitmap byte. An omitted byte means
// all eight ordinals in that group are available.
function exportBitmap({exportCount,exportType,exportDescription:desc}:Layout){
  const length=Math.ceil(exportCount/8);
  if(!exportType && !desc.length)return new Uint8Array(length).fill(0xff);
  if(exportType===1 && desc.length===length)return desc;
  if(exportType===2){
    const bitmap=new Uint8Array(length).fill(0xff);
    let next=Math.ceil(length/8);
    for(let i=0;i<length;i++)
      if(desc[i>>3]&(1<<(i&7)))bitmap[i]=desc[next++];
    if(next===desc.length)return bitmap;
  }
  throw Error('E32 导出位图类型或长度无效');
}

// At most one patch per word. A compact bitset also bounds space for large
// images with many relocations and catches duplicate import destinations.
function patchSites(length:number){
  const used=new Uint8Array(Math.ceil(length/32));
  return (offset:number)=>{
    if(offset%4 || offset<0 || offset+4>length)throw Error('E32 重定位目标未对齐或越界');
    const index=offset>>>5, mask=1<<((offset>>>2)&7);
    if(used[index]&mask)throw Error('E32 重定位或导入地址重复');
    used[index]|=mask;
  };
}

function relocate(section:DataView,target:DataView,reserve:(offset:number)=>void,
                  image:E32Image,codeDelta:number,dataDelta:number){
  let remaining=section.getUint32(4,true);
  for(let pos=8;pos<section.byteLength;){
    if(pos+8>section.byteLength)throw Error('E32 重定位块不完整');
    const page=section.getUint32(pos,true), size=section.getUint32(pos+4,true);
    if(page%4096 || size<8 || size%4 || pos+size>section.byteLength)
      throw Error('E32 重定位页偏移或块长度无效');
    for(let i=pos+8;i<pos+size;i+=2){
      const fixup=section.getUint16(i,true);
      if(!fixup)continue; // word alignment padding
      const type=fixup>>>12, offset=page+(fixup&4095);
      if(type<1 || type>3)throw Error('不支持的 E32 重定位类型 '+type);
      reserve(offset);
      const value=target.getUint32(offset,true);
      const code=type===1 || (type===3 && within(value,image.codeBase,image.codeSize));
      target.setUint32(offset,value+(code?codeDelta:dataDelta),true);
      remaining--;
    }
    pos+=size;
  }
  if(remaining)throw Error('E32 重定位数量不符');
}

function readExports(layout:Layout,code:DataView,codeBase:number,dataBase:number){
  const {image,exportCount,exportStart}=layout;
  const bitmap=exportBitmap(layout), result:number[]=[];
  for(let i=0;i<exportCount;i++){
    if(!(bitmap[i>>3]&(1<<(i&7)))){
      result.push(0);
      continue;
    }
    const offset=exportStart-image.codeOffset+4*i;
    let addr=code.getUint32(offset,true);
    // ELF exports are already fixed up with the rest of the code. PE
    // exports use offsets into a logically contiguous code + data image.
    if(image.importFormat!=='elf'){
      if(addr>=image.codeSize+image.dataSize+image.bssSize)throw Error('E32 PE 导出地址越界');
      addr=addr<image.codeSize?codeBase+addr:dataBase+addr-image.codeSize;
      code.setUint32(offset,addr,true);
    }
    if(!within(addr,codeBase,image.codeSize) && !within(addr,dataBase,image.dataSize+image.bssSize))
      throw Error('E32 导出地址超出映射范围');
    result.push(addr);
  }
  return result;
}

/**
 * Build a private in-memory image without executing the entry point. Resolver
 * receives the decorated DLL name and ordinal, and returns a guest address.
 * Only ordinal 0 (optional named-symbol metadata) permits a null resolution.
 * Named exports and fixed data moved from its preferred base are unsupported.
 */
export function loadE32(bytes:Uint8Array,codeBase:number,dataBase:number,
                        resolve:(dll:string,ordinal:number)=>number):LoadedE32{
  const layout=readE32Layout(bytes);
  const {image,payload,importOffset,codeReloc,dataReloc}=layout;
  const {codeOffset,codeSize,dataOffset,dataSize,bssSize}=image;
  const dataLength=dataSize+bssSize;
  if(codeSize+dataLength>maxE32ImageBytes)throw Error('E32 映射大小超过限制');
  if(!address(codeBase) || !address(dataBase) || codeBase%4 || dataBase%4 ||
      codeBase+codeSize>0x100000000 || dataBase+dataLength>0x100000000 ||
      (dataLength && codeBase<dataBase+dataLength && dataBase<codeBase+codeSize))
    throw Error('E32 映射地址无效或区间重叠');
  if(image.flags&0x400)throw Error('尚不支持 E32 命名导出');
  if(image.flags&4 && dataLength && image.dataBase!==dataBase)
    throw Error('E32 固定数据段无法移动');

  const view=new DataView(payload.buffer,payload.byteOffset,payload.byteLength);
  const ranges:[number,number][]=[];
  if(dataSize)ranges.push([dataOffset,dataOffset+dataSize]);
  if(importOffset)ranges.push([importOffset,importOffset+view.getUint32(importOffset-codeOffset,true)]);
  function relocationSection(start:number){
    if(!start)return;
    const pos=start-codeOffset;
    if(start%4 || pos<codeSize || pos+8>payload.length)throw Error('E32 重定位段偏移无效');
    // In relocation sections the size excludes the two header words.
    const size=8+view.getUint32(pos,true);
    if(size%4 || pos+size>payload.length)throw Error('E32 重定位段长度无效');
    ranges.push([start,start+size]);
    return new DataView(payload.buffer,payload.byteOffset+pos,size);
  }
  const codeFixups=relocationSection(codeReloc), dataFixups=relocationSection(dataReloc);
  ranges.sort((a,b)=>a[0]-b[0]);
  for(let i=1;i<ranges.length;i++)
    if(ranges[i][0]<ranges[i-1][1])throw Error('E32 文件区间重叠');

  const code=new Uint8Array(payload.subarray(0,codeSize)), data=new Uint8Array(dataLength);
  if(dataSize)data.set(payload.subarray(dataOffset-codeOffset,dataOffset-codeOffset+dataSize));
  const words=new DataView(code.buffer), reserve=patchSites(codeSize);
  const codeDelta=codeBase-image.codeBase, dataDelta=dataBase-image.dataBase;
  if(codeFixups)relocate(codeFixups,words,reserve,image,codeDelta,dataDelta);
  if(dataFixups)relocate(dataFixups,new DataView(data.buffer,0,dataSize),patchSites(dataSize),
                        image,codeDelta,dataDelta);

  const exports=readExports(layout,words,codeBase,dataBase);
  for(const {offsets} of image.imports){
    for(const offset of offsets){
      if(within(offset,layout.exportStart-codeOffset,4*layout.exportCount))
        throw Error('E32 导入地址与导出表重叠');
      reserve(offset);
    }
  }
  for(const {name,offsets,ordinals} of image.imports){
    for(let i=0;i<offsets.length;i++){
      const offset=offsets[i], ordinal=ordinals[i];
      const addend=image.importFormat==='elf'?words.getUint32(offset,true)>>>16:0;
      const addr=resolve(name,ordinal);
      if(!address(addr) || (!addr && ordinal) || addr+addend>0xffffffff)
        throw Error('E32 无法绑定 '+name+' #'+ordinal);
      words.setUint32(offset,addr?addr+addend:0,true);
    }
  }
  return {image,code,data,entry:codeBase+image.entryPoint,exports};
}
