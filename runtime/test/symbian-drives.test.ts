import assert from 'node:assert/strict';
import test from 'node:test';
import {SymbianDrives} from '../src/core/symbian/drives';
import type {SisFile,SisPackage} from '../src/core/symbian/sis';

const uid = 0x2000b1a0;
const file = (path:string, index=0, operation=1):SisFile => ({
  path,index,operation,bytes:Buffer.of(index),
});
const pkg = (...files:SisFile[]):SisPackage => ({
  name:'Sample',version:'1.0.0',vendor:'Example',uid,files,warnings:[],
});

test('mounts SIS targets in guest C/E, preserving display case and isolating all buffers',()=>{
  const main = file('!:\\sys\\bin\\App.EXE',1);
  const drives = new SymbianDrives(pkg(main,file('c:/Resource/Apps/App.Rsc',2),
    file('e:\\sys\\bin\\Helper.exe',3),file('C:/data/other.exe')));
  assert.deepEqual(drives.executables,['C:\\sys\\bin\\App.EXE','E:\\sys\\bin\\Helper.exe']);
  assert.match(drives.warnings.join(' '),/多个可执行文件/);
  assert.deepEqual(drives.list('c:/'),['Resource','data','private','sys']);
  assert.deepEqual(drives.list('!:\\RESOURCE\\apps'),['App.Rsc']);
  assert.deepEqual(drives.list('e:/SYS/Bin/'),['Helper.exe']);
  assert.deepEqual(drives.list('D:/'),[]);
  assert.equal(drives.read('Z:/sys/bin/App.exe'),undefined);
  main.bytes[0] = 99;
  drives.read('c:/SYS/bin/app.exe')![0] = 100;
  assert.equal(drives.read('!:/sys/bin/App.exe')![0],1);
  assert.deepEqual(drives.snapshot(),{version:1,uid,files:[]});
});

test('system font is read-only, discoverable on Z: and excluded from the private volume',()=>{
  const path='Z:/resource/fonts/Sans.ttf';
  const drives=new SymbianDrives(pkg(file(path,4)));
  assert.equal(drives.read(path),undefined);
  const bytes=Uint8Array.of(0,1,0,0);
  drives.installSystemFont(bytes);
  bytes.fill(0);
  assert.deepEqual(drives.list('z:/Resource/Fonts/'),['Sans.ttf']);
  assert.deepEqual(drives.read(path),Uint8Array.of(0,1,0,0));
  assert.deepEqual(drives.volume(25),{capacity:4,free:0});
  assert.throws(()=>drives.installSystemFont(bytes),/ROM/);
  assert.throws(()=>drives.write(path,bytes),/不可写/);
  assert.equal(drives.remove(path),false);
  assert.deepEqual(drives.snapshot(),{version:1,uid,files:[]});
});

test('ShareDemo mounts the original installer read-only without launching BackupSis or storing it in saves',()=>{
  const app=pkg(file('!:/sys/bin/App.exe'),file('!:/SYS/BIN/BackupSis.exe',1,2),
    file('C:/ShareDemo/ExplainFile.txt',2));
  const installer=Uint8Array.of(0x7a,0x1a,0x20,0x10,0xff,0);
  const original=installer.slice();
  const drives=new SymbianDrives(app,{installer,sid:0xabcdef01});
  const path='C:\\ShareDemo\\2000b1a0.sisx';
  assert.deepEqual(drives.executables,['C:\\sys\\bin\\App.exe']);
  assert.equal(drives.read('C:/sys/bin/BackupSis.exe'),undefined);
  assert.deepEqual(drives.list('C:/sharedemo/'),['2000b1a0.sisx','ExplainFile.txt']);
  assert.deepEqual(drives.stat(path),{path,size:installer.length,readOnly:true});
  installer.fill(0);
  drives.read(path)!.fill(0);
  assert.deepEqual(drives.read('!:/SHAREDEMO/2000B1A0.SISX'),original);
  assert.equal(drives.freeSpace,SymbianDrives.capacity);
  assert.throws(()=>drives.write(path,Uint8Array.of(1)),/只读/);
  assert.equal(drives.remove(path),false);
  assert.equal(drives.removeTree('C:/ShareDemo/',[]),-21);
  assert.deepEqual(drives.snapshot(),{version:1,uid,files:[]});
  drives.write(drives.privatePath+'prefs',Uint8Array.of(7));
  const saved=drives.snapshot();
  assert.deepEqual(saved.files,[{path:drives.privatePath+'prefs',base64:'Bw=='}]);
  assert.throws(()=>drives.restore({...saved,files:[{path,base64:'AA=='}]}),/只读/);
  assert.deepEqual(drives.snapshot(),saved);
  assert.deepEqual(drives.read(path),original);
  const restarted=new SymbianDrives(app,{sid:0xabcdef01});
  restarted.restore(saved);
  assert.equal(restarted.read(path),undefined);
  assert.deepEqual(restarted.read(restarted.privatePath+'prefs'),Uint8Array.of(7));
});

test('ShareDemo requires a matching helper and marker on the same drive and preserves existing packages',()=>{
  const helper=file('E:/sys/bin/BACKUPSIS.EXE',1,2),marker=file('e:/ShareDemo/EXPLAINFILE.TXT',2);
  const installer=Uint8Array.of(1,2,3);
  const path='E:/ShareDemo/2000b1a0.sisx';
  const drives=new SymbianDrives(pkg(helper,marker),{installer});
  assert.deepEqual(drives.read(path),installer);
  assert.equal(drives.read('C:/ShareDemo/2000b1a0.sisx'),undefined);
  for(const app of [
    pkg(marker),pkg(helper),pkg({...helper,operation:1},marker),
    pkg({...helper,conditional:true,condition:'skip'},marker),
    pkg(file('C:/sys/bin/BackupSis.exe',1,2),marker),
    pkg(helper,file('E:/Other/ExplainFile.txt')),
    pkg(helper,file('E:/ShareDemo/ExplainFile.txt.bak')),
  ])assert.equal(new SymbianDrives(app,{installer}).read(path),undefined);
  for(const missing of [undefined,new Uint8Array(),new Uint8Array(SymbianDrives.maxFileSize+1)])
    assert.equal(new SymbianDrives(pkg(helper,marker),{installer:missing}).read(path),undefined);
  for(const leaf of ['original.SIS','original.SiSx']){
    const existing=new SymbianDrives(pkg(helper,marker,file('E:/ShareDemo/'+leaf,7)),{installer});
    assert.equal(existing.read(path),undefined);
    assert.deepEqual(existing.read('E:/ShareDemo/'+leaf),Uint8Array.of(7));
  }
});

test('app resource fallback accepts a single mounted language on the EXE drive only',()=>{
  const exe='C:/sys/bin/APP.exe',base='C:/resource/apps/app.';
  const pick=(...extra:SisFile[])=>new SymbianDrives(pkg(file(exe),file(base+'R16',16),
    file(base+'r99.bak',10),file('E:/resource/apps/App.rsc',20),file(base+'dll',3),
    {...file(base+'r01',5),conditional:true,condition:'skip'},...extra)).appResource(exe)?.[0];
  assert.equal(pick(),16);
  const fallback=new SymbianDrives(pkg(file(exe),file(base+'R16',16)));
  assert.equal(fallback.appLanguage(exe),16);
  assert.equal(fallback.appLanguage('E:/sys/bin/App.exe'),fallback.language);
  assert.equal(pick(file(base+'r123',4)),undefined);
  assert.equal(pick(file(base+'r01',6)),6);
  assert.equal(pick(file(base+'r01',6),file(base+'rsc',7)),7);
});

test('AppUi prefers the requested mounted language and never falls through to a different drive',()=>{
  const exe='C:/sys/bin/App.exe',base='C:/resource/apps/App.r';
  const p=pkg(file(exe),file(base+'01',1),file(base+'31',31),file(base+'123',123),
    file(base+'sc',2),file('E:/resource/apps/App.r30',30));
  for(const [language,value] of [[31,31],[1,1],[123,123],[30,2]])
    assert.equal(new SymbianDrives({...p,language}).appResource(exe)![0],value);
});

test('legacy app resources use the matching installed EXE directory only after standard lookup',()=>{
  const exe='C:/sys/bin/App.exe',path='C:/System/Apps/APP/App.Rsc';
  const app=(...extra:SisFile[])=>new SymbianDrives(pkg(file(exe),file('E:/System/Apps/App/App.Rsc',1),
    file('C:/System/Apps/Other/App.Rsc',2),...extra));
  const drives=app();
  drives.write(path,Uint8Array.of(4));
  assert.equal(drives.appResource(exe),undefined);
  const legacy=app(file(path,3));
  legacy.appResource(exe)!.fill(9);
  assert.equal(legacy.appResource(exe)![0],3);
  assert.equal(app(file(path,3),file('C:/Resource/Apps/App.rsc',5)).appResource(exe)![0],5);
});

test('omits ambiguous targets, conditional branches and actions with explicit warnings',()=>{
  const app = pkg(file('C:/sys/bin/alt.exe'),file('!:/sys/bin/Alt.exe',1),
    file('c:/sys/BIN/ALT.EXE',2),{...file('C:/sys/bin/lang.exe'),conditional:true},
    file('',1,4),file('C:/sys/bin/setup.exe',2,2));
  app.warnings.push('nested');
  const drives = new SymbianDrives(app);
  assert.deepEqual(drives.executables,[]);
  assert.equal(drives.read('c:/sys/bin/alt.exe'),undefined);
  assert.equal(drives.warnings[0],'nested');
  assert.match(drives.warnings.join(' '),/1 条条件.*2 条非文件.*1 个有多份/);
  assert.deepEqual(app.warnings,['nested']);
  assert.throws(()=>new SymbianDrives(pkg(file('c:/a'),file('!:/A/b'))),/冲突/);
});

test('Z is a read-only trusted ROM. Package files, system paths and other SIDs stay protected',()=>{
  const rom = new Map([['Z:/resource/apps/lang.rsc',Buffer.of(21)]]);
  const app = pkg(file('z:/Resource/Apps/LANG.rsc',2),file('C:/data/source',3));
  const drives = new SymbianDrives(app,{rom,sid:0x1234});
  rom.get('Z:/resource/apps/lang.rsc')![0] = 0;
  assert.equal(drives.read('z:/resource/apps/lang.rsc')![0],21);
  assert.match(drives.warnings.join(' '),/只读 Z/);
  assert.equal(drives.privatePath,'C:\\private\\00001234\\');
  for (const path of ['Z:/new','c:/data/SOURCE','c:/data/source/child','c:/data',
    'E:/SYS/bin/file','c:/resource/data','c:/private','c:/private/00001234',
    'c:/private/000012345/foo','D:/private/2000b1a0/mail'])
    assert.throws(()=>drives.write(path,Buffer.of(1)),/S60/);
  drives.write('E:/PRIVATE/00001234/settings',Buffer.of(9));
  assert.equal(drives.read('e:/private/00001234/settings')![0],9);
  assert.throws(()=>new SymbianDrives(app,{rom:new Map([['c:/fake',Buffer.of(0)]])}),/ROM/);
});

test('rejects host, relative, malformed and traversing paths on all file operations',()=>{
  const drives = new SymbianDrives(pkg());
  for (const path of ['/tmp/a','file:///c:/x','\\\\server\\file','A:/file','c:abc','C:/',
    'c:/a/','c:/a//b','C:\\a/..\\b','C:/./foo','C:/foo:x','E:/a*.txt','C:/a\0b',
    'c:/name.','c:/name ','c:/'+'a'.repeat(254)]) {
    assert.throws(()=>drives.write(path,Buffer.of(1)),/路径/);
    assert.throws(()=>drives.read(path),/路径/);
    assert.throws(()=>new SymbianDrives(pkg(file(path))),/路径/);
  }
  assert.throws(()=>drives.list('C:/data/../'),/路径/);
});

test('isolates mutable layers, serializes only C/E changes and clears RAM on restore',()=>{
  const app = pkg(file('C:/data/original'));
  const a = new SymbianDrives(app), b = new SymbianDrives(app);
  const data = Buffer.from([0,1,128,255]);
  a.write(a.privatePath+'Profile',Buffer.of(5));
  a.write('c:/PRIVATE/2000b1a0/profile',data);
  data.fill(0);
  a.write('e:/documents/file',new Uint8Array());
  a.write('d:/cache',Buffer.of(7));
  assert.equal(a.read('d:/cache')![0],7);
  assert.equal(b.read(a.privatePath+'Profile'),undefined);
  const save = JSON.parse(JSON.stringify(a.snapshot()));
  assert.deepEqual(save.files,[
    {path:a.privatePath+'Profile',base64:'AAGA/w=='},
    {path:'E:\\documents\\file',base64:''},
  ]);
  b.write('d:/tmp',Buffer.of(99));
  b.restore(save);
  assert.deepEqual(b.snapshot(),save);
  assert.equal(b.read('d:/tmp'),undefined);
  assert.deepEqual(b.read('E:/documents/file'),new Uint8Array());
  assert.deepEqual(b.read(a.privatePath+'PROFILE'),Uint8Array.of(0,1,128,255));
  assert.equal(b.read('c:/data/original')![0],0);
});

test('restores atomically and rejects invalid snapshots, collisions and oversized changes',()=>{
  const drives = new SymbianDrives(pkg(file('C:/data/existing')));
  drives.write('c:/safe',Buffer.of(100));
  const save = drives.snapshot();
  const bad = [null,{},[],{...save,version:2},{...save,uid:uid+1},{...save,files:Array(513).fill(null)}];
  for (const path of ['D:/bad','!:/SAFE','C:/safe/file','C:/data/existing','Z:/bad','E:/../bad'])
    bad.push({...save,files:[...save.files,{path,base64:''}]});
  for (const base64 of [null,123,'bad!','ab==','a','AAAA\n','a'.repeat(12*1024*1024)])
    bad.push({...save,files:[...save.files,{path:'C:/bad',base64}]});
  for (const candidate of bad) {
    assert.throws(()=>drives.restore(candidate));
    assert.deepEqual(drives.snapshot(),save);
  }
  const bytes = new Uint8Array(8*1024*1024+1);
  assert.throws(()=>drives.write('C:/bad',bytes),/上限/);
  for (let i=0;i<3;i++) drives.write('c:/large'+i,bytes.subarray(1));
  assert.throws(()=>drives.write('C:/more',bytes.subarray(1)),/容量/);
  drives.write('c:/large0',bytes.subarray(1));
  assert.equal(drives.read('c:/more'),undefined);
});

test('queries implicit directories and creates empty folders with Symbian path semantics',()=>{
  const drives = new SymbianDrives(pkg(file('!:/Data/Initial/item'), file('C:/resource/Apps/App.Rsc')));
  for (const path of ['C:/','!:/','E:/','D:/','Z:/',drives.privatePath,'c:/data','C:/DATA/initial/','c:/resource/apps'])
    assert.equal(drives.hasDirectory(path),true,path);
  assert.equal(drives.hasDirectory('C:/Data/Initial/item'),false);
  assert.equal(drives.makeDirectory('!:/data/INITIAL/',true),-11);
  assert.equal(drives.makeDirectory('C:/Data/Initial/item',false),-11);
  assert.equal(drives.makeDirectory('C:/Data/Initial/item/sub',true),-12);
  assert.equal(drives.makeDirectory('C:/Data/Music/Empty/',false),-12);
  assert.equal(drives.hasDirectory('C:/Data/Music'),false);
  assert.equal(drives.makeDirectory('C:/Data/Music/Empty/',true),0);
  assert.equal(drives.makeDirectory('!:/data/MUSIC/empty',true),-11);
  assert.equal(drives.makeDirectory('C:/DATA/Music/More',false),0);
  assert.deepEqual(drives.list('c:/data/'),['Initial','Music']);
  assert.deepEqual(drives.list('!:/DATA/Music'),['Empty','More']);
  assert.deepEqual(drives.list('C:/Data/Music/Empty/'),[]);
  drives.write('C:/data/music/Empty/song',Buffer.of(7));
  assert.deepEqual(drives.list('C:/Data/Music/Empty'),['song']);
  assert.equal(drives.remove('C:/data/music/empty/song'),true);
  assert.equal(drives.hasDirectory('C:/data/music/empty'),true);
  assert.throws(()=>drives.write('C:/Data/Music/empty',Buffer.of(8)),/目录/);
  assert.throws(()=>drives.updateFiles([['C:/Data/Music',Buffer.of(2)]]),/目录/);
  drives.write('E:/Books/Book',Buffer.of(3));
  assert.equal(drives.hasDirectory('E:/books/'),true);
  assert.equal(drives.makeDirectory('E:/Books/book/subdir',true),-12);
  assert.equal(drives.makeDirectory('E:/Books/Notes',false),0);
  drives.remove('e:/books/book');
  assert.throws(()=>drives.write('E:/BOOKS',Buffer.of(1)),/目录/);
});

test('directory creation enforces drive and SID boundaries and persists only new C/E entries',()=>{
  const app = pkg(file('C:/Data/one'));
  const drives = new SymbianDrives(app,{sid:0xab123400});
  const before = drives.snapshot();
  for (const name of ['C:/private/ab1234000/new','E:/PRIVATE/ab123401/secret','C:/private/',
    'C:/sys/bin/new','D:/RESOURCE/Apps','Z:/Data'])
    assert.equal(drives.makeDirectory(name,true),-21,name);
  for (const name of ['X:/Dir','C:relative','C:/Bad/../Dir','C:/bad//dir','C:/bad*/','/host/path','C:/'+'z'.repeat(254)])
    assert.equal(drives.makeDirectory(name,true),-28,name);
  assert.deepEqual(drives.snapshot(),before);
  assert.equal(drives.makeDirectory('D:/Tmp/Results',true),0);
  assert.equal(drives.makeDirectory(drives.privatePath+'Saved\\',false),0);
  assert.equal(drives.makeDirectory('e:/Private/AB123400/Settings',true),0);
  drives.write('E:/private/ab123400/Settings/theme',Buffer.of(7));
  const saved = JSON.parse(JSON.stringify(drives.snapshot()));
  assert.deepEqual(saved.directories,[drives.privatePath+'Saved','E:\\Private\\AB123400','E:\\Private\\AB123400\\Settings']);
  const other = new SymbianDrives(app,{sid:0xab123401});
  assert.throws(()=>other.restore(saved),/目录/);
  assert.deepEqual(other.snapshot(),before);
  drives.restore(saved);
  assert.deepEqual(drives.snapshot(),saved);
  assert.equal(drives.hasDirectory('D:/tmp'),false);
  assert.deepEqual(drives.list(drives.privatePath),['Saved']);
  assert.equal(drives.hasDirectory('e:/private/ab123400/settings/'),true);
  drives.restore(before);
  assert.equal(drives.hasDirectory(drives.privatePath+'Saved'),false);
  assert.deepEqual(drives.snapshot(),before);
});

test('directory budgets and malformed directory snapshots fail atomically',()=>{
  const drives = new SymbianDrives(pkg(file('C:/data/item')));
  assert.equal(drives.makeDirectory('C:/existing',false),0);
  drives.write('C:/profile',Buffer.of(1));
  const save=drives.snapshot();
  for (const directories of [null,1,{},'C:/bad',[null],['D:/tmp'],['Z:/tmp'],['C:/resource/apps'],['E:/sys'],
    ['C:/private/another'],['C:/private/2000b1a0'],['C:/'],['C:/data'],['C:/data/item'],['C:/data/item/dir'],
    ['C:/profile'],['C:/profile/dir'],['C:/one','!:/One/'],['C:/../tmp'],Array(513).fill('C:/one')]) {
    assert.throws(()=>drives.restore({...save,directories}));
    assert.deepEqual(drives.snapshot(),save);
  }
  drives.restore({version:1,uid,files:[{path:'C:/existing',base64:''}]});
  assert.equal(drives.hasDirectory('C:/existing'),false);
  assert.equal(drives.read('C:/existing')!.length,0);
  for (let i=0;i<511;i++) assert.equal(drives.makeDirectory('E:/d'+i,false),0);
  assert.equal(drives.makeDirectory('E:/Last/Deep',true),-21);
  assert.equal(drives.hasDirectory('E:/Last'),false);
  assert.equal(drives.makeDirectory('E:/Last',false),0);
  assert.equal(drives.makeDirectory('E:/TooMany',false),-21);
  const full=drives.snapshot();
  assert.equal(full.directories?.length,512);
  drives.restore(full);
  assert.deepEqual(drives.snapshot(),full);
});
