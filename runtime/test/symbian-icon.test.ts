import assert from 'node:assert/strict';
import test from 'node:test';
import {SymbianDrives} from '../src/core/symbian/drives';
import {getSymbianApplication} from '../src/core/symbian/application';
import {mbmFile} from '../src/core/symbian/mbm';
import type {SisFile} from '../src/core/symbian/sis';
import {exe,uid} from './fixtures/symbian';

const resources='!:/resource/apps/';
const reg='!:/private/10003a3f/import/apps/';
const target='C:\\sys\\bin\\Clock.exe';
const icon='/resource/apps/pictures/clockIcon.mbm';
const path='/resource/apps/Caption';
const link=0xabcde002;

function u32(n:number){
  const b=Buffer.alloc(4);b.writeUInt32LE(n);return b;
}
function resource(records:Buffer[],type=0,appUid=0){
  // Uncompressed RSC records and an absolute offset table.
  const index=20+records.reduce((n,b)=>n+b.length,0);
  const bytes=Buffer.alloc(index+2*(records.length+1));
  bytes.writeUInt32LE(0x101f4a6b,0);
  bytes.writeUInt32LE(type,4);
  bytes.writeUInt32LE(appUid,8);
  let offset=20;
  records.forEach((b,i)=>{
    bytes.writeUInt16LE(offset,index+2*i);
    b.copy(bytes,offset);offset+=b.length;
  });
  bytes.writeUInt16LE(index,bytes.length-2);
  return bytes;
}
function text(s:string,offset=0){
  return s?Buffer.concat([offset%2?Buffer.of(s.length):Buffer.of(s.length,0xab),Buffer.from(s,'utf16le')]):Buffer.of(0);
}
function registration(name='Clock',id=uid,file=path,idLink=link){
  return resource([Buffer.concat([Buffer.alloc(8),text(name),u32(0),text(file),u32(idLink)])],0x101f8021,id);
}
function local(title='闹钟',art=icon,short='短名',count=1){
  const first=text(short),caption=text(title,first.length);
  const info=Buffer.concat([Buffer.alloc(8),first,Buffer.alloc(8),caption,Buffer.of(count,0),
    text(art,first.length+caption.length),Buffer.alloc(3)]);
  return resource([Buffer.concat([u32(4),u32(link-1)]),info]);
}
function file(path:string,bytes:Uint8Array,other:Partial<SisFile>={}):SisFile{
  return {path,bytes,operation:1,index:0,...other};
}
function mount(...files:SisFile[]){
  return new SymbianDrives({uid:42,language:31,warnings:[],name:'Suite',vendor:'Sample',version:'1',files});
}
function program(id=uid){
  const image=exe([0xe12fff1e]);image.writeUInt32LE(id,8);return image;
}
const main=file(target,program());
const registrationFile=file(reg+'Suite_REG.RSC',registration());
const bitmap=mbmFile({width:48,height:48,mode:7,stride:96},new Uint8Array(96*48))!.encode();
const artwork=file('!:'+icon,bitmap);
const label=file(resources+'CAPTION.r31',local());

test('registered legacy System/apps resources can supply a caption and link to the installed icon',()=>{
  const folder='/system/apps/Clock/Clock';
  const legacy=file('!:'+folder+'.rsc',local('闹钟'),{operation:0,conditional:true,condition:'match'});
  const selected=file(reg+'Clock_reg.rsc',registration('Clock',uid,folder));
  const app=getSymbianApplication(mount(main,selected,artwork,legacy));
  assert.equal(app.name,'闹钟');
  assert.equal(app.icon?.type,'image/png');
  assert.equal(getSymbianApplication(mount(main,selected,artwork,{...legacy,condition:'skip'})).name,undefined);
  assert.equal(getSymbianApplication(mount(main,selected,artwork,{...legacy,bytes:local('????')})).name,'短名');
});

test('links the selected EXE to its registered UID, language and nested icon, ignoring the installer UID',()=>{
  const suite=mount(main,registrationFile,artwork,label,file(resources+'caption.rsc',local('Neutral')),
    file(resources+'caption.r01',local('Clock')),file('!:/sys/bin/Helper.exe',program(uid+1)));
  const app=getSymbianApplication(suite);
  assert.equal(app.uid,uid);
  assert.equal(app.name,'闹钟');
  assert.equal(app.icon?.type,'image/png');
  assert.equal(getSymbianApplication(suite,'c:/SYS/bin/clock.exe').icon?.size,app.icon.size);
  assert.deepEqual(getSymbianApplication(suite,'C:/sys/bin/helper.exe'),{});
  assert.deepEqual(getSymbianApplication(suite,'invalid'),{});
  assert.deepEqual(suite.snapshot().files,[]);
});

test('multiple applications have independent captions and icons, with no implicit first EXE',()=>{
  const other='C:\\sys\\bin\\Read.exe';
  const suite=mount(main,registrationFile,artwork,label,file(other,program(uid+1)),
    file(reg+'Other_reg.rsc',registration('Read.exe',uid+1,'C:/resource/apps/Read')),
    file(resources+'Read.r01',local('',icon,'Reader',0)));
  assert.deepEqual(getSymbianApplication(suite),{});
  assert.deepEqual(getSymbianApplication(suite,other),{uid:uid+1,name:'Reader'});
  assert.equal(getSymbianApplication(suite,target).name,'闹钟');
  assert.ok(getSymbianApplication(suite,target).icon);
});

function vector(){
  const svg=Buffer.from('<svg viewBox="0 0 12 12"><circle cx="6" cy="6" r="5"/></svg>');
  const size=32+svg.length;
  const header=[0x34232342,2,16,2,32,size,32,size,0x34232343,1,32,svg.length,1,0,0,0];
  return Buffer.concat([...header.map(u32),svg]);
}

test('a zero bitmap count permits only an explicit link to the application’s own scalable AIF',()=>{
  const art='/resource/apps/Clock_aif.mif';
  const info=(ref:string)=>getSymbianApplication(mount(main,registrationFile,file('!:'+art,vector()),
    file(resources+'Other_aif.mif',vector()),file(resources+'Caption.r31',local('Clock',ref,'',0))));
  assert.equal(info(art).icon?.type,'image/svg+xml');
  assert.equal(info('').icon,undefined);
  assert.equal(info('/resource/apps/Other_aif.mif').icon,undefined);
});

test('a nested MIF on the installed drive wins over guessed names and view resources',async()=>{
  const mif=vector();
  const folder='E:/resource/apps/';
  const suite=mount(file('E:/sys/bin/Clock.exe',program()),
    file(reg.replace('!','E')+'Clock_reg.rsc',registration()),
    file(folder+'caption.r31',local('Time','\\resource\\apps\\Time\\ui.mif')),
    file(folder+'TIME/UI.MIF',mif),file(folder+'Clock_aif.mbm',bitmap),
    file('C:/resource/apps/time/ui.mif',Buffer.of(1)));
  const result=getSymbianApplication(suite);
  assert.equal(result.name,'Time');
  assert.equal(result.icon?.type,'image/svg+xml');
  assert.match(await result.icon.text(),/<circle/);
});

test('uncorroborated localized registration may supply metadata but never promote an installer action',()=>{
  const localized=file(reg+'Clock_reg.r31',registration());
  const suite=mount(main,localized,artwork,file(resources+'caption.r31',local('闹钟',icon,'')));
  assert.equal(suite.mainExecutable,undefined);
  assert.equal(getSymbianApplication(suite).name,'闹钟');
  const action=mount({...main,operation:2},localized,artwork,label);
  assert.deepEqual(action.executables,[]);
  assert.deepEqual(getSymbianApplication(action),{});
});

test('a single numeric EOpRun registration requires a visible GUI and matching localized resource signature',()=>{
  const image=program();image.writeUInt32LE(0x100039ce,4);
  const run=file(target,image,{operation:2,conditional:true,condition:'match'});
  const entry=(hidden=false,signature=link)=>file(reg+'Clock_reg.R01',resource([Buffer.concat([
    Buffer.alloc(8),text('Clock'),u32(0),text('\\resource\\apps\\Clock'),u32(signature),Buffer.of(Number(hidden)),
  ])],0x101f8021,uid),{conditional:true,condition:'match'});
  const resourceFile=file(resources+'Clock.r01',local('Clock'));
  const install=(...files:SisFile[])=>new SymbianDrives({uid,language:31,warnings:[],name:'Test',vendor:'',version:'1',files});
  const d=install(run,resourceFile,entry());
  assert.equal(d.mainExecutable,target);
  assert.equal(getSymbianApplication(d).name,'Clock');
  const nonGui=program();nonGui.writeUInt32LE(0,4);
  for(const files of [[run,entry()],[run,entry(true),resourceFile],[run,entry(false,link+4096),resourceFile],
    [run,entry(),{...resourceFile,path:resources+'Clock.r31'}],[run,{...entry(),condition:'unknown'} as const,resourceFile],
    [run,{...entry(),operation:0},resourceFile],[{...run,bytes:nonGui},entry(),resourceFile]]){
    assert.deepEqual(install(...files).executables,[]);
  }
  assert.deepEqual(mount(run,entry(),resourceFile).executables,[]);
});

test('bounded fallback only uses the selected program name when optional resources are absent',()=>{
  const fallback=file(resources+'Clock_aif.MBM',bitmap);
  assert.ok(getSymbianApplication(mount(main,fallback)).icon);
  assert.ok(getSymbianApplication(mount(main,registrationFile,fallback)).icon);
  assert.equal(getSymbianApplication(mount(main,file(resources+'Clock.mbm',bitmap),
    file(resources+'Toolbar.mbm',bitmap),file(resources+'Other_aif.mbm',bitmap))).icon,undefined);
  for(const condition of ['unknown','skip'] as const)
    assert.equal(getSymbianApplication(mount(main,{...fallback,conditional:true,condition})).icon,undefined);
  const wrong=file(reg+'Other_reg.rsc',registration('Clock',uid+1));
  assert.deepEqual(getSymbianApplication(mount(main,wrong,label,artwork,fallback)),{});
  assert.deepEqual(getSymbianApplication(mount(main,registrationFile,wrong,label,artwork)),{});
  assert.deepEqual(getSymbianApplication(mount(main,registrationFile,label,artwork,
    file(reg+'Copy_reg.rsc',registration()))),{uid});
});

test('invalid references, non-app directories, damaged and oversized icons leave the selected EXE usable',()=>{
  for(const name of ['C:/private/123/Clock.mbm','E:'+icon,'/resource/apps/../secret.mbm','/resource/apps/Clock.png']){
    const files=name.includes('..')?[]:[file(name.startsWith('/')?'C:'+name:name,bitmap)];
    const suite=mount(main,registrationFile,file(resources+'Caption.rsc',local('Clock',name)),...files);
    assert.deepEqual(getSymbianApplication(suite),{uid,name:'Clock'});
  }
  for(const bytes of [Buffer.of(0),Buffer.concat([bitmap,Buffer.alloc(1024*1024)])]){
    const suite=mount(main,registrationFile,label,{...artwork,bytes});
    assert.deepEqual(getSymbianApplication(suite),{uid,name:'闹钟'});
  }
  const badLink=file(reg+'Suite_reg.rsc',registration('Clock',uid,path,link+0x1000));
  const suite=mount(main,badLink,label,artwork);
  assert.deepEqual(getSymbianApplication(suite),{uid});
  assert.equal(suite.mainExecutable,target);
});

test('metadata-only scans never open image bytes, and a truncated icon field preserves a valid caption',()=>{
  const suite=mount(main,registrationFile,label,artwork);
  const read=suite.read.bind(suite);
  const opened:string[]=[];
  suite.read=(path,...args)=>{opened.push(path);return read(path,...args);};
  assert.deepEqual(getSymbianApplication(suite,target,false),{uid,name:'闹钟'});
  assert.ok(!opened.some(path=>/\.(mbm|mif)$/i.test(path)));
  const bad=local('闹钟');
  const pos=bad.indexOf(Buffer.from(icon,'utf16le'))-2;
  assert.ok(pos>0);
  bad[pos]=255;
  assert.deepEqual(getSymbianApplication(mount(main,registrationFile,{...label,bytes:bad},artwork)),{uid,name:'闹钟'});
});
