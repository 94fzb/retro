import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const fs=RAM_BASE+0x100, rf=fs+16, second=rf+8, word=second+8;
const path=fs+0x100, result=path+0x300, data=result+0x300;

async function setup(currentThread?:()=>number,rom?:ReadonlyMap<string,Uint8Array>) {
  const cpu = await ArmCpu.create(await wasm);
  const des = new Descriptors(cpu);
  const drives = new SymbianDrives({uid:0x2000b1a0,name:'demo',vendor:'vendor',version:'1.0',warnings:[],
    files:[{path:'!:/resource/apps/Test.rsc',operation:1,index:0,bytes:Uint8Array.of(0,128,255)},
      {path:'C:/private/aabbccdd/data',operation:1,index:1,bytes:Uint8Array.of(42)}]},
    {sid:0x2000b1a6,rom});
  const reads:number[]=[];
  const server = new FileServer(cpu,des,drives,currentThread,n=>reads.push(n));
  des.initBuf16(path,256);
  des.initBuf16(result,256);
  des.initBuf8(data,16);
  function call(ordinal:number,...args:number[]) {
    for (let i=0; i<4; i++) cpu.reg(i,args[i] ?? 0);
    return server.call(ordinal);
  }
  return {cpu,des,drives,server,call,reads};
}

test('TDriveUnit supports numeric and descriptor constructors and returns exactly two UTF-16 units',async()=>{
  const {cpu,des,call}=await setup();
  des.write16(path,'e:/folder');
  cpu.u32(result+12,42);
  for(const n of [2,3,4,5,6,7]){
    assert.equal(call(n,word,n%2?25:path),word);
    assert.equal(call(187,result,word),result);
    assert.equal(des.read16(result),n%2?'Z:':'E:');
    assert.equal(cpu.u32(result+12),42);
  }
  assert.throws(()=>call(3,word,26),/盘符/);
});

test('BaflUtils::DriveAndPathFromFullName returns a TFileName without adding a session path',async()=>{
  const {des,cpu,server}=await setup();
  for(const [file,expected] of [['E:\\书\\Book.txt','E:\\书\\'],['C:\\','C:\\'],['Note.txt',''],['d:test','d:']]){
    des.write16(path,file);
    assert.equal(server.driveAndPath(result,path),result);
    assert.equal(cpu.u32(result+4),256);
    assert.equal(des.read16(result),expected);
  }
});

test('generated resources respect private paths, exclusive writes, quota and change notifications',async()=>{
  const {cpu,des,drives,server,call}=await setup();
  let encoded=0;
  const write=(name:string,size=2)=>{
    des.write16(path,name);
    return server.writeResource(path,{size,encode:()=>{encoded++;return Uint8Array.of(4,5);}});
  };
  assert.equal(write('C:\\private\\aabbccdd\\data'),-21);
  assert.equal(write('C:\\Resource\\Apps\\Test.rsc'),-21);
  assert.equal(write('..\\escape.mbm'),-28);
  assert.equal(write('cache.mbm',SymbianDrives.maxFileSize+1),-40);
  assert.equal(call(68,fs,-1),0);
  des.write16(path,'cache.mbm');
  assert.equal(call(105,rf,fs,path),0);
  assert.equal(write('CACHE.MBM'),-14);
  assert.equal(encoded,0);
  assert.equal(call(300,rf),0);
  assert.equal(call(34,fs,32,word,path),0);
  assert.equal(cpu.u32(word),0x80000001);
  assert.equal(write('cache.mbm'),0);
  assert.equal(cpu.u32(word),0);
  assert.equal(encoded,1);
  assert.deepEqual(drives.read(drives.privatePath+'cache.mbm'),Uint8Array.of(4,5));
  assert.equal(write('cache.mbm',3),-6);
  assert.deepEqual(drives.read(drives.privatePath+'cache.mbm'),Uint8Array.of(4,5));
  drives.mountCard({capacity:1,free:1,entries:[],read:()=>new Uint8Array(),commit:async()=>{}});
  assert.equal(write('E:\\cache.mbm'),-26);
  assert.equal(drives.read('E:\\cache.mbm'),undefined);
  assert.equal(write('E:\\private\\2000b1a6\\cache.mbm'),0);
  assert.deepEqual(drives.read('E:\\private\\2000b1a6\\cache.mbm'),Uint8Array.of(4,5));
  assert.equal(write('Z:\\cache.mbm'),-21);
});

test('RFile asynchronous overloads complete through TRequestStatus, including errors and positioned I/O',async()=>{
  const {cpu,des,call}=await setup();
  const status=word+8;
  cpu.u32(status+4,3);
  assert.equal(call(256,rf,data,status),0);
  assert.equal(cpu.u32(status)|0,-8);
  assert.equal(cpu.u32(status+4),1);
  call(68,fs,-1);
  des.write16(path,'E:\\numbers.txt');
  assert.equal(call(105,rf,fs,path),0);
  des.write8(data,'01234');
  assert.equal(call(98,rf,data,status),0);
  assert.equal(cpu.u32(status),0);
  des.write8(data,'ABC');
  cpu.reg(13,word+32);cpu.u32(word+32,status);
  assert.equal(call(104,rf,1,data,2),0);
  assert.equal(cpu.u32(status),0);
  assert.equal(call(260,rf,0,data,status),0);
  assert.equal(cpu.u32(status),0);
  assert.equal(des.read8(data),'0AB34');
  assert.equal(call(258,rf,data,100,status),0);
  assert.equal(cpu.u32(status)|0,-9);
});

test('TFileText reads Unicode records across refills, skips oversized tails and appends LF',async()=>{
  const {cpu,des,drives,call}=await setup();
  const fileText=data+32;
  call(68,fs,-1);
  const name='E:\\settings.txt';
  des.write16(path,name);
  drives.write(name,Buffer.from('\ufeff'+'中'.repeat(126)+'\r\n过长一行\u2028A\n','utf16le'));
  assert.equal(call(93,rf,fs,path,0x200),0);
  assert.equal(call(174,fileText),fileText);
  call(170,fileText,rf);
  assert.equal(call(171,fileText,result),0);
  assert.equal(des.read16(result),'中'.repeat(126));
  des.initBuf16(result,2);
  assert.equal(call(171,fileText,result),-40);
  assert.equal(des.read16(result),'过长');
  assert.equal(call(171,fileText,result),0);
  assert.equal(des.read16(result),'A');
  assert.equal(call(171,fileText,result),-25);
  des.write16(result,'汉字');
  assert.equal(call(173,fileText,result),0);
  assert.deepEqual([...drives.read(name)!.slice(-6)],[...Buffer.from('汉字\n','utf16le')]);
  assert.equal(call(172,fileText,1),0);
  assert.equal(call(171,fileText,result),-40);
  assert.equal(des.read16(result),'中中');
  call(300,rf);
  assert.equal(call(171,fileText,result),-8);
  drives.write(name,Uint8Array.of(254,255,0,66,0,10));
  assert.equal(call(93,rf,fs,path),0);
  call(170,fileText,rf);
  assert.equal(call(171,fileText,result),0);
  assert.equal(des.read16(result),'B');
});

test('BAFL PathExists requires a drive and path; FolderExists uses the session and checks the leaf syntax',async()=>{
  const {des,server,call}=await setup();
  function check(name:string,strict:boolean,folder:boolean){
    des.write16(path,name);
    assert.equal(server.pathExists(fs,path),strict,name);
    assert.equal(server.pathExists(fs,path,true),folder,name);
  }
  check('C:\\',false,false);
  call(68,fs,-1);
  check('C:\\',true,true);
  check('C:\\RESOURCE\\Apps\\',true,true);
  check('C:\\Resource\\Apps\\absent.dat',false,true);
  check('\\Resource\\Apps\\',false,true);
  check('C:\\Resource\\Apps\\Test.rsc\\',false,false);
  check('C:\\private\\aabbccdd\\',false,false);
  check('C:\\private\\2000B1A6\\',true,true);
  for(const bad of ['','C:\\..\\','C:\\Resource\\*','C:\\Resource\\Bad>name','C:\\missing\\a'])
    check(bad,false,false);
  des.write16(path,'E:\\Cache\\');
  assert.equal(call(70,fs,path),0);
  assert.equal(call(44,fs,path),0);
  check('\\Cache\\missing.dat',false,true);
  check('\\Resource\\Apps\\',false,false);
});

test('single-file BAFL copy, rename and delete respect ownership, handles and atomic destination checks',async()=>{
  const {des,server,call,drives}=await setup();
  const copy=(flags=0)=>server.fileOperation(288,fs,path,result,flags);
  const rename=(flags=0)=>server.fileOperation(260,fs,path,result,flags);
  const remove=(flags=0)=>server.fileOperation(256,fs,path,flags,0);
  assert.equal(copy(),-8);
  call(68,fs,-1);
  des.write16(path,'C:\\Resource\\Apps\\Test.rsc');
  des.write16(result,'C:\\Data\\');
  assert.equal(copy(2),-5);
  assert.equal(copy(),0);
  const bytes=Uint8Array.of(0,128,255);
  const from='C:\\Data\\Test.rsc',to='C:\\Data\\backup';
  assert.deepEqual(drives.read(from),bytes);
  assert.equal(copy(),-11);
  assert.equal(copy(1),0);
  assert.equal(remove(),-21);
  des.write16(path,from);
  des.write16(result,'C:\\sys\\bin\\test.dat');
  assert.equal(rename(),-21);
  assert.deepEqual(drives.read(from),bytes);
  des.write16(result,to);
  assert.equal(call(93,rf,fs,path),0);
  assert.equal(rename(),-14);
  assert.equal(remove(),-14);
  call(300,rf);
  assert.equal(rename(),0);
  assert.equal(drives.read(from),undefined);
  assert.deepEqual(drives.read(to),bytes);
  des.write16(path,to);
  assert.equal(remove(),0);
  assert.equal(remove(),-1);
});

test('RFs ShareAuto makes a private session and its open RFile accessible to another thread',async()=>{
  let thread=1;
  const {cpu,des,server,call}=await setup(()=>thread);
  assert.equal(server.share(fs,1),-8);
  assert.equal(call(68,fs,-1),0);
  const handle=cpu.u32(fs);
  assert.equal(server.share(fs,0),-5);
  assert.equal(server.share(fs,0x80000001),-5);
  assert.equal(server.share(fs,2),-6);
  des.write16(path,'E:\\Music\\');
  assert.equal(call(70,fs,path),0);
  assert.equal(call(44,fs,path),0);
  des.write16(path,'prefs');
  assert.equal(call(105,rf,fs,path),0);
  thread=2;
  assert.equal(server.share(fs,1),-8);
  assert.equal(server.close(handle),false);
  assert.equal(call(216,fs,result),-8);
  assert.equal(call(264,rf,word),-8);
  assert.equal(call(300,rf),0); // Close on the foreign subsession must not destroy it.
  assert.equal(call(68,second,-1),0);
  server.closeOwned();
  assert.equal(call(216,second,result),-8);
  thread=1;
  assert.equal(server.share(fs,1),0);
  server.closeOwned();
  thread=2;
  assert.equal(call(216,fs,result),0);
  assert.equal(des.read16(result),'E:\\Music\\');
  des.write8(data,'ok');
  assert.equal(call(97,rf,data),0);
  thread=1;
  assert.equal(call(264,rf,word),0);
  assert.equal(cpu.u32(word),2);
  thread=2;
  assert.equal(server.close(handle),true);
  thread=1;
  assert.equal(server.share(fs,1),-8);
  assert.equal(call(264,rf,word),-8);
});

test('EFSRV validates RFs session before Delete or PrivatePath and writes the SID without a drive',async()=>{
  const {call,cpu,des,server} = await setup();
  assert.equal(call(65,0,0),-8);
  assert.equal(call(65,fs,0),-8);
  assert.equal(call(27,fs,result),-8);
  assert.equal(call(26,2,word),0);
  assert.equal(cpu.u32(word),67);
  assert.equal(call(26,-1,word),-6);
  assert.equal(call(68,fs,-1),0);
  const session = cpu.u32(fs);
  assert.ok(session);
  assert.equal(call(68,fs,-1),-14);
  assert.equal(call(27,fs,result),0);
  assert.equal(des.read16(result),'\\private\\2000b1a6\\');
  des.write16(path,'\\private\\2000b1a6\\absent');
  assert.equal(call(65,fs,path),-1);
  assert.equal(server.close(session),true);
  assert.equal(server.close(session),false);
  assert.equal(call(65,fs,0),-8);
  assert.equal(call(0xffffffff),undefined);
});

test('CCoeEnv and RFs::Connect share session accounting and do not accept an offset from a null environment',async()=>{
  const {cpu,server,call,des} = await setup();
  const embedded = fs+40;
  assert.equal(server.connect(embedded),0);
  assert.equal(call(68,embedded,-1),-14);
  assert.equal(server.connect(40),-8);
  assert.equal(call(27,40,result),-8);
  assert.equal(call(27,embedded,result),0);
  assert.equal(des.read16(result),'\\private\\2000b1a6\\');
  assert.equal(server.close(cpu.u32(embedded)),true);
  assert.equal(call(27,embedded,result),-8);
  assert.equal(server.connect(RAM_BASE+cpu.size-1),-8);
});

test('Concurrent RFs sessions accommodate image reader pools but remain bounded per process',async()=>{
  const {cpu,server,call}=await setup();
  const start=data+512;
  for(let i=0;i<64;i++)assert.equal(call(68,start+4*i,-1),0);
  assert.equal(call(68,start+256,-1),-4);
  assert.equal(server.close(cpu.u32(start)),true);
  assert.equal(call(68,start+256,-1),0);
});

test('RFs session paths isolate relative file requests and resolve drive-less paths on the selected drive',async()=>{
  const {cpu,des,drives,call,server}=await setup();
  const other=fs+48;
  assert.equal(call(44,fs,path),-8);
  assert.equal(call(216,fs,result),-8);
  assert.equal(call(68,fs,-1),0);
  assert.equal(call(68,other,-1),0);
  des.write16(path,'E:\\Records\\');
  assert.equal(call(70,fs,path),0);
  assert.equal(call(44,fs,path),0);
  des.write16(path,'prefs.dat');
  assert.equal(call(216,fs,result),0);
  assert.equal(des.read16(result),'E:\\Records\\');
  assert.equal(call(216,other,result),0);
  assert.equal(des.read16(result),drives.privatePath);
  assert.equal(call(27,fs,result),0);
  assert.equal(des.read16(result),drives.privatePath.slice(2));
  assert.equal(call(105,rf,fs,path),0);
  assert.equal(call(93,second,other,path),-1);
  assert.equal(call(105,second,other,path),0);
  for (const [file,base,value] of [[rf,'E:\\Records\\','A'],[second,drives.privatePath,'B']] as const) {
    assert.equal(call(305,file,result),0);
    assert.equal(des.read16(result),base+'prefs.dat');
    des.write8(data,value);
    assert.equal(call(97,file,data),0);
    assert.equal(call(300,file),0);
  }
  assert.equal(call(65,fs,path),0);
  assert.equal(drives.read('E:/Records/prefs.dat'),undefined);
  assert.deepEqual(drives.read(drives.privatePath+'prefs.dat'),Uint8Array.of(66));
  des.write16(path,'\\Public\\');
  assert.equal(call(70,fs,path),0);
  assert.equal(drives.hasDirectory('E:/Public'),true);
  assert.equal(drives.hasDirectory('C:/Public'),false);
  for (const [bad,error] of [['E:\\Records',-28],['E:\\..\\',-28],['\\private\\aabbccdd\\',-21]] as const) {
    des.write16(path,bad);
    assert.equal(call(44,fs,path),error);
    assert.equal(call(216,fs,result),0);
    assert.equal(des.read16(result),'E:\\Records\\');
  }
  assert.equal(server.close(cpu.u32(fs)),true);
  assert.equal(call(216,fs,result),-8);
  assert.equal(call(68,fs,-1),0);
  assert.equal(call(216,fs,result),0);
  assert.equal(des.read16(result),drives.privatePath);
});

test('RFs::Entry fills a TEntry with attributes, byte size and the UTF-16 leaf name only',async()=>{
  const {cpu,des,drives,call}=await setup();
  const entry=data+0x100;
  assert.equal(call(233,fs,path,entry),-8);
  assert.equal(call(68,fs,-1),0);
  drives.write(drives.privatePath+'资料\\记录.dat',Uint8Array.of(1,2,3,4));
  cpu.u32(entry+544,0x12345678);
  for (const [name,leaf,att,size] of [
    ['资料\\记录.dat','记录.dat',0,4],
    ['资料\\','资料',0x10,0],
    ['C:\\resource\\apps\\Test.rsc','Test.rsc',1,3],
  ] as const) {
    des.write16(path,name);
    assert.equal(call(233,fs,path,entry),0);
    assert.equal(cpu.u32(entry),att);
    assert.equal(cpu.u32(entry+4),size);
    assert.equal(cpu.u32(entry+28),leaf.length);
    assert.equal(des.read16(entry+28),leaf);
    assert.equal(cpu.u32(entry+544),0x12345678);
  }
  for (const [name,error] of [['missing',-1],['..\\file',-28],['C:\\private\\aabbccdd\\data',-21]] as const) {
    des.write16(path,name);
    assert.equal(call(233,fs,path,entry),error);
    assert.equal(des.read16(entry+28),'Test.rsc');
  }
});

test('RFs::Drive scans A-Z, including vacant slots, and agrees with DriveList and Volume',async()=>{
  const {cpu,des,drives,call}=await setup();
  const info=data+0x100,volume=info+32;
  des.initBuf8(data,26);
  assert.equal(call(245,fs,data),-8);
  assert.equal(call(232,fs,info,2),-8);
  assert.equal(call(68,fs,-1),0);
  assert.equal(call(245,fs,data),0);
  const list=des.read8(data);
  assert.equal(list.length,26);
  for(let i=0;i<26;i++){
    cpu.fill(info,0xff,24);
    assert.equal(call(232,fs,info,i),0);
    const type=i===2?6:i===3?5:i===4?3:0,attributes=i===4?0x21:type?0x11:0;
    assert.equal(list.charCodeAt(i),attributes);
    assert.deepEqual(Array.from({length:6},(_,n)=>cpu.u32(info+4*n)),[type,0,attributes,0,0,0xffffffff]);
    assert.equal(call(240,fs,volume,i),type?0:-18);
    if(type)assert.deepEqual(cpu.read(info,20),cpu.read(volume,20));
  }
  des.write16(path,'E:\\');
  assert.equal(call(44,fs,path),0);
  assert.equal(call(232,fs,info,0x7fffffff),0);
  for(const invalid of [-1,26,0x80000000])assert.equal(call(232,fs,info,invalid),-28);
  assert.equal(cpu.u32(info+8),0x21);
  drives.mountCard({entries:[],capacity:0x100000100,free:0x100000010,read:()=>new Uint8Array(),commit:async()=>{}});
  assert.equal(call(240,fs,volume,4),0);
  assert.deepEqual(cpu.read(info,20),cpu.read(volume,20));
  assert.deepEqual(Array.from({length:4},(_,n)=>cpu.u32(volume+24+4*n)),[256,1,16,1]);
});

test('RFs exposes only the optional runtime ROM as a write-protected Z: volume',async()=>{
  const {cpu,des,call}=await setup(undefined,new Map([['Z:/resource/lang.rsc',Uint8Array.of(1,2,3)]]));
  des.initBuf8(data,26);
  assert.equal(call(68,fs,-1),0);
  assert.equal(call(245,fs,data),0);
  assert.equal(des.read8(data).charCodeAt(25),0x12);
  assert.equal(call(240,fs,result,25),0);
  assert.deepEqual([0,8,12,24,32].map(offset=>cpu.u32(result+offset)),[7,0x12,8,3,0]);
  assert.equal(call(232,fs,path,25),0);
  assert.deepEqual(cpu.read(path,20),cpu.read(result,20));
});

test('RFs::Volume reports one remaining writable budget, independent of mounted SIS data',async()=>{
  const {cpu,des,drives,call}=await setup();
  const volume=data+0x100,defaultDrive=0x7fffffff,capacity=SymbianDrives.capacity;
  function remaining(drive:number) {
    cpu.fill(volume,0xff,556);
    assert.equal(call(240,fs,volume,drive),0);
    // TVolumeInfo::iSize and iFree are aligned, little-endian TInt64.
    assert.deepEqual([cpu.u32(volume+24),cpu.u32(volume+28)],[capacity,0]);
    assert.equal(cpu.u32(volume+36),0);
    return cpu.u32(volume+32);
  }
  assert.equal(call(240,fs,volume,2),-8);
  assert.equal(call(68,fs,-1),0);
  assert.equal(remaining(2),capacity);
  assert.equal(call(240,fs,volume,23),-18);
  des.write16(path,'E:\\');
  assert.equal(call(44,fs,path),0);
  assert.equal(remaining(defaultDrive),capacity);
  const sessionAttributes=cpu.u32(volume+8);
  assert.equal(remaining(4),capacity);
  assert.equal(cpu.u32(volume+8),sessionAttributes);
  assert.equal(remaining(2),capacity);
  assert.notEqual(cpu.u32(volume+8),sessionAttributes);
  drives.write('C:/prefs',new Uint8Array(12));
  drives.write('D:/tmp',new Uint8Array(25));
  des.write16(path,'library');
  assert.equal(call(105,rf,fs,path),0);
  assert.equal(call(109,rf,80),0);
  for (const drive of [2,3,4,defaultDrive]) assert.equal(remaining(drive),capacity-117);
  assert.equal(call(109,rf,3),0);
  assert.equal(remaining(2),capacity-40);
  assert.equal(call(300,rf),0);
  assert.equal(call(65,fs,path),0);
  assert.equal(remaining(4),capacity-37);
});

test('NotifyChange follows the registration path, matches change types and completes only once',async()=>{
  const {cpu,des,call}=await setup();
  const other=fs+48,created=word+32,written=created+8,attributes=written+8,pending=0x80000001;
  assert.equal(call(68,fs,-1),0);
  assert.equal(call(68,other,-1),0);
  des.write16(path,'E:\\Music\\');
  assert.equal(call(70,fs,path),0);
  assert.equal(call(44,fs,path),0);
  des.write16(path,'track.dat');
  for (const [mask,status] of [[4,created],[0x20,written],[0x10,attributes]]) {
    cpu.u32(status+4,1);
    assert.equal(call(34,fs,mask,status,path),0);
    assert.deepEqual([cpu.u32(status),cpu.u32(status+4)],[pending,3]);
  }
  assert.equal(call(105,second,other,path),0);
  assert.equal(cpu.u32(created),pending);
  des.write16(path,'E:\\MUSIC\\TRACK.DAT');
  assert.equal(call(105,rf,other,path),0);
  assert.deepEqual([cpu.u32(created),cpu.u32(created+4)],[0,1]);
  assert.equal(cpu.u32(written),pending);
  assert.equal(cpu.u32(attributes),pending);
  assert.equal(call(109,rf,3),0);
  assert.equal(cpu.u32(attributes),0);
  assert.equal(cpu.u32(written),pending);
  des.write8(data,'abc');
  assert.equal(call(97,rf,data),0);
  assert.deepEqual([cpu.u32(written),cpu.u32(written+4)],[0,1]);
  cpu.u32(written,123);
  assert.equal(call(97,rf,data),0);
  assert.equal(cpu.u32(written),123);
});

test('RFs::NotifyChangeCancel and Close cancel only the owning session’s pending requests',async()=>{
  const {cpu,des,call,server}=await setup();
  const other=fs+48,one=word+32,two=one+8,three=two+8,pending=0x80000001;
  des.write16(path,'C:\\Data\\');
  assert.equal(call(34,fs,1,one,path),0);
  assert.equal(cpu.u32(one)|0,-8);
  assert.equal(call(68,fs,-1),0);
  assert.equal(call(68,other,-1),0);
  cpu.u32(one+4,1);
  assert.equal(call(34,fs,1,one,path),0);
  assert.equal(call(34,fs,1,two,path),0);
  assert.equal(call(34,other,8,three,path),0);
  assert.throws(()=>call(34,other,8,one,path),/重复/);
  assert.equal(call(56,other,one),0);
  assert.equal(cpu.u32(one),pending);
  assert.equal(call(56,fs,one),0);
  assert.deepEqual([cpu.u32(one)|0,cpu.u32(one+4)],[-3,1]);
  assert.equal(cpu.u32(two),pending);
  assert.equal(server.close(cpu.u32(fs)),true);
  assert.equal(cpu.u32(two)|0,-3);
  assert.equal(cpu.u32(three),pending);
  des.write16(path,'C:\\Database\\');
  assert.equal(call(70,other,path),0);
  assert.equal(cpu.u32(three),pending);
  des.write16(path,'C:\\Data\\New\\');
  assert.equal(call(70,other,path),0);
  assert.equal(cpu.u32(three),0);
  assert.equal(cpu.u32(two)|0,-3);
  for (const [name,mask,error] of [
    ['C:\\private\\aabbccdd\\',1,-21],['..\\elsewhere',1,-28],['X:\\path\\',1,-28],
    ['C:\\Data\\',128,-6],
  ] as const) {
    des.write16(path,name);
    assert.equal(call(34,other,mask,one,path),0);
    assert.deepEqual([cpu.u32(one)|0,cpu.u32(one+4)],[error,1]);
  }
});

test('RFs private directories use the current SID and global notifications stay scoped to a session',async()=>{
  const {cpu,des,drives,call}=await setup();
  const other=fs+48,one=word+32,two=one+8,three=two+8,pending=0x80000001;
  const dir='E:\\private\\2000b1a6\\';
  assert.equal(call(52,fs,4),-8);
  assert.equal(call(68,fs,-1),0);
  assert.equal(call(68,other,-1),0);
  assert.equal(call(52,fs,2),0);
  assert.equal(call(52,fs,0),-18);
  assert.equal(call(52,fs,26),-28);
  assert.equal(call(58,fs,4),0);
  assert.equal(call(216,fs,result),0);
  assert.equal(des.read16(result),dir);
  assert.equal(drives.hasDirectory(dir),false);
  assert.equal(call(33,other,0,one),0);
  assert.equal(cpu.u32(one),pending);
  assert.equal(call(52,fs,4),0);
  assert.equal(cpu.u32(one),0);
  assert.equal(drives.hasDirectory(dir),true);
  assert.equal(call(33,other,1,one),0);
  assert.equal(call(52,fs,4),0);
  assert.equal(cpu.u32(one),pending);
  des.write16(path,dir);
  assert.equal(call(34,other,0,two,path),0);
  assert.equal(call(33,fs,1,three),0);
  assert.equal(call(57,other),0);
  assert.deepEqual([one,two,three].map(status=>cpu.u32(status)|0),[-3,-3,pending|0]);
  des.write16(path,'private.dat');
  assert.equal(call(105,rf,fs,path),0);
  assert.equal(cpu.u32(three),0);
  assert.equal(drives.snapshot().files[0].path,dir+'private.dat');
});

test('TParsePtr and TParsePtrC expose UTF-16 views via the EABI hidden return address',async()=>{
  const {cpu,des,call} = await setup();
  const parser=data+0x100, full='C:\\节目\\专辑\\歌曲.a.ogg';
  for (const ctor of [185,12]) {
    des.write16(path,full);
    cpu.u32(parser+36,0x12345678);
    assert.equal(call(ctor,parser,path),parser);
    assert.equal(cpu.u32(parser+36),0x12345678);
    assert.equal(des.read16(call(204,parser)!),full);
    for (const [id,value] of [[201,'C:'],[200,'\\节目\\专辑\\'],[195,'C:\\节目\\专辑\\'],
      [199,'歌曲.a'],[198,'.ogg'],[190,'歌曲.a.ogg']] as const) {
      assert.equal(call(id,result,parser),result);
      assert.equal(des.read16(result),value);
      assert.equal(cpu.u32(result+4),path+8+2*full.indexOf(value));
    }
    for (const id of [188,193,194,196,197]) assert.equal(call(id,parser),1);
    assert.equal(call(202,parser),0);
    assert.equal(call(203,parser),0);
    cpu.u16(path+8,69);
    assert.equal(des.read16(call(201,result,parser)!), 'E:');
  }
});

test('TParse keeps its own file name, resolves component defaults and distinguishes explicit fields',async()=>{
  const {cpu,des,call} = await setup();
  const parser=data+0x100, related=parser+0x300, fallback=related+0x300;
  des.initBuf16(related,64);
  des.initBuf16(fallback,64);
  des.write16(related,'D:\\music\\');
  des.write16(fallback,'C:\\other\\default.mp3');
  des.write16(path,'track');
  assert.equal(call(118,parser),parser);
  assert.equal(call(115,parser,path,related,fallback),0);
  des.write16(path,'X:\\*.??');
  assert.equal(des.read16(call(204,parser)!), 'D:\\music\\track.mp3');
  assert.equal(des.read16(call(190,result,parser)!), 'track.mp3');
  for (const id of [188,194,196]) assert.equal(call(id,parser),0);
  assert.equal(call(193,parser),1);
  assert.equal(call(117,parser,path),-28);
  assert.equal(call(115,parser,path),0);
  for (const id of [189,191,192,202,203,205]) assert.ok(call(id,parser));
  des.write16(path,'C:\\folder\\');
  assert.equal(call(115,parser,path),0);
  assert.equal(call(197,parser),0);
  assert.equal(des.read16(call(198,result,parser)!),'');
  des.write16(path,'relative\\bad');
  assert.equal(call(115,parser,path),-28);
  cpu.u32(parser+16,0x0001ffff);
  assert.throws(()=>call(199,result,parser),/长度/);
});

test('TParseBase::AddDir inserts before the leaf and preserves explicit fields, wildcards and aliases',async()=>{
  const {cpu,des,call}=await setup();
  const parser=data+0x100,dir=parser+0x300;
  des.initBuf16(dir,256);
  des.write16(path,'*.?');
  des.write16(dir,'E:\\');
  call(118,parser);
  assert.equal(call(115,parser,path,dir),0);
  assert.ok(call(202,parser));
  des.write16(dir,'');
  assert.equal(call(8,parser,dir),0);
  assert.ok(call(202,parser));
  for(const bad of ['\\bad','bad\\','a\\b']){
    des.write16(dir,bad);
    assert.equal(call(8,parser,dir),-28);
  }
  des.write16(dir,'书籍');
  assert.equal(call(8,parser,dir),0);
  assert.equal(des.read16(call(204,parser)!),'E:\\书籍\\*.?');
  assert.equal(des.read16(call(195,result,parser)!),'E:\\书籍\\');
  assert.equal(des.read16(call(190,result,parser)!),'*.?');
  assert.equal(des.read16(call(198,result,parser)!),'.?');
  for(const id of [194,196,202])assert.equal(call(id,parser),0);
  for(const id of [188,189,191,192,193,203,205])assert.ok(call(id,parser));
  des.initBuf16(path,9);
  des.write16(path,'C:\\one');
  call(185,parser,path);
  assert.equal(call(8,parser,dir),0);
  assert.equal(des.read16(call(204,parser)!),'C:\\书籍\\one');
  assert.equal(cpu.u32(call(199,result,parser)!+4),path+8+12);
  assert.equal(call(8,parser,dir),-2);
  assert.equal(des.read16(call(204,parser)!),'C:\\书籍\\one');
  call(12,parser,path);
  assert.throws(()=>call(8,parser,dir),/只读/);
});

test('RFs::Att and MkDirAll distinguish private folders, files and a missing path',async()=>{
  const {cpu,des,drives,call}=await setup();
  des.write16(path,'C:\\System\\Data\\App\\');
  assert.equal(call(70,fs,path),-8);
  call(68,fs,-1);
  assert.equal(call(231,fs,path,word),-1);
  assert.equal(call(63,fs,path),-12);
  assert.equal(call(70,fs,path),0);
  assert.equal(call(231,fs,path,word),0);
  assert.equal(cpu.u32(word),0x10);
  assert.equal(call(70,fs,path),-11);
  assert.deepEqual(drives.list('C:\\System\\Data\\'),['App']);
  des.write16(path,'C:\\System\\App2\\prefs.dat');
  assert.equal(call(70,fs,path),0);
  assert.deepEqual(drives.list('C:\\System\\App2\\'),[]);
  assert.equal(drives.hasDirectory('C:\\System\\App2\\prefs.dat'),false);
  des.write16(path,'C:\\private\\aabbccdd\\');
  assert.equal(call(231,fs,path,word),-21);
  assert.equal(call(70,fs,path),-21);
  des.write16(path,'C:\\Resource\\Apps\\test.rsc');
  assert.equal(call(231,fs,path,word),0);
  assert.equal(cpu.u32(word),1);
});

test('RFile::SetSize truncates writable files, zero-extends and checks bounds',async()=>{
  const {des,drives,call}=await setup();
  call(68,fs,-1);
  des.write16(path,'prefs.dat');
  assert.equal(call(105,rf,fs,path,0x200),0);
  des.write8(data,'abc');
  assert.equal(call(97,rf,data),0);
  assert.equal(call(109,rf,2),0);
  assert.equal(call(109,rf,4),0);
  assert.equal(call(109,rf,-1),-6);
  assert.equal(call(109,rf,SymbianDrives.maxFileSize+1),-40);
  assert.deepEqual(drives.read(drives.privatePath+'prefs.dat'),Uint8Array.of(97,98,0,0));
  call(300,rf);
  assert.equal(call(93,rf,fs,path,0),0);
  assert.equal(call(109,rf,0),-21);
});

test('RFile writes binary data, seeks, reads short at EOF and commits a private file through the drives layer',async()=>{
  const {cpu,des,drives,call,reads} = await setup();
  call(68,fs,-1);
  des.write16(path,'scores.dat');
  assert.equal(call(93,rf,fs,path),-1);
  assert.equal(call(105,rf,fs,path),0);
  assert.equal(cpu.u32(rf),cpu.u32(fs));
  assert.ok(cpu.u32(rf+4));
  assert.equal(call(305,rf,result),0);
  assert.equal(des.read16(result),drives.privatePath+'scores.dat');
  des.write8(data,'\0\x80\xff@');
  assert.equal(call(97,rf,data),0);
  assert.equal(call(96,rf),0);
  assert.equal(call(264,rf,word),0);
  assert.equal(cpu.u32(word),4);
  cpu.u32(word,-2);
  assert.equal(call(263,rf,3,word),0);
  assert.equal(cpu.u32(word),2);
  des.write8(data,'XY');
  assert.equal(call(99,rf,data,1),0);
  assert.deepEqual(drives.read(drives.privatePath+'scores.dat'),Uint8Array.of(0,128,88,64));
  assert.equal(call(255,rf,data),0);
  assert.equal(des.read8(data),'@');
  assert.equal(call(255,rf,data),0);
  assert.equal(des.read8(data),'');
  assert.equal(call(65,fs,path),-14);
  assert.equal(call(300,rf),0);
  assert.deepEqual([cpu.u32(rf),cpu.u32(rf+4)],[0,0]);
  assert.equal(call(264,rf,word),-8);
  des.write16(path,'c:/PRIVATE/2000B1A6/SCORES.DAT');
  assert.equal(call(105,rf,fs,path),-11);
  assert.equal(call(93,rf,fs,path),0);
  assert.equal(call(257,rf,data,2),0);
  assert.equal(des.read8(data),'\0\x80');
  assert.equal(call(97,rf,data),-21);
  call(300,rf);
  assert.equal(call(108,rf,fs,path),0);
  assert.equal(drives.stat(drives.privatePath+'scores.dat').size,0);
  call(300,rf);
  assert.equal(call(65,fs,path),0);
  assert.deepEqual(drives.snapshot().files,[]);
  assert.deepEqual(reads,[1,2],'only transferred bytes count towards active loading');
});

test('RFs ignores trailing leaf padding on reads without changing write paths or private boundaries',async()=>{
  const {des,drives,server,call,cpu}=await setup();
  assert.equal(call(68,fs,0),0);
  des.write16(path,'C:/resource/apps/Test.rsc\t ');
  assert.equal(server.exists(fs,path),true);
  assert.equal(call(233,fs,path,result),0);
  assert.equal(des.read16(result+28),'Test.rsc');
  assert.deepEqual(server.readResource(path),Uint8Array.of(0,128,255));
  assert.equal(call(93,rf,fs,path),0);
  assert.equal(call(255,rf,data),0);
  assert.equal(des.read8(data),'\0\x80\xff');
  call(300,rf);
  for(const n of [93,105,108])assert.equal(call(n,rf,fs,path,0x200),-28);
  assert.equal(call(65,fs,path),-28);
  assert.equal(server.writeResource(path,{size:0,encode:()=>new Uint8Array()}),-28);
  for(const name of ['C:/resource/apps\t/Test.rsc','C:/resource/../Test.rsc\t','C:/private/aabbccdd/data\t']){
    des.write16(path,name);
    assert.equal(server.exists(fs,path),false);
    assert.ok((call(93,rf,fs,path)??0)<0);
  }
  assert.equal(cpu.u32(rf+4),0);
  assert.deepEqual(drives.snapshot().files,[]);
});

test('RFile protects mounted data, checks sharing and invalidates subsessions on RFs close',async()=>{
  const {cpu,des,server,drives,call} = await setup();
  call(68,fs,0);
  des.write16(path,'C:/resource/apps/test.rsc');
  assert.equal(call(65,fs,path),-21);
  assert.equal(call(93,rf,fs,path,0x200),-21);
  assert.equal(call(108,rf,fs,path),-21);
  assert.equal(call(93,rf,fs,path,1),0);
  assert.equal(call(93,second,fs,path,0),-14);
  assert.equal(call(93,second,fs,path,1),0);
  assert.equal(call(257,rf,data,2),0);
  assert.equal(des.read8(data),'\0\x80');
  assert.equal(call(255,second,data),0);
  assert.equal(des.read8(data),'\0\x80\xff');
  assert.equal(call(97,rf,data),-21);
  assert.equal(server.close(cpu.u32(fs)),true);
  assert.equal(call(255,rf,data),-8);
  assert.equal(call(255,second,data),-8);
  assert.deepEqual(drives.snapshot().files,[]);
});

test('EFSRV rejects unsafe paths, invalid lengths and closed handles without moving the cursor',async()=>{
  const {cpu,des,drives,call} = await setup();
  call(68,fs,0);
  for (const name of ['C:/..\\escape','..\\escape','file:///tmp/output','\\\\share\\file','C:/data/*','']) {
    des.write16(path,name);
    assert.equal(call(105,rf,fs,path),-28);
  }
  for (const name of ['E:/private/00000000/file','C:/private/aabbccdd/data','Z:/new','C:/sys/bin/file']) {
    des.write16(path,name);
    assert.equal(call(108,rf,fs,path),-21);
  }
  assert.deepEqual(drives.snapshot().files,[]);
  des.write16(path,'C:\\data\\file');
  call(105,rf,fs,path);
  des.write8(data,'abcd');
  assert.equal(call(97,rf,data),0);
  assert.equal(call(99,rf,data,5),-6);
  cpu.u32(word,0);
  assert.equal(call(263,rf,1,word),0);
  cpu.u32(word,-1);
  assert.equal(call(263,rf,1,word),-6);
  assert.equal(call(263,rf,0,word),-5);
  assert.equal(call(257,rf,data,17),-9);
  assert.equal(call(257,rf,data,-1),-6);
  assert.equal(call(255,rf,data),0);
  assert.equal(des.read8(data),'abcd');
  cpu.u32(word,-10);
  assert.equal(call(263,rf,2,word),0);
  assert.equal(cpu.u32(word),0);
  assert.equal(call(300,rf),0);
  assert.equal(call(97,rf,data),-8);
});

test('CompleteWithAppPath inherits only the missing drive and directory and observes descriptor capacity',async()=>{
  const {des,server}=await setup();
  const exe='E:\\sys\\bin\\Game.exe';
  for(const [name,expected] of [['Data','E:\\sys\\bin\\Data'],['\\res\\a.rsc','E:\\res\\a.rsc'],['C:b','C:\\sys\\bin\\b']]){
    des.write16(path,name);
    assert.equal(server.completeWithAppPath(path,exe),0);
    assert.equal(des.read16(path),expected);
  }
  des.initBuf16(path,3);des.write16(path,'a');
  assert.equal(server.completeWithAppPath(path,exe),-9);
  assert.equal(des.read16(path),'a');
});

test('RFs::Replace atomically overwrites a closed file on the same virtual drive',async()=>{
  const {call,drives,des}=await setup();
  const from=drives.privatePath+'new.tmp',to=drives.privatePath+'prefs.ini';
  drives.write(from,Uint8Array.of(1,2));
  drives.write(to,Uint8Array.of(3));
  des.write16(path,from);
  des.write16(result,to);
  assert.equal(call(69,fs,path,result),-8);
  call(68,fs,-1);
  assert.equal(call(66,fs,path,result),-11);
  assert.equal(call(93,rf,fs,result),0);
  assert.equal(call(69,fs,path,result),-14);
  call(300,rf);
  des.write16(result,'E:/prefs.ini');
  assert.equal(call(69,fs,path,result),-6);
  assert.deepEqual(drives.read(from),Uint8Array.of(1,2));
  assert.deepEqual(drives.read(to),Uint8Array.of(3));
  des.write16(result,to);
  assert.equal(call(69,fs,path,result),0);
  assert.equal(drives.read(from),undefined);
  assert.deepEqual(drives.read(to),Uint8Array.of(1,2));
});
