import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Directory} from '../src/core/symbian/directory';
import {uidCheck} from '../src/core/symbian/permanent-store';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const rf=RAM_BASE+0x100, out=rf+16, result=out+16, name=result+32, copy=name+544;
const own='C:\\private\\ab001122\\';

async function fixture(extraPaths:string[]=[],installer?:Uint8Array) {
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  const files=[
    own+'import\\Piano.SKN', own+'import\\Piano.mbm',own+'import\\sub\\Small.skn',
    own+'import\\冬天.skn',own+'import\\sub\\Deep\\Other.mbm','C:\\private\\ab0011221\\wrong.skn',
    'C:\\private\\abcdef00\\other.skn','C:\\sys\\bin\\hidden.exe','C:\\resource\\apps\\Colors.skn',
    'C:\\System\\Apps\\demo\\skin\\blue\\image.mbm','C:\\System\\Apps\\demo\\skin\\default.ini',
    ...extraPaths,
  ].map((path,index)=>({path,index,bytes:new Uint8Array(10+index),operation:1}));
  if(installer)files.push({path:'!:/sys/bin/BackupSis.exe',index:files.length,operation:2,bytes:new Uint8Array()});
  const drives=new SymbianDrives({uid:0x1234,name:'Test',vendor:'Test',version:'1',warnings:[],files},
    {sid:0xab001122,installer});
  drives.write(own+'import\\local.skn',Uint8Array.of(1,2));
  const fs=new FileServer(cpu,des,drives);
  assert.equal(fs.connect(rf),0);
  let next=RAM_BASE+4096;
  const pushed:number[]=[],freed:number[]=[];
  const traps=new Map<number,[string,number]>();
  const service=new Directory(cpu,des,drives,fs,count=>{
    const ptr=next;
    next+=Math.ceil(count/8)*8;
    return ptr;
  },ptr=>freed.push(ptr),(type,slot)=>{
    const trap=0xf0000000+traps.size*4;
    traps.set(trap,[type,slot]);
    return trap;
  });
  cpu.reg(13,RAM_BASE+cpu.size-32);
  des.initBuf16(name,256);
  const push=(ptr:number)=>pushed.push(ptr);
  function call(n:number,...args:number[]) {
    for (let i=0;i<4;i++) cpu.reg(i,args[i]??0);
    cpu.u32(cpu.reg(13),args[4]??1);
    cpu.u32(cpu.reg(13)+4,args[5]??0);
    return service.call('efsrv.dll',n,push)!;
  }
  function destroy(ptr:number) {
    cpu.reg(0,ptr);
    const [type,slot]=traps.get(cpu.u32(cpu.u32(ptr)+4))!;
    assert.equal(service.call(type,slot,push),type==='CFileMan'?ptr:0);
  }
  function configure(scan:number,path:string,mask=0,sort=1,direction=1) {
    des.write16(name,path);
    return call(124,scan,name,mask,sort,direction);
  }
  function readNext(scan:number) {
    cpu.u32(out,0xdeadbeef);
    assert.equal(call(128,scan,out),0);
    return cpu.u32(out);
  }
  function path(scan:number,ordinal:number) {
    assert.equal(call(ordinal,result,scan),result);
    assert.equal(cpu.u32(result)>>>28,1);
    return des.read16(result);
  }
  function names(dir:number) {
    return Array.from({length:call(247,dir)},(_,i)=>des.read16(call(248,dir,i)+28));
  }
  return {cpu,des,fs,drives,pushed,freed,call,destroy,configure,readNext,path,names};
}

test('RFs::GetDir returns a second owned directory list even for a files-only mask',async()=>{
  const {cpu,des,call,names,destroy}=await fixture([own+'import\\Archive\\one.txt']);
  des.write16(name,own+'import\\*');
  for(const mask of [0,16]){
    assert.equal(call(239,rf,name,mask,1,out,result),0);
    const files=cpu.u32(out),dirs=cpu.u32(result);
    assert.notEqual(files,dirs);
    assert.equal(names(files).includes('sub'),!!mask);
    destroy(files);
    assert.deepEqual(names(dirs),['Archive','sub']);
    destroy(dirs);
  }
  des.write16(name,own+'import\\s*');
  assert.equal(call(239,rf,name,0,1,out,result),0);
  assert.deepEqual(names(cpu.u32(result)),['sub']);
  destroy(cpu.u32(out));destroy(cpu.u32(result));
  assert.equal(call(239,rf,name,0,1,out,out),-6);
  des.write16(name,own+'missing\\*');
  assert.equal(call(239,rf,name,0,1,out,result),-12);
  assert.equal(cpu.u32(out),0);assert.equal(cpu.u32(result),0);
  des.write16(name,'C:\\private\\abcdef00\\*');
  assert.throws(()=>call(239,rf,name,0,1,out,result),/拒绝/);
});

test('RFs::GetDir by UID matches checked headers, preserves all three UIDs and respects the private drive',async()=>{
  const {cpu,des,drives,call,names,destroy}=await fixture();
  const header=Buffer.alloc(32);
  const values=[0x10000050,0x10003a12,0xab001122];
  values.forEach((n,i)=>header.writeUInt32LE(n,i*4));
  header.writeUInt32LE(uidCheck(header),12);
  drives.write(own+'test.store',header);
  header[12]^=1;
  drives.write(own+'bad.store',header);
  drives.write(own+'tiny.store',header.subarray(0,10));
  cpu.u32(result,values[0]);cpu.u32(result+4,0);cpu.u32(result+8,values[2]);
  des.write16(name,own+'*.STORE');
  assert.equal(call(237,rf,name,result,1,out),0);
  const list=cpu.u32(out),entry=call(248,list,0);
  assert.deepEqual(names(list),['test.store']);
  assert.deepEqual([16,20,24].map(offset=>cpu.u32(entry+offset)),values);
  destroy(list);
  cpu.u32(result+4,1);
  assert.equal(call(237,rf,name,result,1,out),0);
  assert.deepEqual(names(cpu.u32(out)),[]);
  des.write16(name,'C:/private/abcdef00/*');
  assert.throws(()=>call(237,rf,name,result,1,out),/拒绝/);
});

test('TFindFile uses the session drive first, searches other drives once and keeps TParse fields intact',async()=>{
  const {cpu,des,fs,drives,call}=await fixture(['C:\\data\\Album.txt','E:\\data\\Album.txt']);
  drives.write('D:\\data\\Album.txt',Uint8Array.of(1));
  const finder=copy+544,parser=finder+4;
  cpu.u32(finder+608,0x12345678);
  assert.equal(call(182,finder,rf),finder);
  assert.equal(cpu.u32(finder+608),0x12345678);
  assert.equal(call(179,finder),-6);
  des.initBuf16(copy,256);
  des.write16(copy,'\\data\\');
  assert.equal(call(181,finder,name,copy),-6);
  des.write16(name,'Album.txt');
  const full=()=>des.read16(fs.call(204,parser)!);
  assert.equal(call(181,finder,name,copy),0);
  assert.equal(full(),'C:\\data\\Album.txt');
  assert.equal(call(179,finder),0);
  assert.equal(full(),'E:\\data\\Album.txt');
  assert.equal(fs.call(190,result,parser),result);
  assert.equal(des.read16(result),'Album.txt');
  assert.equal(call(179,finder),0);
  assert.equal(full(),'D:\\data\\Album.txt');
  assert.equal(call(179,finder),-1);
  assert.equal(call(179,finder),-1);
  des.write16(name,'D:\\data\\Album.txt');
  des.write16(copy,'C:\\unrelated\\');
  assert.equal(call(181,finder,name,copy),0);
  assert.equal(full(),'D:\\data\\Album.txt');
  assert.equal(call(179,finder),0);
  assert.equal(full(),'E:\\data\\Album.txt');
});

test('FindWildByDir returns one sorted CDir per drive, with caller-owned lists and a copyable cursor',async()=>{
  const {cpu,des,fs,call,names,destroy}=await fixture([
    'C:\\Icons\\blue.MIF','C:\\Icons\\Green.mif','C:\\Icons\\Nested.mif\\data',
    'E:\\Icons\\sun.mif','E:\\Icons\\other.png',
  ]);
  const finder=copy+544,duplicate=finder+608;
  call(182,finder,rf);
  des.initBuf16(copy,256);
  des.write16(copy,'E:\\Icons\\');
  assert.equal(fs.call(44,rf,copy),0);
  des.write16(copy,'');
  des.write16(name,'*.mif');
  assert.equal(call(177,finder,name,copy,out),0);
  assert.equal(des.read16(finder+28),'E:\\Icons\\*.mif');
  const first=cpu.u32(out);
  assert.deepEqual(names(first),['sun.mif']);
  cpu.write(duplicate,cpu.read(finder,608));
  for(const address of [finder,duplicate]){
    assert.equal(call(180,address,result),0);
    assert.equal(des.read16(address+28),'C:\\Icons\\*.mif');
    const list=cpu.u32(result);
    assert.deepEqual(names(list),['blue.MIF','Green.mif','Nested.mif']);
    assert.equal(cpu.u32(call(248,list,2)),16);
    assert.equal(call(180,address,result),-1);
    assert.equal(cpu.u32(result),0);
    destroy(list);
  }
  assert.equal(cpu.u32(out),first);
  destroy(first);
});

test('S60 edition discovery enumerates only the ROM marker and CDir can sort its entries in place',async()=>{
  const {cpu,des,drives,call,names}=await fixture(['C:\\Icons\\red.mif','C:\\Icons\\blue.mif']);
  const finder=copy+544,path='Z:\\System\\Install\\',marker='Series60v3.1.sis';
  drives.installVersionMarker();
  assert.equal(drives.stat(path+marker).readOnly,true);
  assert.equal(drives.stat(path+marker).size,0);
  assert.throws(()=>drives.write(path+marker,Uint8Array.of(1)));
  assert.ok(!drives.snapshot().files.some(file=>/^z:/i.test(file.path)));
  call(182,finder,rf);
  des.initBuf16(copy,256);
  des.write16(copy,path);
  des.write16(name,'Series60v*.sis');
  assert.equal(call(177,finder,name,copy,out),0);
  assert.deepEqual(names(cpu.u32(out)),[marker]);
  des.write16(name,'C:\\System\\Install\\*.sis');
  assert.throws(()=>call(238,rf,name,0,1,out),/拒绝/);
  des.write16(name,'C:\\Icons\\*.mif');
  assert.equal(call(238,rf,name,0,1,out),0);
  const dir=cpu.u32(out),first=call(248,dir,0);
  assert.deepEqual(names(dir),['blue.mif','red.mif']);
  assert.equal(call(80,dir,0x401),0);
  assert.deepEqual(names(dir),['red.mif','blue.mif']);
  assert.equal(call(248,dir,1),first);
  assert.equal(call(80,dir,0x301),undefined);
});

test('FindByPath searches the session and qualified members in order, preserving leaf and session',async()=>{
  const {des,fs,call}=await fixture([
    own+'Index.dat','E:\\other\\Index.dat','D:\\third\\Index.dat','C:\\last\\Index.dat',
  ]);
  const finder=copy+544;
  call(183,finder,rf);
  des.initBuf16(copy,256);
  des.write16(copy,'C:\\other\\;D:\\third\\;\\other\\;C:\\last\\;');
  des.write16(name,'Index.dat');
  assert.equal(call(176,finder,name,copy),0);
  assert.equal(des.read16(finder+28),own+'Index.dat');
  for(const path of ['D:\\third\\','E:\\other\\','C:\\last\\']){
    assert.equal(call(179,finder),0);
    assert.equal(des.read16(finder+28),path+'Index.dat');
    assert.equal(fs.call(190,result,finder+4),result);
    assert.equal(des.read16(result),'Index.dat');
  }
  assert.equal(call(179,finder),-1);
  assert.equal(fs.sessionPath(fs.session(rf)),own);
  des.write16(name,'C:\\other\\Index.dat');
  assert.equal(call(176,finder,name,0),-1);
  assert.equal(call(179,finder),-1);
});

test('FindWildByPath advances past empty or restricted directories and clears output on error',async()=>{
  const {cpu,des,fs,call,names,destroy}=await fixture();
  const finder=copy+544;
  call(182,finder,rf);
  des.initBuf16(copy,256);
  des.write16(copy,'C:\\private\\abcdef00\\;C:\\empty\\;C:\\resource\\apps\\;'+own+'import\\');
  des.write16(name,'*.skn');
  assert.equal(call(178,finder,name,copy,out),0);
  assert.deepEqual(names(cpu.u32(out)),['Colors.skn']);
  destroy(cpu.u32(out));
  assert.equal(call(180,finder,out),0);
  assert.deepEqual(names(cpu.u32(out)),['local.skn','Piano.SKN','冬天.skn']);
  destroy(cpu.u32(out));
  assert.equal(call(180,finder,out),-1);
  assert.equal(cpu.u32(out),0);
  des.write16(name,'*.*');
  for(const path of ['C:\\private\\abcdef00\\','C:\\public\\..\\private\\abcdef00\\','C:\\sys\\bin\\']){
    des.write16(copy,path);
    cpu.u32(out,0xdeadbeef);
    assert.equal(call(177,finder,name,copy,out),-1);
    assert.equal(cpu.u32(out),0);
  }
  des.write16(name,'');
  assert.equal(call(178,finder,name,0,out),-6);
  assert.equal(call(180,finder,out),-6);
  assert.equal(fs.close(fs.session(rf)),true);
  cpu.u32(out,0xdeadbeef);
  assert.equal(call(180,finder,out),-8);
  assert.equal(cpu.u32(out),0);
});

test('TFindFile cannot disclose foreign private paths or outlive RFs',async()=>{
  const {des,fs,call}=await fixture();
  const finder=copy+544;
  assert.equal(call(183,finder,rf),finder);
  des.initBuf16(copy,256);
  for(const file of ['C:\\private\\abcdef00\\other.skn','\\private\\ab0011221\\wrong.skn']){
    des.write16(name,file);
    assert.equal(call(181,finder,name,copy),-1);
  }
  des.write16(name,own+'import\\冬天.skn');
  assert.equal(call(181,finder,name,copy),0);
  assert.equal(fs.close(fs.session(rf)),true);
  assert.equal(call(179,finder),-8);
  assert.equal(call(181,finder,name,copy),-8);
});

test('CFileMan recursive deletion protects open files, installed files, siblings and foreign directories',async()=>{
  const {des,fs,drives,freed,call,destroy}=await fixture();
  const manager=call(141,rf);
  const dir=own+'tmp\\',file=dir+'sub\\data',sibling=own+'tmp2\\data';
  drives.makeDirectory(dir+'sub\\',true);
  drives.write(file,Uint8Array.of(5));
  drives.write(sibling,Uint8Array.of(6));
  const remove=(path:string)=>{des.write16(name,path);return call(143,manager,name);};
  des.write16(name,file);
  assert.equal(fs.call(93,out,rf,name),0);
  assert.equal(remove(dir),-14);
  assert.equal(fs.call(300,out),0);
  assert.equal(remove(own+'import\\'),-21);
  assert.deepEqual(drives.read(own+'import\\local.skn'),Uint8Array.of(1,2));
  assert.equal(remove('C:\\private\\abcdef00\\'),-21);
  assert.equal(remove('C:\\'),-21);
  assert.equal(remove(dir+'..\\'),-28);
  assert.deepEqual(drives.read(file),Uint8Array.of(5));
  assert.equal(remove(dir.toUpperCase()),0);
  assert.equal(drives.hasDirectory(dir),false);
  assert.equal(drives.read(file),undefined);
  assert.deepEqual(drives.read(sibling),Uint8Array.of(6));
  assert.equal(remove(dir),-12);
  assert.equal(fs.close(fs.session(rf)),true);
  assert.equal(remove(own+'tmp2\\'),-8);
  destroy(manager);
  assert.ok(freed.includes(manager));
});

test('RFs::GetDir lists one level of public app files and keeps private paths isolated',async()=>{
  const {cpu,des,call,names,destroy}=await fixture();
  des.write16(name,'C:\\System\\Apps\\demo\\skin\\');
  assert.equal(call(238,0,name,16,1,out),-8);
  assert.equal(call(238,rf,name,16,1,out),0);
  assert.deepEqual(names(cpu.u32(out)),['blue','default.ini']);
  destroy(cpu.u32(out));
  assert.equal(call(238,rf,name,0,1,out),0);
  assert.deepEqual(names(cpu.u32(out)),['default.ini']);
  destroy(cpu.u32(out));
  des.write16(name,'C:\\System\\Apps\\absent\\');
  assert.equal(call(238,rf,name,0,1,out),-12);
  assert.equal(cpu.u32(out),0);
  des.write16(name,'C:\\private\\abcdef00\\');
  assert.throws(()=>call(238,rf,name,16,1,out),/拒绝/);
});

test('GetDir and CDirScan can address public package folders by name without publishing them at the root',async()=>{
  const {cpu,des,call,configure,readNext,names,destroy,path}=await fixture([
    'C:/ShareDemo/ExplainFile.txt','C:/ShareDemo/2000ABCD.SISX','C:/ShareDemo/Images/icon.png',
    'E:/Other Public Folder/document.txt',
  ]);
  function list(pattern:string){
    des.write16(name,pattern);
    assert.equal(call(238,rf,name,16,1,out),0);
    const ptr=cpu.u32(out);
    const entries=names(ptr);
    destroy(ptr);
    return entries;
  }
  assert.deepEqual(list('C:/*'),['private','resource']);
  assert.deepEqual(list('!:/sHaReDeMo/*.sis*'),['2000ABCD.SISX']);
  assert.deepEqual(list('E:/Other Public Folder/'),['document.txt']);
  assert.deepEqual(list('E:/*'),[]);
  assert.deepEqual(list('C:/ShareDemo/*.missing'),[]);
  des.write16(name,'C:/Missing Public Folder/*.sisx');
  cpu.u32(out,0xdeadbeef);
  assert.equal(call(238,rf,name,16,1,out),-12);
  assert.equal(cpu.u32(out),0);

  const scan=call(126,rf);
  assert.equal(configure(scan,'/ShareDemo/*.*'),0);
  const root=readNext(scan);
  assert.deepEqual(names(root),['2000ABCD.SISX','ExplainFile.txt']);
  assert.equal(cpu.u32(call(248,root,0)),1); // installed, read-only
  const images=readNext(scan);
  assert.deepEqual(names(images),['icon.png']);
  assert.equal(path(scan,129),'C:\\ShareDemo\\Images\\');
  assert.equal(readNext(scan),0);
  for(const ptr of [root,images,scan])destroy(ptr);
});

test('RFs finds a virtual ShareDemo backup and RFile can read but cannot modify it',async()=>{
  const installer=Uint8Array.of(0x7a,0,0xff,0x43);
  const {cpu,des,fs,call,drives,destroy}=await fixture(['!:/ShareDemo/ExplainFile.txt'],installer);
  const before=drives.snapshot();
  des.write16(name,'C:/ShareDemo/*.sisx');
  assert.equal(call(238,rf,name,0,1,out),0);
  const list=cpu.u32(out);
  assert.equal(call(247,list),1);
  const entry=call(248,list,0);
  assert.equal(cpu.u32(entry),1);
  assert.equal(cpu.u32(entry+4),installer.length);
  des.write16(name,'C:/ShareDemo/'+des.read16(entry+28));
  destroy(list);
  cpu.reg(3,0);
  assert.equal(fs.call(93,result,rf,name),0);
  des.initBuf8(copy,16);
  assert.equal(fs.call(255,result,copy),0);
  assert.equal(des.read8(copy),String.fromCharCode(...installer));
  assert.equal(fs.call(97,result,copy),-21);
  assert.equal(fs.call(300,result),0);
  cpu.reg(3,0x200);
  assert.equal(fs.call(93,result,rf,name),-21);
  assert.equal(fs.call(108,result,rf,name),-21);
  assert.equal(fs.call(65,rf,name),-21);
  assert.deepEqual(drives.snapshot(),before);
});

test('named public folder access still filters foreign SIDs and protects system trees on each drive',async()=>{
  const {cpu,des,call,configure,readNext,names,destroy}=await fixture([
    'E:/Private/AB001122/data.ini','E:/Private/ab0011220/foreign.ini','E:/Private/01234567/hidden.ini',
    'C:/System/Install/log.txt','C:/System/AppsExtra/hidden.txt','C:/System/Data/config.ini',
  ]);
  const scan=call(126,rf);
  for(const root of ['C:/Sys/','C:/SYS/bin/','C:/sYstem/','C:/System/Install/','C:/System/AppsExtra/',
    'E:/PRIVATE/ab0011220/','E:/Private/01234567/','D:/Private/01234567/','Z:/sys/bin/']){
    des.write16(name,root+'*');
    cpu.u32(out,0xdeadbeef);
    assert.throws(()=>call(238,rf,name,16,1,out),/拒绝/,root);
    assert.equal(cpu.u32(out),0);
    assert.throws(()=>configure(scan,root),/拒绝/,root);
  }
  for(const root of ['C:/Public/../sys/bin/','E:/Public/../Private/01234567/']){
    des.write16(name,root);
    assert.throws(()=>call(238,rf,name,16,1,out),/路径/);
    assert.equal(cpu.u32(out),0);
  }
  assert.equal(configure(scan,'E:/private/',16),0);
  const ids=readNext(scan),files=readNext(scan);
  assert.deepEqual(names(ids),['AB001122']);
  assert.deepEqual(names(files),['data.ini']);
  assert.equal(readNext(scan),0);
  assert.equal(configure(scan,'C:/System/Data/'),0);
  const systemData=readNext(scan);
  assert.deepEqual(names(systemData),['config.ini']);
  for(const ptr of [ids,files,systemData,scan])destroy(ptr);
});

test('NewLC and NextL scan filtered skin entries, preserving names, sizes and relative paths',async()=>{
  const {cpu,des,pushed,freed,call,configure,readNext,path,names,destroy}=await fixture();
  const scan=call(127,rf);
  assert.deepEqual(pushed,[scan]);
  assert.equal(configure(scan,'import\\*.skn'),0);
  const root=readNext(scan);
  assert.deepEqual(names(root),['local.skn','Piano.SKN','冬天.skn']);
  assert.equal(path(scan,129),own+'import\\');
  assert.equal(path(scan,125),'\\');
  const entry=call(248,root,1);
  assert.equal(call(110,copy,entry),copy);
  assert.equal(cpu.u32(copy),1);
  assert.equal(cpu.u32(copy+4),10);
  assert.equal(des.read16(copy+28),'Piano.SKN');
  assert.throws(()=>call(248,root,3),/下标/);
  const sub=readNext(scan);
  assert.deepEqual(names(sub),['Small.skn']);
  assert.equal(path(scan,129),own+'import\\sub\\');
  assert.equal(path(scan,125),'\\sub\\');
  const empty=readNext(scan);
  assert.ok(empty);
  assert.deepEqual(names(empty),[]);
  assert.equal(readNext(scan),0);
  assert.equal(readNext(scan),0);
  for (const ptr of [root,sub,empty,scan]) destroy(ptr);
  assert.deepEqual(freed,[root,sub,empty,scan]);
  assert.equal(call(247,root),undefined);
  assert.equal(call(128,scan,out),undefined);
});

test('NewL scans leaf-first, handles attribute filtering and can restart at another root',async()=>{
  const {call,pushed,configure,readNext,names,path}=await fixture();
  const scan=call(126,rf);
  assert.deepEqual(pushed,[]);
  assert.equal(configure(scan,own+'import\\*.*',0x40000010,1,0),0);
  assert.deepEqual(names(readNext(scan)),[]);
  assert.equal(path(scan,125),'\\sub\\Deep\\');
  assert.deepEqual(names(readNext(scan)),['Deep']);
  assert.deepEqual(names(readNext(scan)),['sub']);
  assert.equal(readNext(scan),0);
  assert.equal(configure(scan,'import\\*.skn',0x40000001,0x401),0);
  assert.deepEqual(names(readNext(scan)),['冬天.skn','Piano.SKN']);
  assert.equal(configure(scan,'import\\*',0x10,2),0);
  assert.deepEqual(names(readNext(scan)),['sub','Piano.mbm','local.skn','Piano.SKN','冬天.skn']);
  assert.equal(configure(scan,'import\\*',0x48000000),undefined);
  assert.equal(configure(scan,'import\\*',0,0x301),undefined);
  assert.equal(configure(scan,'/resource/apps/C?lors.skn'),0);
  assert.deepEqual(names(readNext(scan)),['Colors.skn']);
  assert.equal(readNext(scan),0);
});

test('root enumeration only visits this SID and resources, rejecting traversal and stale RFs sessions',async()=>{
  const {cpu,fs,call,configure,readNext,names}=await fixture();
  assert.throws(()=>call(127,0),/RFs/);
  const scan=call(126,rf);
  assert.equal(configure(scan,'C:\\',0x10),0);
  const all:string[]=[];
  for (let dir=readNext(scan);dir;dir=readNext(scan)) {
    all.push(...names(dir));
    call(85,dir);
  }
  assert.ok(all.includes('Colors.skn') && all.includes('Piano.SKN'));
  assert.ok(!all.some(n=>['sys','hidden.exe','abcdef00','ab0011221','other.skn','wrong.skn'].includes(n)));
  for (const bad of ['C:/private/ab0011221/','C:/private/abcdef00/','C:/sys/bin/','//host/dir/']) {
    assert.throws(()=>configure(scan,bad),/拒绝/);
  }
  assert.throws(()=>{configure(scan,own+'..\\ab0011221\\');readNext(scan);},/路径/);
  assert.throws(()=>{configure(scan,'X:\\resource\\');readNext(scan);},/盘符/);
  assert.equal(configure(scan,'import\\*.skn'),0);
  fs.close(cpu.u32(rf));
  assert.equal(fs.connect(rf),0);
  assert.throws(()=>readNext(scan),/会话/);
  assert.equal(call(130,scan),0);
});
