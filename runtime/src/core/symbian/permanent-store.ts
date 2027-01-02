// SymbianSource persistentstorage/store, U32PERM.H, UT_PERM.CPP and
// UT_DICT.CPP. Small settings use a single 16 KiB frame window. Never
// overwrite a store whose table, layout or stream ranges we cannot decode.
export const limit=32+0x4000;
function crc(bytes:Uint8Array,first:number,end:number,step=1){
  let value=0;
  for(let i=first;i<end;i+=step){
    value^=bytes[i]<<8;
    for(let j=0;j<8;j++)value=(value<<1^(value&0x8000?0x1021:0))&0xffff;
  }
  return value;
}
export function uidCheck(bytes:Uint8Array){
  return crc(bytes,0,12,2)+65536*crc(bytes,1,12,2);
}
export const directUid=0x10000037,permanentUid=0x10000050;
// Free handles are kept oldest first, with the next available one at
// the end. The on-disk linked list has bit 31 set on every free handle.
export interface StoreImage {
  type:[number,number,number];
  root:number;
  streams:Map<number,Uint8Array>;
  free?:number[];
}

export function decodePermanent(bytes:Uint8Array,leave:(code:number)=>never):StoreImage{
  const corrupt=()=>leave(-20);
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  const u32=(offset:number)=>data.getUint32(offset,true);
  const u16=(offset:number)=>data.getUint16(offset,true);
  if(bytes.length>limit)return leave(-5);
  if(bytes.length<44||u32(0)!==permanentUid||u32(12)!==uidCheck(bytes))return corrupt();
  let toc=u32(16)>>>1;
  if(!(u32(16)&1)){
    if(u32(20))return leave(-5); // relocation in progress
    toc=u32(24);
    // A committed TOC may still have the previous backup reference on disk.
    const checked=new Uint8Array(bytes.subarray(16,28));
    new DataView(checked.buffer).setUint32(0,toc*2,true);
    if(crc(checked,0,12)!==u16(28))return corrupt();
  }
  // Physical 32 is logical zero. The TOC pointer skips its 12-byte header.
  const table=toc+20;
  if(table<32||table+12>bytes.length)return corrupt();
  const root=u32(table),count=u32(table+8),length=12+count*5;
  if(root&0x80000000)return leave(-5); // delta TOC
  if(table+length>bytes.length||u16(table-2)!==(0x8000|length))return corrupt();
  const ranges:[number,number][]=[];
  const read=(handle:number)=>{
    const index=handle&0xffffff,entry=table+12+(index-1)*5;
    if(!index||index>count||handle>>>28||bytes[entry]!==handle>>>24)return corrupt();
    const offset=u32(entry+1);
    if(offset===0xffffffff)return new Uint8Array();
    const start=32+offset;
    if(start>=table-2)return corrupt();
    const frame=u16(start-2),size=frame&0x3fff;
    if((frame&0xc000)!==0x4000||!size||start+size>table-2)return corrupt();
    ranges.push([start-2,start+size]);
    return bytes.subarray(start,start+size);
  };
  const streams=new Map<number,Uint8Array>(),links=new Map<number,number>();
  for(let i=1;i<=count;i++){
    const entry=table+12+(i-1)*5,generation=bytes[entry];
    if(generation&0x70)return corrupt();
    const handle=generation*0x1000000+i;
    if(generation&128){links.set(handle,u32(entry+1));continue;}
    streams.set(handle,read(handle));
  }
  const free:number[]=[];
  for(let head=u32(table+4);head;){
    const next=links.get(head);
    if(next===undefined)return corrupt(); // cycle, bad generation or live slot
    links.delete(head);
    free.push(head&0xfffffff);
    head=next;
  }
  if(links.size)return corrupt();
  if(root&&!streams.has(root))return corrupt();
  ranges.sort((a,b)=>a[0]-b[0]);
  for(let i=1;i<ranges.length;i++)if(ranges[i][0]<ranges[i-1][1])return corrupt();
  return {type:[permanentUid,u32(4),u32(8)],root,streams,free:free.reverse()};
}

export function encodePermanent({type,root,streams,free=[]}:StoreImage){
  const count=streams.size+free.length,tocSize=12+5*count;
  let size=32+tocSize;
  for(const value of streams.values())if(value.length)size+=2+value.length;
  if(size>limit||root&&!streams.has(root))return;
  const bytes=new Uint8Array(size),view=new DataView(bytes.buffer);
  const put=(offset:number,value:number)=>view.setUint32(offset,value,true);
  put(0,permanentUid);put(4,type[1]);put(8,type[2]);put(12,uidCheck(bytes));
  const table=size-tocSize,ref=table-20;
  put(16,ref*2);put(24,ref);view.setUint16(28,crc(bytes,16,28),true);
  view.setUint16(table-2,0x8000|tocSize,true);
  put(table,root);put(table+8,count);
  const used=new Set<number>();
  function slot(handle:number){
    const index=handle&0xffffff;
    if(handle!==(handle&0xfffffff)||!index||index>count||used.has(index))return;
    used.add(index);
    return table+12+(index-1)*5;
  }
  let head=0;
  for(const handle of free){
    const entry=slot(handle);
    if(!entry)return;
    bytes[entry]=0x80|(handle>>>24);
    put(entry+1,head);
    head=handle|0x80000000;
  }
  put(table+4,head);
  let offset=30;
  for(const [handle,value] of streams){
    const entry=slot(handle);
    if(!entry)return;
    bytes[entry]=handle>>>24;
    put(entry+1,value.length?offset-30:-1);
    if(value.length){
      view.setUint16(offset,0x4000|value.length,true);
      bytes.set(value,offset+2);offset+=2+value.length;
    }
  }
  return bytes;
}
