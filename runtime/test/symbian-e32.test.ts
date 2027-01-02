import assert from 'node:assert/strict';
import test from 'node:test';
import {readE32Image} from '../src/core/symbian/e32';
import {loadE32} from '../src/core/symbian/e32-loader';

const code=156, imports=code+64;
function patch(bytes:Uint8Array,...changes:[number,number][]){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.length);
  for(const [offset,value] of changes)view.setUint32(offset,value,true);
  return bytes;
}

// Synthetic EKA2 image, with two dependencies and an ordinal-zero reference.
function fixture(format:'elf'|'pe'|'pe2'='elf'){
  const bytes=new Uint8Array(imports+64);
  const flags={elf:0x1200002a,pe:0x0200002a,pe2:0x2200002a}[format];
  patch(bytes,[0,0x1000007a],[4,0x100039ce],[8,0xe1234567],[16,0x434f5045],
    [24,0x00020001],[44,flags],[48,64],[56,4096],[60,65536],[64,8192],
    [68,256],[72,4],[76,0x8000],[80,0x400000],[84,2],[96,48],[100,code],
    [108,imports],[122,0x2001],[128,0xe1234567],[132,0x70000001],
    [imports,64],[imports+4,32],[imports+8,2]);
  const block2=imports+(format==='pe2'?12:20);
  patch(bytes,[block2,44],[block2+4,1]);
  if(format==='elf'){
    patch(bytes,[imports+12,8],[imports+16,12],[block2+8,16],
      [code+8,0xabcd0001],[code+12,42],[code+16,0]);
  }else{
    patch(bytes,[code+48,1],[code+52,42],[code+56,0]);
    if(format==='pe')patch(bytes,[imports+12,1],[imports+16,42],[block2+8,0]);
  }
  bytes.set(new TextEncoder().encode('euser.dll'),imports+32);
  bytes.set(new TextEncoder().encode('efsrv[12345678].dll'),imports+44);
  return bytes;
}

test('E32 V decodes an unaligned file view, preserving names and ELF import locations',()=>{
  const file=fixture();
  const storage=new Uint8Array(file.length+5);
  storage.set(file,3);
  const slice=storage.subarray(3,3+file.length);
  assert.deepEqual(readE32Image(slice),{
    kind:'exe',uid1:0x1000007a,uid2:0x100039ce,uid3:0xe1234567,sid:0xe1234567,
    vendorId:0x70000001,moduleVersion:0x00020001,flags:0x1200002a,cpu:'ARMv5',abi:'EABI',
    compression:'none',entryPoint:4,exceptionDescriptor:0,codeBase:0x8000,dataBase:0x400000,
    codeOffset:code,codeSize:64,dataOffset:0,dataSize:0,bssSize:256,stackSize:8192,
    heapMin:4096,heapMax:65536,importFormat:'elf',imports:[
      {name:'euser.dll',ordinals:[1,42],offsets:[8,12]},
      {name:'efsrv[12345678].dll',ordinals:[0],offsets:[16]},
    ],
  });
  assert.deepEqual(slice,file);
});

test('PE and compact PE2 share a contiguous code IAT',()=>{
  for(const format of ['pe','pe2'] as const){
    const image=readE32Image(fixture(format));
    assert.equal(image.importFormat,format);
    assert.deepEqual(image.imports,[
      {name:'euser.dll',ordinals:[1,42],offsets:[48,52]},
      {name:'efsrv[12345678].dll',ordinals:[0],offsets:[56]},
    ]);
  }
  assert.throws(()=>readE32Image(patch(fixture('pe'),[code+52,43])),/IAT/);
  assert.throws(()=>readE32Image(patch(fixture('pe2'),[96,56])),/导入地址/);
});

test('E32 DLLs can omit imports, with independent CPU and ABI flags',()=>{
  const dll=patch(fixture().subarray(0,imports),[0,0x10000079],[44,0x12000023],
    [84,0],[108,0],[122,0x2000]);
  const result=readE32Image(dll);
  assert.equal(result.kind,'dll');
  assert.equal(result.cpu,'ARMv4');
  assert.equal(result.abi,'GCC98r2');
  assert.deepEqual(result.imports,[]);
  assert.equal(readE32Image(patch(dll,[122,0x2002])).cpu,'ARMv6');
});

test('E32 rejects every truncated prefix with a format error',()=>{
  const bytes=fixture();
  for(let i=0;i<bytes.length;i++)
    assert.throws(()=>readE32Image(bytes.subarray(0,i)),/E32/,'length '+i);
});

test('E32 bounds-checks headers, sizes, dependency records and references',()=>{
  const invalid:[number,number,RegExp][]=[
    [0,0x10000079,/UID1/],[16,0,/EPOC/],[122,0x1000,/CPU/],[44,0x0100002a,/EKA2/],
    [44,0x3200002a,/导入格式/],[28,1,/压缩类型/],[100,152,/文件头/],
    [48,0xffffffff,/代码段/],[72,64,/入口/],[72,3,/入口/],[52,16,/数据段/],
    [56,65537,/堆栈/],[92,1,/导出表/],[108,code,/导入段/],[84,0xffffffff,/DLL/],
    [imports,65,/导入段/],[imports+4,64,/名称/],[imports+8,0xffffffff,/数量/],
    [imports+12,64,/导入地址/],[imports+16,1,/导入地址/],[imports+32,47,/名称/],
    [imports+60,0x41414141,/名称不完整/],
  ];
  for(const [offset,value,error] of invalid)
    assert.throws(()=>readE32Image(patch(fixture(),[offset,value])),error,'offset '+offset);
  for(const uid of [0x101f7afc,0x102822aa])
    assert.throws(()=>readE32Image(patch(fixture(),[28,uid],[124,0xffffffff])),/解压大小/);
});

const data=imports+64, codeReloc=data+8, dataReloc=codeReloc+24;
function relocatable(){
  const file=new Uint8Array(dataReloc+20);
  file.set(fixture());
  return patch(file,[52,8],[68,8],[104,data],[112,codeReloc],[116,dataReloc],
    [88,code+28],[92,3],[152,0x03010001], // full bitmap, ordinal 3 absent
    [code+20,0x8004],[code+24,0x400004],[code+28,0x800d],[code+32,0x400008],
    [code+36,0x8004],[data,0x8000],[data+4,0x400000],
    [codeReloc,16],[codeReloc+4,4],[codeReloc+12,16],
    [codeReloc+16,0x20181014],[codeReloc+20,0x3020301c],
    [dataReloc,12],[dataReloc+4,2],[dataReloc+12,12],[dataReloc+16,0x20041000]);
}

const textBase=0x10100000, dataBase=0x40100000;
const bind=(_:string,n:number)=>n?0x70000000+n*4:0;
const word=(bytes:Uint8Array,offset:number)=>new DataView(bytes.buffer,bytes.byteOffset).getUint32(offset,true);

test('E32 loader relocates code and initialized data, zeroes BSS and binds ELF unsigned addends',()=>{
  const file=Buffer.from(relocatable()), original=Buffer.from(file);
  const requests:[string,number][]=[];
  const loaded=loadE32(file,textBase,dataBase,(dll,n)=>{
    requests.push([dll,n]);
    return bind(dll,n);
  });
  assert.deepEqual(file,original);
  assert.equal(loaded.entry,textBase+4);
  assert.deepEqual(loaded.image,readE32Image(original));
  assert.deepEqual(loaded.exports,[textBase+13,dataBase+8,0]);
  assert.deepEqual(requests,[['euser.dll',1],['euser.dll',42],['efsrv[12345678].dll',0]]);
  assert.deepEqual([8,12,16,20,24,28,32].map(i=>word(loaded.code,i)),
    [0x70000004+0xabcd,0x700000a8,0,textBase+4,dataBase+4,textBase+13,dataBase+8]);
  assert.equal(loaded.data.length,16);
  assert.deepEqual([0,4,8,12].map(i=>word(loaded.data,i)),[textBase,dataBase,0,0]);
  // A second instance can be relocated downward independently.
  const second=loadE32(file,0x1000,0x2000,bind);
  assert.deepEqual(second.exports,[0x100d,0x2008,0]);
  assert.equal(word(loaded.code,28),textBase+13);
});

test('PE/PE2 exports use contiguous image offsets and imports use the code IAT',()=>{
  for(const format of ['pe','pe2'] as const){
    const file=patch(fixture(format),[88,code+24],[92,2],[code+24,5],[code+28,68]);
    const result=loadE32(file,textBase,dataBase,bind);
    assert.deepEqual(result.exports,[textBase+5,dataBase+4]);
    assert.deepEqual([24,28,48,52,56].map(i=>word(result.code,i)),
      [textBase+5,dataBase+4,0x70000004,0x700000a8,0]);
  }
});

test('sparse export bitmap fills missing groups and honors the extended header',()=>{
  const file=new Uint8Array(160+64);
  file.set(fixture('pe2').subarray(0,code));
  patch(file,[84,0],[88,160],[92,9],[100,160],[108,0],[152,0x02020002],[156,0xfe]);
  for(let i=0;i<9;i++)patch(file,[160+4*i,4*i]);
  const result=loadE32(file,textBase,dataBase,bind);
  assert.deepEqual(result.exports,[0,4,8,12,16,20,24,28].map(n=>textBase+n).concat(0));
});

test('loader rejects malformed fixups, ambiguous sections and unsupported inputs before resolving',()=>{
  const invalid:[number,number,RegExp][]=[
    [68,0x10000000,/映射大小/],[44,0x1200042a,/命名导出/],[44,0x1200002e,/固定数据段/],
    [152,0x03020001,/导出位图/],[code+28,0x400100,/导出地址/],[104,imports,/区间重叠/],
    [112,code,/重定位段偏移/],[116,dataReloc+4,/重定位段长度/],
    [codeReloc+4,3,/重定位数量/],[codeReloc+8,1,/重定位页/],[codeReloc+12,0,/块长度/],
    [codeReloc+16,0x4014,/重定位类型/],[codeReloc+16,0x10141014,/重复/],
    [codeReloc+16,0x1011,/未对齐/],[dataReloc+16,0x2008,/越界/],
    [imports+12,20,/重复/],[imports+12,28,/导出表重叠/],[imports+16,8,/重复/],
  ];
  for(const [offset,value,error] of invalid){
    const file=patch(relocatable(),[offset,value]);
    assert.throws(()=>loadE32(file,textBase,dataBase,()=>assert.fail()),error,'offset '+offset);
  }
  for(const base of [-4,NaN,0x100000000,0xfffffffc,3,dataBase])
    assert.throws(()=>loadE32(relocatable(),base,dataBase,bind),/映射地址/);
  for(const address of [0,NaN,0.5,-4,0xffffffff])
    assert.throws(()=>loadE32(relocatable(),textBase,dataBase,()=>address),/无法绑定 euser.dll #1/);
});
