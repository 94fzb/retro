import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {IniStores} from '../src/core/symbian/dictionary';
import {FileServer} from '../src/core/symbian/file-server';
import {Heap} from '../src/core/handset/heap';
import {SymbianDrives} from '../src/core/symbian/drives';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const store=RAM_BASE+0x100,second=store+16,writer=second+16,reader=writer+16,buf=RAM_BASE+0x1000;
const uid=0x2000b1a6,sid=0x1234567,key=0xfedcba98;

function volume(packageId=uid,secureId=sid){
  return new SymbianDrives({uid:packageId,name:'Settings',vendor:'Test',version:'1',files:[],warnings:[]},
    {sid:secureId});
}

async function setup(drives=volume()){
  const cpu=await ArmCpu.create(await wasm);
  const des=new Descriptors(cpu),ini=new IniStores(cpu,des,drives);
  const cleanup:number[]=[];
  ini.open(store);
  function call(n:number,a:number,b=0,c=0){
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
    return ini.call(n,p=>cleanup.push(p));
  }
  function write(value:string){
    des.initBuf8(buf,value.length);
    des.write8(buf,value);
    assert.equal(call(174,writer,buf),0);
  }
  function stage(id:number,value:string){
    assert.equal(call(476,writer,store,id),0);
    write(value);
    assert.equal(call(178,writer),0);
    ini.close(writer);
  }
  function read(length:number){
    des.initBuf8(buf,length);
    assert.equal(call(105,reader,buf),0);
    return des.read8(buf);
  }
  return {cpu,des,ini,drives,cleanup,call,write,stage,read};
}

test('ESTOR streams append binary copies and commit separately from their store',async()=>{
  const {ini,drives,call,write,read,cleanup}=await setup();
  ini.open(second);
  assert.equal(call(477,writer,store,key),0);
  write('\0\x80\xff');
  write('A'.repeat(4097));
  assert.equal(call(609,store,key),0);
  assert.equal(call(178,writer),0);
  write('uncommitted');
  ini.close(writer);
  assert.equal(call(609,store,key),1);
  assert.equal(call(609,second,key),0);
  assert.deepEqual(drives.snapshot().files,[]);
  assert.equal(call(475,reader,store,key),0);
  assert.deepEqual(cleanup,[writer,reader]);
  assert.equal(read(3),'\0\x80\xff');
  assert.throws(()=>read(4098),/提前结束/);
  assert.equal(read(4097),'A'.repeat(4097));
  assert.throws(()=>read(1),/提前结束/);
  ini.close(reader);
  assert.equal(call(354,store),0);
  assert.equal(call(609,second,key),1);
  assert.equal(call(474,reader,second,key),0);
  assert.equal(read(3),'\0\x80\xff');
  assert.deepEqual(cleanup,[writer,reader]);
});

test('ESTOR dictionary streams restore SCSU text followed by a rounded REAL32 after reopening',async()=>{
  const {cpu,des,call,drives}=await setup();
  const text='設定 \u0001 Café 🎱';
  des.initBuf16(buf,text.length);des.write16(buf,text);
  assert.equal(call(476,writer,store,key),0);
  assert.equal(call(7,buf,writer),0);
  cpu.reg(3,0x3ff80000);
  assert.equal(call(164,writer,0,1),0); // 1.5 plus one binary64 ULP
  assert.equal(call(178,writer),0);
  assert.equal(call(354,store),0);
  const fresh=await setup();
  fresh.drives.restore(drives.snapshot());
  assert.equal(fresh.call(474,reader,store,key),0);
  fresh.des.initBuf16(buf,text.length-1);
  assert.throws(()=>fresh.call(13,buf,reader),/-9/);
  fresh.des.initBuf16(buf,text.length);
  assert.equal(fresh.call(13,buf,reader),0);
  assert.equal(fresh.des.read16(buf),text);
  assert.equal(fresh.call(98,reader),0x3fc00000);
  assert.throws(()=>fresh.call(98,reader),/提前结束/);
});

test('ESTOR Revert cancels replacement, addition and deletion while an open reader keeps its copy',async()=>{
  const {ini,call,stage,read,drives}=await setup();
  stage(key,'old');
  stage(0,'');
  assert.equal(call(357,store),0);
  assert.equal(call(609,store,0),1);
  assert.equal(call(474,reader,store,0),0);
  assert.equal(read(0),'');
  ini.close(reader);
  stage(key,'new');
  stage(3,'extra');
  assert.equal(call(474,reader,store,key),0);
  assert.equal(call(358,store,0),0);
  assert.equal(call(609,store,0),0);
  assert.throws(()=>call(474,reader+8,store,0),/设置流不存在/);
  assert.equal(call(359,store),0);
  assert.equal(read(3),'new');
  ini.close(reader);
  assert.equal(call(609,store,0),1);
  assert.equal(call(609,store,3),0);
  assert.equal(call(474,reader,store,key),0);
  assert.equal(read(3),'old');
  assert.equal(call(355,store,key),0);
  assert.equal(call(356,store),0);
  assert.equal(call(609,store,key),1);
  assert.equal(call(355,store,key),0);
  assert.equal(call(354,store),0);
  assert.equal(call(609,store,key),0);
  assert.equal(drives.snapshot().files.length,1);
});

test('ESTOR persists only committed settings across restarts and isolates package UID and executable SID',async()=>{
  const {ini,call,stage,drives}=await setup();
  stage(key,'\0\x80\xff');
  call(354,store);
  stage(key,'temporary');
  ini.close(store);
  const saved=drives.snapshot();
  assert.deepEqual(saved.files,[{path:'C:\\private\\01234567\\retro-ini\\fedcba98.bin',base64:'AID/'}]);
  const fresh=await setup();
  assert.equal(fresh.call(609,store,key),0);
  fresh.drives.restore(JSON.parse(JSON.stringify(saved)));
  assert.equal(fresh.call(474,reader,store,key),0);
  assert.equal(fresh.read(3),'\0\x80\xff');
  assert.throws(()=>volume(uid+1).restore(saved),/UID/);
  assert.throws(()=>volume(uid,sid+1).restore(saved),/私有目录/);
});

test('ESTOR rejects missing UIDs, invalid stream addresses and closed or mismatched handles',async()=>{
  const {cpu,ini,call,cleanup,write}=await setup();
  assert.throws(()=>call(475,reader,store,key),/设置流不存在/);
  assert.throws(()=>call(477,RAM_BASE+cpu.size-1,store,key),/越界/);
  assert.equal(call(477,writer,second,key),undefined);
  assert.deepEqual(cleanup,[]);
  assert.equal(call(476,writer,store,key),0);
  assert.equal(call(477,writer,store,key),undefined);
  assert.equal(call(105,writer,buf),undefined);
  write('discard');
  ini.close(writer);
  assert.equal(call(609,store,key),0);
  assert.equal(call(476,writer,store,key),0);
  call(178,writer);
  assert.equal(call(474,reader,store,key),0);
  assert.equal(call(174,reader,buf),undefined);
  assert.equal(call(178,reader),undefined);
  ini.close(store);
  assert.equal(call(178,writer),undefined);
  assert.equal(call(105,reader,buf),undefined);
  assert.equal(call(609,store,key),undefined);
  ini.open(store);
  assert.equal(call(609,store,key),0);
  assert.equal(call(476,writer,store,key),0);
  assert.equal(call(999,store),undefined);
});

test('ESTOR failed reads preserve the stream position and duplicate stores cannot orphan a stream',async()=>{
  const {cpu,ini,call,stage,read}=await setup();
  stage(key,'ab');
  assert.equal(call(474,reader,store,key),0);
  assert.throws(()=>ini.open(store),/已经打开/);
  assert.throws(()=>ini.open(reader),/已经打开/);
  assert.equal(call(476,store,store,key),undefined);
  cpu.u32(buf,0);cpu.u32(buf+4,1);
  assert.throws(()=>call(105,reader,buf),/只读/);
  assert.equal(read(2),'ab');
  ini.close(store);
  ini.open(store);
  assert.equal(call(476,reader,store,key),0);
});

test('ESTOR Commit is atomic when a later setting collides with an installed file',async()=>{
  const drives=new SymbianDrives({uid,name:'Settings',vendor:'Test',version:'1',warnings:[],files:[
    {path:'C:\\private\\01234567\\retro-ini\\2.bin',operation:1,index:0,bytes:Uint8Array.of(7)}
  ]},{sid});
  const {call,stage}=await setup(drives);
  stage(0,'original');
  call(354,store);
  const before=drives.snapshot();
  call(355,store,0);
  stage(1,'new');
  stage(2,'read only');
  assert.throws(()=>call(354,store),/只读/);
  assert.deepEqual(drives.snapshot(),before);
  call(356,store);
  assert.equal(call(609,store,0),1);
  assert.equal(call(609,store,1),0);
  assert.equal(call(609,store,2),1);
});

test('ESTOR bounds live stores and repeated file copies even when streams are closed',async()=>{
  const {ini,call,drives}=await setup();
  for(let i=1;i<32;i++)ini.open(store+256*i);
  assert.throws(()=>ini.open(second),/句柄过多/);
  ini.close(store+256);
  ini.open(second);
  drives.write(drives.privatePath+'retro-ini\\fedcba98.bin',new Uint8Array(1024*1024));
  for(let i=0;i<16;i++){
    assert.equal(call(474,reader,store,key),0);
    ini.close(reader);
  }
  assert.throws(()=>call(474,reader,second,key),/预算/);
});

// Hand-built single-window permanent store. UID 0xff8833 points to a
// four-byte integer. The backup still references the previous TOC.
const original=Uint8Array.from(Buffer.from('50000010e400001078563412a8c953d1'+
  '1e000000000000001d00000093660440cfab34120940023388ff0002000000'+
  '168001000000000000000200000000060000000000000000','hex'));
const settings='C:\\private\\01234567\\Settings',storeId=0x12345678,entryId=0xff8833;
const session=reader+32,path=session+16;
async function fileFixture(initial=original){
  const drives=new SymbianDrives({uid,name:'Settings',vendor:'Test',version:'1',warnings:[],files:[
    {path:settings,operation:1,index:0,bytes:initial},
    {path:'C:\\resource\\locked',operation:1,index:1,bytes:initial},
  ]},{sid});
  const cpu=await ArmCpu.create(await wasm),des=new Descriptors(cpu);
  const fs=new FileServer(cpu,des,drives),heap=new Heap(cpu,buf+0x8000,buf+0x9000);
  const ini=new IniStores(cpu,des,drives,{fs,alloc:n=>heap.alloc(n),free:p=>heap.free(p),
    leave:code=>{throw Error('Leave '+code);},virtual:(_,slot)=>0xf0001000+4*slot});
  const cleanup:number[]=[];
  assert.equal(fs.connect(session),0);
  des.initBuf16(path,256);
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return ini.call(n,p=>cleanup.push(p))!;
  }
  function open(file=settings,id=storeId,n=454){
    des.write16(path,file);
    return call(n,session,path,id);
  }
  return {cpu,des,fs,drives,ini,heap,call,open,cleanup};
}

test('HBufC16 consumes one store record, including empty text, and advances to the next field',async()=>{
  const {ini,call}=await fileFixture();
  const data=Uint8Array.of(0,4,14,78,45,7);
  assert.equal(ini.attach(reader,new Map(),1,false,data),0);
  assert.equal(ini.readHeapText(reader,0),'');
  assert.equal(ini.readHeapText(reader,1),'中');
  assert.equal(call(97,reader),7);
  assert.throws(()=>ini.readHeapText(reader,1),/Leave -25/);
});

test('CDictionaryFileStore reads installed defaults, stages private overrides and reloads committed values',async()=>{
  const {cpu,drives,ini,heap,call,open,cleanup,fs}=await fileFixture();
  const before=heap.left;
  const ptr=open();
  assert.ok(ptr);
  assert.deepEqual(cleanup,[ptr]);
  assert.equal(cpu.u32(cpu.u32(ptr)+4),0xf0001004);
  assert.equal(call(609,ptr,entryId),1);
  assert.equal(call(610,ptr),0);
  assert.equal(call(475,reader,ptr,entryId),0);
  assert.equal(call(96,reader),0x1234abcf);
  assert.throws(()=>call(96,reader),/Leave -25/);
  ini.close(reader);
  assert.throws(()=>open(settings.toUpperCase()),/Leave -14/);
  assert.equal(fs.openReader(settings),-14);
  assert.deepEqual(drives.snapshot().files,[]);
  assert.equal(call(477,writer,ptr,entryId),0);
  assert.equal(call(162,writer,-12),0);
  assert.equal(call(178,writer),0);
  assert.equal(call(168,writer),0);
  assert.deepEqual(drives.snapshot().files,[]);
  assert.equal(call(357,ptr),0);
  assert.equal(call(355,ptr,entryId),0);
  assert.equal(call(610,ptr),1);
  assert.equal(call(359,ptr),0);
  assert.equal(call(610,ptr),0);
  ini.close(ptr);
  assert.equal(heap.left,before);
  assert.deepEqual(drives.read(settings),original);
  const save=drives.snapshot();
  assert.deepEqual(save.files.map(file=>file.path),[drives.privatePath+'retro-dict\\Settings']);
  const next=await fileFixture();
  next.drives.restore(JSON.parse(JSON.stringify(save)));
  const reopened=next.open(settings.toLowerCase(),storeId,453);
  assert.deepEqual(next.cleanup,[]);
  assert.equal(next.call(474,reader,reopened,entryId),0);
  assert.equal(next.call(96,reader),-12);
  next.cpu.reg(0,reopened);
  assert.equal(next.ini.destroy(1),reopened);
  assert.equal(next.heap.left,before);
  assert.equal(next.call(96,reader),undefined);
});

test('CDictionaryFileStore separates files with equal IDs, preserves signed values and rolls back failures',async()=>{
  const {cpu,des,drives,ini,open,call}=await fileFixture();
  const ptr=open('a'),other=open('b');
  assert.equal(call(610,ptr),1);
  assert.equal(call(474,reader,ptr,key),0);
  assert.throws(()=>call(97,reader),/Leave -25/);
  assert.equal(call(112,reader),0);
  assert.equal(call(476,writer,ptr,key),0);
  for(const [n,value] of [[160,-2],[163,243],[161,-100],[166,60000],[167,0x81000000]])
    assert.equal(call(n,writer,value),0);
  assert.equal(call(165,writer,0,0x12345678,0x40000000),0);
  assert.equal(call(178,writer),0);
  assert.equal(call(179,writer),0);
  assert.equal(call(354,ptr),0);
  assert.equal(call(609,other,key),0);
  ini.close(ptr);
  const reopened=open('a');
  assert.equal(call(474,reader,reopened,key),0);
  for(const [n,value] of [[113,-2],[97,243],[95,-100],[100,60000],[101,0x81000000],[99,0x12345678]])
    assert.equal(call(n,reader),value);
  assert.equal(cpu.reg(1),0x40000000);
  const snapshot=drives.snapshot();
  des.initBuf8(buf,16384);des.write8(buf,'x'.repeat(16384));
  assert.equal(call(476,writer,reopened,key),0);
  assert.equal(call(174,writer,buf),0);
  assert.equal(call(178,writer),0);
  assert.equal(call(354,reopened),-40);
  assert.throws(()=>call(357,reopened),/Leave -40/);
  assert.deepEqual(drives.snapshot(),snapshot);
  ini.close(reopened);
  ini.close(other);
});

test('CDictionaryFileStore rejects foreign paths, damaged frames, unknown layouts and invalid handles without writes',async()=>{
  const {drives,fs,open,call,cleanup}=await fileFixture();
  assert.throws(()=>open('C:/private/012345678/Other'),/Leave -21/);
  assert.throws(()=>open('C:/resource/locked'),/Leave -21/);
  assert.throws(()=>open('..\\outside'),/Leave -28/);
  assert.throws(()=>open(settings,storeId+1),/Leave -20/);
  assert.throws(()=>call(454,0,path,storeId),/Leave -8/);
  assert.deepEqual(cleanup,[]);
  assert.deepEqual(drives.snapshot().files,[]);
  const lock=fs.openReader(settings);
  assert.ok(typeof lock!=='number');
  lock.close();
  for(const index of [0,12,28,31,38,43,48,49,61,66]){
    const broken=original.slice();
    broken[index]^=0x10;
    const fresh=await fileFixture(broken);
    assert.throws(()=>fresh.open(),/Leave -20/,'byte '+index);
    assert.deepEqual(fresh.drives.snapshot().files,[]);
    assert.deepEqual(fresh.cleanup,[]);
  }
});
