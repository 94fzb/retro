import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {IniStores} from '../src/core/symbian/dictionary';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {FileStores} from '../src/core/symbian/file-stores';
import {StreamDictionaries} from '../src/core/symbian/stream-dictionary';
import {decodePermanent,directUid,encodePermanent,permanentUid} from '../src/core/symbian/permanent-store';
import {mbmFile} from '../src/core/symbian/mbm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const uid=0x20000001,session=RAM_BASE+64,name=session+32,stream=name+640,types=stream+16,buf=types+20;
const fail=(n:number):never=>{throw Error('Leave '+n);};
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const bytes=mbmFile({width:1,height:1,mode:7,stride:4},new Uint8Array([1,2,0,0]))!.encode();
  const drives=new SymbianDrives({uid,name:'Test',vendor:'Test',version:'1',warnings:[],files:[
    {path:'C:\\resource\\test.mbm',operation:1,index:0,bytes},
    {path:'C:\\system\\apps\\Demo\\settings',operation:1,index:1,bytes},
    {path:'E:\\system\\apps\\Demo\\settings',operation:1,index:2,bytes},
    {path:'C:\\system\\data\\settings',operation:1,index:3,bytes},
  ]});
  const fs=new FileServer(cpu,des,drives),heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const host={fs,alloc:(n:number)=>heap.alloc(n),free:(p:number)=>heap.free(p,0),leave:fail,virtual:(_:string,n:number)=>n};
  const link={calls:[372,373,365,430].map(ordinal=>({library:'estor.dll',identity:'estor.dll',ordinal})),virtual:host.virtual};
  const ini=new IniStores(cpu,des,drives,host),cleanup:number[]=[];
  const push=(p:number)=>cleanup.push(p);
  const stores=new FileStores(cpu,fs,link,host.alloc,host.free,fail,push,push,ini);
  const dictionaries=new StreamDictionaries(cpu,host.alloc,host.free,host.virtual,push,fail,n=>ini.call(n,push));
  const call=(n:number,a=0,b=0,c=0,d=0)=>{
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    return (n<0?stores.virtual(-n):n>=395&&n<=404||n>=615&&n<=617?
      dictionaries.call(n):stores.call(n)??ini.call(n,push))!;
  };
  assert.equal(fs.connect(session),0);
  des.initBuf16(name,256);
  des.write16(name,'example');
  function buffer(slot:number,ptr=cpu.u32(stream),mark=0,origin=0,delta=0){
    cpu.reg(0,ptr);cpu.reg(1,mark);cpu.reg(2,origin);cpu.reg(3,delta);
    return ini.buffer(slot);
  }
  return {cpu,des,drives,heap,cleanup,call,stores,buffer};
}

test('CStreamDictionary serializes UID mappings at the stream cursor and enforces the table limit',async()=>{
  const {call,cpu,heap,cleanup}=await setup();
  const store=call(44,session,name,0x200,TRAP_BASE+8),id=call(411,stream,store);
  const dict=call(397);
  assert.deepEqual(cleanup,[dict]);
  assert.equal(call(617,dict),1);
  for(let i=0;i<128;i++)call(399,dict,0xf0000000+i,123+i);
  call(399,dict,0xf0000000,0x12345678);
  call(160,stream,17);
  assert.equal(call(615,dict,stream),0);
  assert.deepEqual([cpu.reg(0),cpu.reg(1)],[dict,stream]);
  call(160,stream,2);call(167,stream,uid);call(167,stream,0); // null stream ID
  call(160,stream,1);call(160,stream,64); // 4096 entries, no body
  call(178,stream);call(168,stream);
  call(-13,store,id);call(-9,store);call(-1,store);
  assert.equal(call(402,dict),0);
  assert.ok(!heap.allocations.has(dict));
  const read=call(27,session,name,0,TRAP_BASE+4),fresh=call(396);
  call(384,stream,read,id);
  assert.equal(call(160,stream,0),undefined);
  assert.equal(call(113,stream),17);
  assert.equal(call(395,fresh,stream),0);
  assert.equal(call(617,fresh),0);
  assert.equal(call(616,fresh,0xf0000000),0x12345678);
  assert.equal(call(616,fresh,0xf000007f),250);
  const before=heap.allocations.size;
  for(const error of [/Leave -20/,/Leave -25/]){
    assert.throws(()=>call(395,fresh,stream),error);
    assert.deepEqual([cpu.reg(0),cpu.reg(1)],[fresh,stream]);
    assert.equal(heap.allocations.size,before);
    assert.equal(call(616,fresh,0xf0000000),0x12345678);
  }
  call(398,fresh,0xf0000000);call(399,fresh,0xf000007f,0);
  assert.equal(call(616,fresh,0xf0000000),0);
  assert.equal(call(616,fresh,0xf000007f),0);
  for(let i=126;i<4096;i++)call(399,fresh,i,5);
  assert.throws(()=>call(399,fresh,4096,5),/Leave -40/);
  assert.equal(call(399,fresh,4095,10),0);
  call(112,stream);call(-1,read);call(402,fresh);
});

for(const layout of [permanentUid,directUid]){
  test('CFileStore '+layout.toString(16)+' writes a committed root and reopens through the original stream API',async()=>{
    const {cpu,des,drives,call,cleanup,heap}=await setup();
    const create=TRAP_BASE+(layout===directUid?8:12),open=TRAP_BASE+(layout===directUid?4:0);
    assert.throws(()=>call(34,session,name,0,open),/Leave -1$/);
    assert.deepEqual(cleanup,[]);
    cpu.u32(buf,0xe51ff004);cpu.u32(buf+4,create);
    const ptr=call(48,session,name,0x200,buf);
    assert.deepEqual(cleanup,[ptr]);
    assert.equal(call(-14,ptr),layout);
    assert.equal(cpu.u32(ptr+4),0);
    cpu.u32(types,layout);cpu.u32(types+4,0x20000002);cpu.u32(types+8,uid);
    assert.equal(call(45,ptr,types),0);
    assert.equal(cpu.u32(ptr+60),layout);
    assert.throws(()=>call(34,session,name,0,open),/Leave -14/);
    const id=call(413,stream,ptr);
    assert.equal(id,layout===directUid?20:1);
    assert.deepEqual(cleanup,[ptr,stream]);
    assert.equal(call(3,12,-15,stream),0);
    assert.equal(call(167,stream,0xdeadbeef),0);
    des.initBuf16(buf,16);des.write16(buf,'你好');
    assert.equal(call(176,stream,buf),0);
    assert.equal(call(178,stream),0);
    assert.equal(call(168,stream),0);
    assert.equal(call(-13,ptr,id),0);
    assert.equal(cpu.u32(ptr+4),id);
    assert.deepEqual(drives.snapshot().files,[]);
    assert.equal(call(-9,ptr),0);
    const saved=drives.snapshot();
    assert.equal(saved.files.length,1);
    if(layout===permanentUid){
      const image=decodePermanent(drives.read(drives.privatePath+'example')!,fail);
      assert.equal(image.root,id);
      assert.equal(image.streams.get(id)?.length,16);
    }
    assert.equal(call(-1,ptr),0);
    assert.equal(heap.allocations.has(ptr),false);
    const fresh=await setup();
    fresh.drives.restore(JSON.parse(JSON.stringify(saved)));
    const read=fresh.call(34,session,name,0,open);
    assert.equal(fresh.cpu.u32(read+4),id);
    assert.equal(fresh.cpu.u32(read+68),uid);
    assert.throws(()=>fresh.call(413,stream,read),/Leave -21/);
    assert.equal(fresh.call(385,stream,read,id),0);
    assert.equal(fresh.call(15,buf,stream),0);
    assert.equal(fresh.cpu.u32(buf),12);
    assert.equal(fresh.cpu.u32(buf+4)|0,-15);
    assert.equal(fresh.call(101,stream),0xdeadbeef);
    fresh.des.initBuf16(buf,4);
    assert.throws(()=>fresh.call(110,stream,buf,3),/Leave -25/);
    assert.equal(fresh.call(110,stream,buf,2),0);
    assert.equal(fresh.des.read16(buf),'你好');
    fresh.stores.close(stream);
    assert.equal(fresh.call(-1,read),0);
  });
}

test('a permanent store can set its pending root before writing, without publishing a cancelled stream',async()=>{
  const {cpu,call,stores}=await setup();
  const ptr=call(48,session,name,0x200,TRAP_BASE+12);
  const cancelled=call(413,stream,ptr);
  assert.throws(()=>call(-13,ptr,cancelled+1),/Leave -1$/);
  assert.equal(call(-13,ptr,cancelled),0);
  assert.equal(call(149,ptr),-14);
  stores.close(stream);
  assert.equal(call(149,ptr),-1);
  const id=call(413,stream,ptr);
  assert.notEqual(id,cancelled);
  assert.equal(call(-13,ptr,id),0);
  call(167,stream,88);call(178,stream);call(168,stream);
  assert.equal(call(149,ptr),0);
  call(-1,ptr);
  const read=call(34,session,name,0,TRAP_BASE);
  assert.equal(cpu.u32(read+4),id);
  call(384,stream,read,id);
  assert.equal(call(101,stream),88);
});

test('CFileStore recognizes a read-only packaged MBM and cannot create a writable alias',async()=>{
  const {call,cpu,des,drives}=await setup();
  des.write16(name,'C:\\resource\\test.mbm');
  assert.throws(()=>call(34,session,name,0,TRAP_BASE),/Leave -5/);
  assert.throws(()=>call(48,session,name,0x200,TRAP_BASE+8),/Leave -21/);
  const ptr=call(33,session,name,0);
  assert.equal(call(-14,ptr),directUid);
  assert.equal(call(384,stream,ptr,cpu.u32(ptr+4)),0);
  assert.equal(call(96,stream),1);
  const bitmap=call(96,stream);
  assert.equal(bitmap,20);
  call(112,stream);
  call(384,stream,ptr,bitmap);
  assert.equal(call(96,stream),44);
  call(-1,ptr);
  assert.equal(call(96,stream),undefined);
  assert.deepEqual(drives.snapshot().files,[]);
});

test('CFileStore keeps legacy application defaults immutable and reopens a same-drive private copy',async()=>{
  const {call,des,drives}=await setup();
  for(const drive of ['C','E']){
    const path=drive+':\\system\\apps\\Demo\\settings',original=drives.read(path);
    des.write16(name,path.toUpperCase());
    const store=call(27,session,name,0x200,TRAP_BASE+4);
    assert.throws(()=>call(27,session,name,0,TRAP_BASE+4),/Leave -14/);
    const id=call(411,stream,store);
    call(167,stream,88);call(178,stream);call(168,stream);
    call(-13,store,id);call(-9,store);call(-1,store);
    assert.equal(drives.stat(path).readOnly,true);
    assert.deepEqual(drives.read(path),original);
    const fresh=await setup();
    fresh.drives.restore(JSON.parse(JSON.stringify(drives.snapshot())));
    fresh.des.write16(name,path);
    const read=fresh.call(27,session,name,0,TRAP_BASE+4);
    assert.equal(fresh.cpu.u32(read+4),id);
    fresh.call(384,stream,read,id);
    assert.equal(fresh.call(101,stream),88);
    fresh.call(-1,read);
    assert.deepEqual(fresh.drives.read(path),original);
  }
  assert.equal(drives.snapshot().files.length,2);
  des.write16(name,'C:\\system\\data\\settings');
  assert.throws(()=>call(27,session,name,0x200,TRAP_BASE+4),/Leave -21/);
});

test('CFileStore rejects malformed stores, foreign profiles and unsupported factories without overwriting files',async()=>{
  const {drives,call,des,cpu}=await setup();
  drives.write(drives.privatePath+'example',Uint8Array.of(1,2,3));
  assert.throws(()=>call(34,session,name,0,TRAP_BASE),/Leave -20/);
  assert.throws(()=>call(40,session,name,0x200,TRAP_BASE+12),/Leave -11/);
  cpu.u32(buf,0);
  assert.equal(call(48,session,name,0x200,buf),undefined);
  des.write16(name,'C:\\private\\20000002\\secret');
  assert.throws(()=>call(33,session,name,0),/Leave -21/);
  assert.deepEqual(drives.read(drives.privatePath+'example'),Uint8Array.of(1,2,3));
});

test('CFileStore reverts uncommitted permanent streams and rejects stale writers',async()=>{
  const {call,cpu}=await setup();
  const ptr=call(44,session,name,0x200,TRAP_BASE+12);
  const id=call(411,stream,ptr);
  call(167,stream,88);call(178,stream);call(168,stream);
  call(-13,ptr,id);
  assert.equal(call(149,ptr),0);
  const pending=call(413,stream,ptr);
  call(167,stream,99);call(178,stream);
  call(-13,ptr,pending);
  assert.equal(call(151,ptr),0);
  assert.equal(cpu.u32(ptr+4),id);
  assert.equal(call(178,stream),undefined);
  assert.throws(()=>call(384,stream,ptr,pending),/Leave -1/);
  call(384,stream,ptr,id);
  assert.equal(call(101,stream),88);
});

async function permanent(){
  const fixture=await setup(),{call}=fixture;
  const ptr=call(44,session,name,0x200,TRAP_BASE+12);
  const id=call(411,stream,ptr);
  call(167,stream,0x12345678);call(167,stream,0x80000001);
  call(178,stream);call(168,stream);
  call(-13,ptr,id);
  assert.equal(call(149,ptr),0);
  return {...fixture,ptr,id};
}

test('permanent ReplaceLC truncates on stream commit and persists only at the store boundary',async()=>{
  const {call,cpu,ptr,id,cleanup,drives,stores}=await permanent();
  const before=drives.snapshot();
  assert.throws(()=>call(415,stream,ptr,0),/Leave -1$/);
  assert.equal(call(415,stream,ptr,id),0);
  assert.deepEqual(cleanup,[stream]);
  call(167,stream,99);
  assert.equal(call(149,ptr),-14);
  assert.throws(()=>call(-9,ptr),/Leave -14/);
  assert.throws(()=>call(411,stream+8,ptr),/Leave -14/);
  assert.throws(()=>call(152,ptr,id),/Leave -14/);
  stores.close(stream);
  assert.equal(cpu.u32(stream),0);
  assert.equal(call(384,stream,ptr,id),0);
  assert.equal(call(101,stream),0x12345678);
  call(112,stream);
  assert.equal(call(414,stream,ptr,id),0);
  call(167,stream,42);call(178,stream);
  assert.throws(()=>call(414,stream+8,ptr,id),/Leave -14/);
  call(168,stream);
  assert.deepEqual(drives.snapshot(),before);
  assert.equal(call(384,stream,ptr,id),0);
  assert.equal(call(101,stream),42);
  assert.throws(()=>call(101,stream),/Leave -25/);
  call(112,stream);
  assert.equal(call(-9,ptr),0);
  call(-1,ptr);
  const reopened=call(27,session,name,0,TRAP_BASE);
  assert.equal(cpu.u32(reopened+4),id);
  for(const op of [408,409,414,415])assert.throws(()=>call(op,stream,reopened,id),/Leave -21/);
  for(const op of [152,153,155,436])assert.throws(()=>call(op,reopened,id),/Leave -21/);
  call(384,stream,reopened,id);
  assert.equal(call(101,stream),42);
  assert.throws(()=>call(101,stream),/Leave -25/);
});

test('fixed-length OpenL preserves the suffix, rejects overflow and shares the MStreamBuf cursor',async()=>{
  const {call,cpu,ptr,id,cleanup,buffer,heap}=await permanent();
  assert.equal(call(409,stream,ptr,id),0);
  assert.deepEqual(cleanup,[stream]);
  const writer=cpu.u32(stream);
  assert.equal(cpu.u32(cpu.u32(writer)+32),8);
  assert.equal(buffer(8,writer,0,2),8);
  assert.equal(buffer(8,writer,2,1),0);
  call(167,stream,77);
  assert.throws(()=>call(3,1,2,stream),/Leave -9$/);
  assert.equal(buffer(8,writer,2,1),4);
  assert.equal(buffer(1,writer),0);
  assert.equal(buffer(0,writer),0);
  assert.ok(!heap.allocations.has(writer));
  assert.equal(buffer(8,writer,0,2),undefined);
  call(384,stream,ptr,id);
  const reader=cpu.u32(stream);
  assert.equal(buffer(8,reader,0,2),8);
  assert.equal(call(101,stream),77);
  assert.equal(buffer(8,reader,1,1),4);
  assert.equal(buffer(2,reader,buf,8),4);
  assert.equal(cpu.u32(buf),0x80000001);
  assert.throws(()=>buffer(8,reader,2,0),/Leave -6/);
  assert.throws(()=>buffer(8,reader,1,2,1),/Leave -25/);
  assert.equal(buffer(8,reader,1,2,-4),4);
  assert.equal(call(101,stream),0x80000001);
  call(112,stream);
  call(408,stream,ptr,id);
  assert.equal(buffer(5,cpu.u32(stream),buf,4),0);
  call(178,stream);call(168,stream);
  call(151,ptr);
  call(384,stream,ptr,id);
  assert.equal(call(101,stream),0x12345678);
  call(-1,ptr);
  assert.equal(heap.allocations.size,0);
});

test('deleted and abandoned stream slots retain their generations on disk and roll back safely',async()=>{
  const {call,ptr,id,cpu}=await permanent();
  const second=call(-3,ptr),third=call(436,ptr);
  assert.deepEqual([second,third],[2,3]);
  assert.equal(call(152,ptr,0),0);
  assert.equal(call(152,ptr,second),0);
  assert.throws(()=>call(152,ptr,second),/Leave -1$/);
  assert.equal(call(150,ptr,second),0);
  const pending=call(411,stream,ptr);
  assert.equal(pending,0x01000002);
  call(168,stream); // no CommitL, return slot to the free list
  assert.throws(()=>call(384,stream,ptr,pending),/Leave -1$/);
  assert.equal(call(-4,ptr,third),0);
  call(-9,ptr);call(-1,ptr);
  const read=call(27,session,name,0x200,TRAP_BASE);
  assert.equal(cpu.u32(read+4),id);
  assert.equal(call(436,read),0x01000003);
  assert.equal(call(436,read),0x02000002);
  assert.throws(()=>call(414,stream,read,second),/Leave -1$/);
  call(152,read,id);
  assert.equal(call(149,read),-1);
  call(151,read);
  assert.equal(call(436,read),0x01000003);
  call(384,stream,read,id);
  assert.equal(call(101,stream),0x12345678);
});

test('permanent free links reject cycles, orphaned slots, duplicated indices and live references',()=>{
  const image={type:[permanentUid,0,0] as [number,number,number],root:1,
    streams:new Map([[1,Uint8Array.of(8)]]),free:[0x0f000002,3]};
  const bytes=encodePermanent(image)!;
  assert.deepEqual(decodePermanent(bytes,fail),image);
  assert.equal(encodePermanent({...image,free:[2,0x01000002]}),undefined);
  const toc=bytes.length-27;
  for(const [off,value] of [[4,0],[4,1],[4,0x81000003],[23,0x80000003],[18,0x80000003]]){
    const corrupt=bytes.slice();
    new DataView(corrupt.buffer).setUint32(toc+off,value,true);
    assert.throws(()=>decodePermanent(corrupt,fail),/Leave -20/);
  }
});

test('reclamation measures obsolete bytes and compaction repacks only a closed committed store',async()=>{
  const {call,ptr,id,drives}=await permanent();
  const file=drives.privatePath+'example';
  call(-1,ptr);
  const packed=drives.read(file)!;
  const padded=new Uint8Array(packed.length+70);
  padded.set(packed);
  drives.write(file,padded);
  const read=call(27,session,name,0x200,TRAP_BASE);
  call(384,stream,read,id);
  assert.throws(()=>call(153,read),/Leave -14/);
  call(112,stream);
  call(414,stream,read,id);call(178,stream);call(168,stream);
  assert.throws(()=>call(155,read),/Leave -18/);
  call(151,read);
  assert.equal(call(155,read),70);
  assert.deepEqual(drives.read(file),padded);
  assert.equal(call(153,read),70);
  assert.deepEqual(drives.read(file),packed);
  assert.equal(call(155,read),0);
  call(-1,read);
  const direct=call(44,session,name,0x200,TRAP_BASE+8);
  for(const op of [152,153,155,436])assert.throws(()=>call(op,direct,20),/Leave -5/);
  for(const op of [408,414])assert.throws(()=>call(op,stream,direct,20),/Leave -5/);
});
