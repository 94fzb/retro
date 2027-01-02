import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {SymbianDrives} from '../src/core/symbian/drives';
import {probeS60} from '../src/core/symbian/process';
import type {SisFile,SisPackage} from '../src/core/symbian/sis';
import {exe,uid} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const apps='!:/private/10003A3F/import/apps/';
const reg=apps+'Entry_REG.RSC';
const main='C:\\sys\\bin\\Zen.EXE',helper='C:\\sys\\bin\\Agent.exe',installer='C:\\sys\\bin\\Setup.exe';

// Original one-record OS 9 RSC. APP_REGISTRATION_INFO starts with two
// reserved words, a counted, aligned UTF-16 name, then the attributes.
function registration(name='Zen',appUid=uid,compressed=false,hidden?:boolean){
  const raw=Buffer.alloc(14+name.length*2+(hidden===undefined?0:9));
  raw[8]=name.length;
  raw[9]=0xab;
  raw.write(name,10,'utf16le');
  if(hidden!==undefined)raw[14+name.length*2+5]=Number(hidden);
  // SCSU names in this fixture are ASCII. The decoder inserts alignment.
  const record=compressed?Buffer.concat([Buffer.of(0,9),raw.subarray(0,9),
    Buffer.of(name.length),Buffer.from(name,'ascii'),Buffer.of(4),Buffer.alloc(4)]):raw;
  const index=20+record.length;
  const bytes=Buffer.alloc(index+4);
  bytes.writeUInt32LE(0x101f4a6b,0);
  bytes.writeUInt32LE(0x101f8021,4);
  bytes.writeUInt32LE(appUid,8);
  bytes.writeUInt16LE(raw.length,17);
  bytes[19]=Number(compressed);
  record.copy(bytes,20);
  bytes.writeUInt16LE(20,index);
  bytes.writeUInt16LE(index,index+2);
  return bytes;
}

function program(result=42,appUid=uid){
  const bytes=exe([0xe3a00000+result,0xe12fff1e]); // mov r0,#result / bx lr
  bytes.writeUInt32LE(0x100039ce,4);
  bytes.writeUInt32LE(appUid,8);
  return bytes;
}
function file(path:string,bytes:Uint8Array,operation=1):SisFile{
  return {path,bytes,operation,index:0};
}
function pack(...files:SisFile[]):SisPackage{
  // The package UID need not be the application UID in the E32 and RSC.
  return {uid:0x20012345,name:'Test',vendor:'Retro',version:'1',warnings:[],
    files:files.map((entry,index)=>({...entry,index}))};
}
function mount(...files:SisFile[]){return new SymbianDrives(pack(...files));}

test('ISO registrations corroborate the package GUI executable without promoting other installer actions',()=>{
  const base=apps+'Zen_reg.',app=file(main,program(),2),other=file(helper,program(0,uid+1));
  const lang=(extension:string,id=uid)=>file(base+extension,registration('Zen',id));
  const install=(...files:SisFile[])=>new SymbianDrives({...pack(app,other,...files),uid});
  const neutral=file(apps+'Agent_reg.rsc',registration('Agent',uid+1));
  for(const files of [[lang('rzh'),lang('ren'),neutral],[neutral,lang('rtc'),lang('rzh')]]){
    const d=install(...files);
    assert.equal(d.mainExecutable,main);
    assert.deepEqual(d.executables,[main,helper]);
  }
  assert.equal(install(lang('rzh')).read(main),undefined);
  assert.equal(install(lang('rzh'),lang('ren',uid+1)).read(main),undefined);
  assert.equal(mount(app,other,lang('rzh'),lang('ren')).read(main),undefined);
  const legacy={...lang('rsc'),operation:0,conditional:true,condition:'match'} as const;
  assert.equal(install(legacy).read(main),undefined);
});

test('only an installed GUI executable with matching registration or artwork can outrank helpers',()=>{
  const app=file(main,program()),other=file(helper,program(7,uid+1));
  const resource=file('!:/resource/apps/Zen.rsc',Buffer.of(1));
  const art=file('!:/resource/apps/Zen_icon.mif',Buffer.of(2));
  assert.equal(mount(app,other,resource,art).mainExecutable,main);
  assert.equal(mount(app,other,resource).mainExecutable,undefined);
  assert.equal(mount({...app,operation:2},other,resource,art).read(main),undefined);
  const named=file(apps+'Zen_reg_0x12345678.rsc',registration());
  assert.equal(mount(app,other,named).mainExecutable,main);
  const dirty=file('C:/resource/plugins/optional.rsc ',Buffer.of(1));
  const d=mount(app,dirty);
  assert.deepEqual(d.executables,[main]);
  assert.equal(d.read(dirty.path.trim()),undefined);
  assert.throws(()=>mount(app,{...dirty,path:'C:/resource/plugins/../optional.rsc '}),/路径/);
});

test('a visible localized GUI outranks hidden launchers but never turns numeric EOpRun into a file',()=>{
  const app=file(main,program()),agent=file(helper,program(7,uid+1));
  const install=(...entries:SisFile[])=>new SymbianDrives({...pack(agent,...entries),uid:uid+1});
  const visible=file(apps+'Zen_reg.r31',registration('Zen',uid,false,false));
  const hidden=file(apps+'Agent_reg.rsc',registration('Agent',uid+1,false,true));
  const legacy={...visible,path:reg,operation:0,conditional:true,condition:'match'} as const;
  for(const entries of [[app,visible],[visible,app,hidden],[hidden,app,legacy]]){
    const d=install(...entries);
    assert.equal(d.mainExecutable,main);
    assert.deepEqual(d.executables,[main,helper]);
  }
  const conflict=file(apps+'Zen_reg.r01',registration('Zen',uid,false,true));
  assert.equal(install(app,visible,conflict,hidden).mainExecutable,undefined);
  assert.equal(install(app,hidden).mainExecutable,undefined);
  assert.equal(install({...app,operation:2},visible).read(main),undefined);
  assert.equal(install({...app,operation:2},legacy).read(main),undefined);
});

test('a registered EOpRun application becomes launchable while other installer actions stay unmounted',async()=>{
  const pkg=pack(file('!:/sys/bin/Zen.EXE',program(),2),file(installer,program(99),2),
    file(helper,program(7,uid+1)),file(reg,registration('zEN.exe',uid,true)));
  const drives=new SymbianDrives(pkg);
  assert.equal(drives.mainExecutable,main);
  assert.deepEqual(drives.executables,[main,helper]);
  assert.equal(drives.read(installer),undefined);
  assert.equal(drives.stat(main).readOnly,true);
  assert.deepEqual(drives.snapshot().files,[]);
  assert.match(drives.warnings.join(' '),/优先选择/);
  const cpu=await wasm;
  assert.equal((await probeS60(pkg,cpu)).exitCode,42);
  assert.equal((await probeS60(pkg,cpu,helper)).exitCode,7);
  await assert.rejects(probeS60(pkg,cpu,installer),/未找到/);
});

test('registration requires an installed resource and matching drive, path, operation and name',()=>{
  const resource=file(reg,registration()),run=file(main,program(),2);
  for(const candidate of [file('C:/resource/apps/Entry_reg.rsc',registration()),
    file(apps+'Entry.rsc',registration()),file(reg.replace('!','E'),registration()),
    file(reg,registration(),2),file(reg,registration('Other')),file(reg,registration('sys/bin/Zen')),
    file(reg,registration('C:\\sys\\bin\\Zen.exe'))]){
    assert.deepEqual(mount(candidate,run).executables,[],candidate.path);
  }
  for(const candidate of [file('C:/data/Zen.EXE',program(),2),file(main,program(),4),
    file(main,program(),0),file('D:/sys/bin/Zen.EXE',program(),2)]){
    assert.equal(mount(resource,candidate).read(candidate.path),undefined);
  }
  const removable='E:\\sys\\bin\\测验.EXE';
  const drives=mount(file(reg.replace('!','e'),registration('测验')),file(removable,program(),2));
  assert.equal(drives.mainExecutable,removable);
  assert.deepEqual(drives.executables,[removable]);
});

test('only resolved installation branches contribute registrations and EOpRun payloads',()=>{
  const resource=file(reg,registration()),run=file(main,program(),2);
  for(const condition of ['unknown','skip',undefined] as const){
    const branch={conditional:true,condition} as const;
    assert.deepEqual(mount({...resource,...branch},run).executables,[]);
    assert.deepEqual(mount(resource,{...run,...branch}).executables,[]);
  }
  const match={conditional:true,condition:'match'} as const;
  const drives=mount({...run,...match},{...resource,...match},
    {...file(apps+'Alt_reg.rsc',registration('Zen',uid+1)),conditional:true,condition:'unknown'});
  assert.equal(drives.mainExecutable,main);
});

test('conflicting or duplicate targets cannot be resolved by package order',()=>{
  const resource=file(reg,registration()),run=file(main,program(),2);
  const conflict=file(apps+'Extra_reg.rsc',registration('ZEN.EXE',uid+1));
  for(const extra of [conflict,file(reg.toLowerCase().replace('!','C'),registration()),
    file('!:/SYS/bin/zen.exe',program(9),2),file(main,program(7))]){
    for(const entries of [[resource,run,extra],[extra,run,resource]]){
      const drives=mount(...entries);
      assert.equal(drives.mainExecutable,undefined);
      assert.deepEqual(drives.executables,[]);
    }
  }
  const same=file(apps+'Extra_reg.rsc',registration('zen.EXE'));
  assert.equal(mount(resource,same,run).mainExecutable,main);
});

test('RSC and E32 application UIDs must be nonzero and agree, with valid file type and EPOC markers',()=>{
  const registrationType=registration(),dll=program(),badSignature=program();
  registrationType.writeUInt32LE(0,4);
  dll.writeUInt32LE(0x10000079,0);
  badSignature.writeUInt32LE(0,16);
  for(const [info,image] of [[registrationType,program()],[registration(),program(7,uid+1)],
    [registration('Zen',0),program(7,0)],[registration(),dll],[registration(),badSignature],
    [registration(),program().subarray(0,155)]]){
    const drives=mount(file(reg,info),file(main,image,2));
    assert.equal(drives.read(main),undefined);
    assert.equal(drives.mainExecutable,undefined);
  }
});

test('malformed optional registration cannot promote an action or hide ordinary executables',()=>{
  const badType=registration(),badIndex=registration(),overlong=registration(),badRun=registration('Zen',uid,true);
  badType.writeUInt32LE(0,0);
  badIndex.writeUInt16LE(0xffff,badIndex.length-2);
  overlong[28]++;
  badRun.writeUInt16LE(1,17);
  for(const info of [badType,badIndex,overlong,badRun,registration().subarray(0,20),
    registration(''),registration('Ze\ud800')]){
    const drives=mount(file(reg,info),file(main,program(),2),file(helper,program(7)));
    assert.equal(drives.mainExecutable,undefined);
    assert.deepEqual(drives.executables,[helper]);
  }
});

test('ordinary EXEs still launch without registration and multiple registered apps need explicit selection',async()=>{
  const cpu=await wasm;
  const app=file(main,program()),other=file(helper,program(7,uid+1));
  assert.equal((await probeS60(pack(app),cpu)).exitCode,42);
  const resource=file(reg,registration());
  const single=mount(app,other,resource);
  assert.equal(single.mainExecutable,main);
  assert.deepEqual(single.executables,[main,helper]);
  const pkg=pack(app,other,resource,file(apps+'Agent_reg.rsc',registration('Agent',uid+1)));
  const multiple=new SymbianDrives(pkg);
  assert.equal(multiple.mainExecutable,undefined);
  assert.deepEqual(multiple.executables,[helper,main]);
  await assert.rejects(probeS60(pkg,cpu),/请选择/);
  assert.equal((await probeS60(pkg,cpu,main)).exitCode,42);
});
