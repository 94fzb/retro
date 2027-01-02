import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {deflateSync} from 'node:zlib';
import {archive} from './fixtures/jar';
import {readArchive} from '../src/core/handset/archive';
import {crc32} from '../src/core/handset/crc32';
import {Heap} from '../src/core/handset/heap';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {CommandLines} from '../src/core/symbian/command-line';
import {FeatureDiscovery} from '../src/core/symbian/features';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {Ezlib} from '../src/core/symbian/ezlib';
import {FileServer} from '../src/core/symbian/file-server';
import {Lights} from '../src/core/symbian/lights';
import {AlarmClient} from '../src/core/symbian/alarm-client';
import {Favourites} from '../src/core/symbian/favourites';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';
import {InstallerClient} from '../src/core/symbian/swinst';
import {bindRequests,pending,RequestSignals} from '../src/core/symbian/request-status';
import {Regions} from '../src/core/symbian/regions';
import {hasHandler} from '../src/core/symbian/services';
import {ZipFiles} from '../src/core/symbian/zip-file';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const a=RAM_BASE+128,b=a+256,c=b+256,d=c+256;
const exe='C:\\sys\\bin\\Demo.exe';
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+524288);
  const alloc=(n:number)=>heap.alloc(n);
  const free=(p:number)=>heap.free(p);
  function regs(...params:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,params[i]??0);
  }
  const leave=(reason:number):never=>{throw Error('leave '+reason);};
  const virtual=(_:string,n:number)=>TRAP_BASE+4*n;
  return {cpu,des,heap,alloc,free,regs,leave,virtual};
}

test('feature discovery shares supported IDs and respects the NewLC cleanup contract',async()=>{
  const {cpu,heap,alloc,free,regs,virtual,leave}=await setup();
  const pushed:number[]=[],available=0xf0020001;
  const api=new FeatureDiscovery(cpu,alloc,free,virtual,p=>pushed.push(p),leave,new Set([available]));
  const initial=heap.left;
  function query(n:number,...args:number[]){
    assert(hasHandler('featdiscovery.dll',n));
    regs(...args);
    return api.call('featdiscovery.dll',n);
  }
  assert.equal(query(1,available),1);
  assert.equal(query(13,available+1),0);
  const one=query(2)!,two=query(3)!;
  assert.deepEqual(pushed,[two]);
  assert.equal(cpu.u32(cpu.u32(two)+4),virtual('CFeatureDiscovery',1));
  assert.equal(query(4,one,available),1);
  assert.equal(query(16,two,available+1),0);
  for(const ptr of [two,one]){
    regs(ptr);
    assert.equal(api.call('CFeatureDiscovery',1),0);
    assert.equal(query(4,ptr,available),undefined);
  }
  assert.equal(heap.left,initial);
});

test('empty alarm service keeps each request pending until its session cancels or closes',async()=>{
  const {cpu,regs}=await setup();
  let id=0;
  const alarms=new AlarmClient(cpu,()=>++id);
  regs(a);
  assert.equal(alarms.call(6),a);
  assert.equal(alarms.call(5),0);
  regs(a,b,c);
  assert.equal(alarms.call(1),0);
  assert.equal(cpu.u32(b),0x80000001);
  assert.equal(alarms.call(28),0);
  assert.equal(cpu.u32(b)|0,-3);
  alarms.call(1);
  assert.equal(alarms.close(cpu.u32(a)),true);
  assert.equal(cpu.u32(b)|0,-3);
  alarms.call(1);
  assert.equal(cpu.u32(b)|0,-8);
});

test('normal and silent launchers reject package operations and signal each asynchronous request once',async()=>{
  const {cpu,regs,alloc,virtual}=await setup();
  const api=new InstallerClient(cpu,alloc,virtual),signals=new RequestSignals();
  bindRequests(cpu,()=>signals);
  function invoke(n:number,...args:number[]){
    assert.ok(hasHandler('swinstcli.dll',n));
    regs(...args);
    return api.call('swinstcli.dll',n);
  }
  for(const [ptr,ctor,size,slot,uid] of [[a,25,36,2,0x102071c1],[b,32,40,6,0x102072f0]]){
    cpu.fill(ptr-4,0xab,size+8);
    assert.equal(invoke(ctor,ptr),ptr);
    assert.equal(cpu.u32(ptr-4),0xabababab);
    assert.equal(cpu.u32(ptr+size),0xabababab);
    assert.ok(cpu.read(ptr+4,size-4).every(byte=>byte===0));
    const table=cpu.u32(ptr);
    assert.equal(cpu.u32(table+8),virtual('RSWInstLauncher',slot));
    assert.equal(api.call('RSWInstLauncher',slot),uid);
    assert.equal(invoke(ctor+1,ptr),ptr);
    assert.equal(cpu.u32(ptr),table);
    assert.throws(()=>invoke(ctor,RAM_BASE+cpu.size-size+4),/越界/);
    assert.equal(invoke(1,ptr),0);
    for(const n of ptr===a?[6,7,8,9,11,12,14,29,31]:[19,20,21,22,24,36])
      assert.equal(invoke(n,ptr,0),-5);
    assert.equal(signals.take(),false);
    for(const n of ptr===a?[2,3,4,5,10,30]:[15,16,17,18,23,37]){
      cpu.u32(c,pending);cpu.u32(c+4,3);
      assert.equal(invoke(n,ptr,c),0);
      assert.equal(cpu.u32(c)|0,-5);
      assert.equal(cpu.u32(c+4),1);
      assert.equal(signals.take(),true);
      assert.equal(signals.take(),false);
    }
    cpu.u32(ptr+4,42);cpu.u32(ptr+24,1);
    assert.equal(invoke(13,ptr),0);
    assert.equal(cpu.u32(ptr+4),0);
    assert.equal(cpu.u32(ptr+24),0);
    assert.equal(cpu.u32(ptr),table);
    assert.equal(cpu.u32(ptr+size),0xabababab);
  }
  assert.notEqual(cpu.u32(a),cpu.u32(b));
  cpu.u32(c,pending);
  assert.equal(invoke(2,d,c),undefined);
  assert.equal(cpu.u32(c),pending);
  assert.equal(signals.take(),false);
});

async function favouritesSetup(){
  const setupData=await setup();
  const {cpu,regs,alloc,free,leave,virtual,des}=setupData;
  let id=0;
  const pushed:number[]=[];
  const fixed=new FixedArrays(cpu,alloc,free,leave,virtual,des);
  const api=new Favourites(cpu,des,fixed,()=>++id,alloc,free,virtual,p=>pushed.push(p),leave);
  function call(n:number,...args:number[]){
    assert.ok(hasHandler('favouritesengine.dll',n));
    regs(...args);
    return api.call(n);
  }
  return {...setupData,fixed,api,pushed,call};
}

test('browser favourites are empty and read-only, with database handles scoped to their session',async()=>{
  const {cpu,des,regs,api,call,fixed,virtual,alloc,heap}=await favouritesSetup();
  const second=a+8,saved=b+8;
  des.initBuf16(c,64);des.write16(c,'Other');
  assert.equal(call(23,b,a,c),-8);
  assert.equal(call(69,a),0);
  assert.equal(call(69,a),-14);
  assert.equal(call(69,second),0);
  assert.equal(call(23,b,a,c),-1);
  des.write16(c,'BrowserBookmarks');
  assert.equal(call(23,b,a,c),0);
  assert.equal(call(23,b,a,c),-14);
  des.write16(c,'browsersavedpages');
  assert.equal(call(23,saved,second,c),0);
  const list=alloc(24);
  assert.equal(call(74,list,17),list);
  assert.equal(cpu.reg(1),17);
  assert.equal(cpu.u32(cpu.u32(list)+4),virtual('favouritesengine.dll',76));
  assert.equal(call(28,b,list),0);
  regs(list);assert.equal(fixed.call(246),0);
  const item=call(41)!;
  assert.equal(call(21,b,item),-21);
  assert.equal(call(21,b,list),-6);
  assert.equal(call(28,b,item),-6);
  cpu.u32(d,item);regs(list,0,d);
  assert.equal(fixed.call(250),0);
  assert.equal(call(28,b,list),0);
  regs(list);assert.equal(fixed.call(246),1);
  assert.equal(fixed.pointerAt(list,0),item);
  assert.equal(api.close(cpu.u32(a)),true);
  assert.equal(api.close(cpu.u32(a)),false);
  assert.equal(call(28,b,list),-8);
  assert.equal(call(21,b,item),-8);
  assert.equal(call(28,saved,list),0);
  assert.equal(call(63,saved),0);
  assert.equal(cpu.u32(saved),0);
  assert.equal(cpu.u32(saved+4),0);
  assert.equal(call(63,saved),0);
  assert.equal(call(28,saved,list),-8);
  assert.equal(call(76,list),0);
  assert.equal(fixed.pointerAt(list,0),undefined);
  assert.equal(heap.allocations.has(list),false);
  assert.equal(heap.allocations.has(item),false);
  assert.equal(call(48,item),undefined);
  assert.equal(call(76,list),undefined);
  assert.equal(call(75,d),d);
  assert.equal(call(77,d),d);
});

test('favourite items copy bounded names and URLs and leave prior values intact on overflow',async()=>{
  const {cpu,des,call,heap,pushed,virtual,free}=await favouritesSetup();
  const item=call(42)!;
  assert.deepEqual(pushed,[item]);
  assert.equal(cpu.u32(cpu.u32(item)+4),virtual('favouritesengine.dll',48));
  assert.equal(call(40,item,77),0);
  assert.equal(call(97,item),77);
  for(const type of [1,2]){
    assert.equal(call(44,item,type),0);
    assert.equal(call(104,item),Number(type===1));
    assert.equal(call(105,item),Number(type===2));
  }
  assert.equal(call(44,item,3),undefined);
  assert.equal(call(102,item),2);
  des.initBuf16(c,1025);
  for(const [set,get,limit] of [[46,101,50],[45,100,1024]]){
    const value='中'.repeat(limit);
    des.write16(c,value);
    assert.equal(call(set,item,c),0);
    des.write16(c,value+'a');
    assert.throws(()=>call(set,item,c),/leave -22/);
    assert.equal(call(get,b,item),b);
    assert.equal(des.read16(b),value);
  }
  assert.equal(call(48,item),0);
  assert.equal(heap.allocations.has(item),false);
  assert.equal(call(100,b,item),undefined);
  const other=call(41)!;
  assert.equal(call(49,other),other);
  assert.equal(call(97,other),undefined);
  assert.equal(heap.allocations.has(other),true);
  free(other);
});

test('virtual phone light reservations and timers remain scoped to one guest',async()=>{
  const {cpu,alloc,free,regs,leave,virtual}=await setup();
  let time=5;
  const lights=new Lights(cpu,alloc,free,virtual,()=>{},leave,()=>time);
  const one=lights.call('hwrmlightclient.dll',1)!,two=lights.call('hwrmlightclient.dll',2)!;
  function slot(ptr:number,n:number,...args:number[]){
    regs(ptr,...args);
    return lights.call('CHWRMLight',n);
  }
  assert.equal(slot(one,16),3);
  assert.equal(slot(one,3,1),0);
  assert.throws(()=>slot(two,6,3),/leave -14/);
  assert.throws(()=>slot(one,6,4),/leave -5/);
  assert.equal(slot(one,13,1,60),0);
  assert.equal(slot(two,15,1),2);
  assert.equal(slot(two,15,2),1);
  time+=60;
  assert.equal(slot(two,15,1),1);
  slot(one,1);
  assert.equal(slot(two,3,1),0);
});

test('direct launches expose guest EXE only and own command line descriptor copies',async()=>{
  const {cpu,des,heap,alloc,free,regs,leave,virtual}=await setup();
  const pushed:number[]=[];
  const lines=new CommandLines(cpu,des,exe,alloc,free,virtual,p=>pushed.push(p),leave);
  const call=(library:'bafl.dll'|'apparc.dll',n:number,...args:number[])=>{
    regs(...args);
    assert.ok(hasHandler(library,n));
    return lines.call(library,n)!;
  };
  const argc=call('bafl.dll',221);
  assert.deepEqual(pushed,[argc]);
  assert.equal(cpu.u32(cpu.u32(argc)+4),virtual('bafl.dll',222));
  assert.equal(call('bafl.dll',350,argc),1);
  assert.equal(call('bafl.dll',349,a,argc,0),a);
  assert.equal(des.read16(a),exe);
  assert.throws(()=>call('bafl.dll',349,a,argc,1),/越界/);
  assert.equal(call('apparc.dll',243,b),0);
  const cmd=cpu.u32(b);
  call('apparc.dll',137,c,cmd);
  assert.equal(des.read16(c),'');
  des.initBuf16(d,40);des.write16(d,'文档');
  call('apparc.dll',59,cmd,d);
  des.write16(d,'overwritten');
  call('apparc.dll',137,c,cmd);
  assert.equal(des.read16(c),'文档');
  call('apparc.dll',68,cmd);
  call('bafl.dll',222,argc);
  assert.equal(heap.allocations.size,0);
});

test('regions clip the union without overdraw, copy, translate and reject fixed-list overflow',async()=>{
  const {cpu,heap,alloc,free,regs}=await setup();
  const regions=new Regions(cpu,alloc,free);
  function call(n:number,...args:number[]){regs(...args);return regions.call(n);}
  function rect(...values:number[]){values.forEach((v,i)=>cpu.u32(b+i*4,v));return b;}
  function bounds(p:number){
    assert.equal(call(1829,c,p),c);
    return [0,4,8,12].map(k=>cpu.u32(c+k)|0);
  }
  call(1146,a);
  call(1188,a,rect(0,0,8,6));
  call(1188,a,rect(4,0,10,6));
  assert.equal(cpu.u32(a),2);
  assert.deepEqual(bounds(a),[0,0,10,6]);
  call(1190,a,rect(1,2,7,5));
  assert.deepEqual(bounds(a),[1,2,7,5]);
  call(1146,d);call(1180,d,a);call(1187,d,-2,3);
  assert.deepEqual(bounds(d),[-1,5,5,8]);
  assert.deepEqual(bounds(a),[1,2,7,5]);
  assert.equal(call(1832,a,rect(7,3)),0);
  assert.equal(call(1832,a,rect(6,3)),1);
  call(1139,a);call(1139,d);
  assert.equal(heap.allocations.size,0);
  call(1193,a,-1);
  cpu.u32(a+28,0x123456);
  call(1188,a,rect(1,1,2,2));
  call(1188,a,rect(4,4,5,5));
  assert.equal(cpu.u32(a+4),1);
  assert.equal(cpu.u32(a+28),0x123456);
});

test('EZIP reads through guest RFs, validates CRC, caps expansion and separates readers',async()=>{
  const {cpu,des,heap,alloc,free,regs,leave,virtual}=await setup();
  const name='C:\\data\\test.zip',data=Buffer.from([0,255,2,3]);
  const bytes=archive([['dir/A.bin',data],['B.txt','xyz']]);
  await assert.rejects(readArchive(bytes,{packed:4096,part:16,count:3,total:6}),/超过限制/);
  const corrupt=Buffer.from(bytes);corrupt[39]^=1;
  await assert.rejects(readArchive(corrupt),/校验失败/);
  const drives=new SymbianDrives({uid:0x20000001,name:'test',vendor:'test',version:'1',warnings:[],
    files:[{index:0,operation:1,path:name,bytes}]});
  const fs=new FileServer(cpu,des,drives);
  const zip=new ZipFiles(cpu,des,fs,alloc,free,virtual,leave);
  function call(n:number,...args:number[]){
    regs(...args);
    return zip.call('ezip.dll',n)!;
  }
  function read(ptr:number,count:number){
    regs(ptr,d,count);
    return zip.call('RZipFileMemberReaderStream',3);
  }
  des.initBuf16(b,64);des.write16(b,name);
  await assert.rejects(Promise.resolve(call(14,a,b)),/leave -8/);
  assert.equal(fs.connect(a),0);
  const file=await call(14,a,b);
  des.write16(b,'dir\\a.bin');
  assert.equal(call(17,file,b),0);
  const member=await call(12,file,b);
  assert.equal(call(23,member),4);
  assert.equal(call(24,member),4);
  assert.equal(des.read16(await call(25,member)),'dir\\A.bin');
  assert.equal(call(26,member),crc32(data));
  assert.equal(call(11,file,member,c),0);
  const first=cpu.u32(c);
  assert.equal(call(11,file,member,c),0);
  const other=cpu.u32(c);
  des.initBuf8(d,5);
  assert.equal(read(first,2),0);
  assert.equal(des.read8(d),'\0\xff');
  assert.equal(read(other,4),0);
  assert.equal(des.read8(d),data.toString('latin1'));
  assert.equal(read(first,6),-6);
  assert.equal(read(first,4),-25);
  assert.equal(des.read8(d),'\x02\x03');
  call(6,first);call(6,other);call(1,member);call(20,file);
  assert.equal(heap.allocations.size,0);
});

test('EZLib uncompress validates output size and never commits a failed decode',async()=>{
  const {cpu,regs}=await setup();
  const ez=new Ezlib(cpu),wire=deflateSync(Buffer.from('output'));
  cpu.write(a,wire);
  regs(b,c,a,wire.length);
  cpu.u32(c,5);cpu.u32(b,42);
  assert.equal(await ez.call(69),-5);
  assert.equal(cpu.u32(b),42);
  cpu.u32(c,99);
  assert.equal(await ez.call(69),0);
  assert.equal(cpu.u32(c),6);
  assert.equal(Buffer.from(cpu.read(b,6)).toString(),'output');
  cpu.write(a,[0]);
  assert.equal(await ez.call(69),-3);
  assert.equal(cpu.u32(c),6);
});

test('a heap query coalesces logically but keeps deferred addresses out of first fit',async()=>{
  const {heap,alloc,free}=await setup();
  const size=heap.left;
  const p=alloc(32);
  await heap.withDeferredReuse(async()=>{
    free(p);
    assert.equal(heap.largestFreeBlock,size);
    assert.equal(alloc(16),p+32);
  });
  assert.equal(alloc(16),p);
});

test('ESTLIB formats guest va_list values and respects wchar capacity and NUL',async()=>{
  const {cpu,des}=await setup();
  cpu.write(a,Buffer.from('关%d\0'));
  cpu.u32(b,7);
  assert.equal(des.sprintf(c,a,undefined,b),4);
  assert.equal(des.multibyteToWide(d,c,2),2);
  assert.equal(cpu.u16(d),'关'.charCodeAt(0));
  assert.equal(cpu.u16(d+2),55);
  cpu.u16(d+4,99);
  assert.equal(des.multibyteToWide(d,c,3),2);
  assert.equal(cpu.u16(d+4),0);
  assert.equal(des.multibyteToWide(0,c,0),2);
  cpu.write(c,[0xff]);
  assert.equal(des.multibyteToWide(d,c,3),-1);
});

test('TRegion Tidy merges full adjacent edges across passes and preserves gaps',async()=>{
  const {cpu,heap,alloc,free,regs}=await setup();
  const regions=new Regions(cpu,alloc,free);
  function call(n:number,...args:number[]){regs(...args);return regions.call(n);}
  function rect(...values:number[]){values.forEach((v,i)=>cpu.u32(b+i*4,v));return b;}
  call(1143,a,1);
  call(1188,a,rect(0,0,10,20));
  call(1188,a,rect(10,0,20,10));
  call(1188,a,rect(10,10,20,20));
  call(1188,a,rect(20,0,30,8));
  assert.equal(call(1183,a),0);
  assert.equal(cpu.u32(a),2);
  assert.equal(cpu.u32(a+8),2);
  assert.equal(call(1832,a,rect(25,15)),0);
  assert.equal(call(1832,a,rect(15,15)),1);
  assert.equal(call(1832,a,rect(25,5)),1);
  call(1177,a);
  assert.equal(call(1183,a),0);
  assert.equal(cpu.u32(a+4),1);
  call(1139,a);
  assert.equal(heap.allocations.size,0);
});
