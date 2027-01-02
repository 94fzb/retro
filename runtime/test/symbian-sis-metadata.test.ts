import assert from 'node:assert/strict';
import test from 'node:test';
import {uid,word,field,str,array,exe,app,description,install,sample} from './fixtures/symbian';
import {readSis} from '../src/core/symbian/sis';
import {SymbianDrives} from '../src/core/symbian/drives';

const date=field(8,field(6,Buffer.of(0xdc,7,1,29)),field(7,Buffer.of(23,59,58)));
const version=(major:number,minor:number,build:number)=>field(4,word(major),word(minor),word(build));
const supported=field(15,array(11,field(11,word(1)),field(11,word(31))));
const info=(id:number,time=date)=>field(14,field(9,word(id)),str('Company'),
  array(1,str('App'),str('应用')),array(1,str('Vendor'),str('厂商')),version(1,2,3),time,Buffer.of(0,0));
const requires=field(17,
  array(18,field(18,field(9,word(0x101f7961)),field(5,version(0,0,0)),array(1,str('S60'),str('塞班')))),
  array(18,field(18,field(9,word(42)),field(5,version(1,2,0),version(3,0,0xffffffff)),array(1,str('Library'),str('库')))));
const stored=(payload:Buffer)=>field(3,word(0),word(payload.length),word(0),payload);
const unit=(...payloads:Buffer[])=>field(31,array(32,...payloads.map(p=>field(32,stored(p)))));
function sis(controller:Buffer,...units:Buffer[]){
  return Buffer.concat([word(0x10201a7a),word(0),word(uid),word(0),
    field(12,stored(controller),field(30,array(31,...units)))]);
}

// Synthetic structural records for the SIS metadata parser. No signing or trust material.
function der(tag:number,...parts:Buffer[]){
  const data=Buffer.concat(parts);
  assert(data.length<256);
  return Buffer.concat([data.length>=128?Buffer.of(tag,129,data.length):Buffer.of(tag,data.length),data]);
}
const sequence=(...elements:Buffer[])=>der(48,...elements);
const cn=(s:string)=>sequence(der(49,sequence(der(6,Buffer.of(85,4,3)),der(12,Buffer.from(s)))));
function cert(subject:string,issuer:string,until='20501231235959Z'){
  const dates=sequence(der(23,Buffer.from('491201000001Z')),der(24,Buffer.from(until)));
  const fields=sequence(der(160,der(2,Buffer.of(2))),der(2,Buffer.of(1)),sequence(),cn(issuer),dates,cn(subject),sequence());
  return sequence(fields,sequence(),der(3,Buffer.of(0)));
}
function chain(...certs:Buffer[]){
  const entry=field(36,field(38,str('1.2.3')),field(37,Buffer.of(9)));
  return field(39,array(36,entry),field(22,field(37,...certs)));
}
const index=(n:number)=>field(40,word(n));

test('SIS preserves language order, zero-based month, localized prerequisites and independent signers',async()=>{
  const input=sis(field(13,info(uid),supported,requires,install([]),chain(cert('签名者','Issuer'),cert('Issuer','Root')),
    chain(cert('Other','Other')),index(0)),unit());
  const p=await readSis(input);
  assert.deepEqual(p.languages,[1,31]);
  assert.equal(p.createdAt,'2012-02-29T23:59:58.000Z');
  assert.deepEqual(p.dependencies,[
    {kind:'platform',uid:0x101f7961,name:'塞班',from:'0.0.0',to:undefined},
    {kind:'package',uid:42,name:'库',from:'1.2.0',to:'3.0.*'},
  ]);
  assert.equal((await readSis(input,{language:1})).dependencies?.[1].name,'Library');
  assert.deepEqual(p.signatures?.map(s=>s.signatureCount),[1,1]);
  assert.deepEqual(p.signatures?.[0].certificates[0],{subject:'签名者',issuer:'Issuer',
    notBefore:'2049-12-01T00:00:01.000Z',notAfter:'2050-12-31T23:59:59.000Z'});
  assert.equal(p.signatures?.[0].certificates[1].subject,'Issuer');
  assert.equal(p.signatures?.[1].certificates[0].subject,'Other');
  assert.deepEqual(p.warnings,[]);
});

test('unreadable display metadata remains unknown without relaxing mandatory SIS field boundaries',async()=>{
  const badDate=field(8,field(6,Buffer.of(0xdb,7,1,29)),field(7,Buffer.of(0,0,0)));
  const make=(...fields:Buffer[])=>sis(field(13,info(uid,badDate),supported,install([]),...fields,index(0)),unit());
  const p=await readSis(make(chain(cert('Demo','Issuer','20500230040000Z')),chain(Buffer.of(48,130,255,255))));
  assert.equal(p.createdAt,undefined);
  assert.equal(p.dependencies,undefined);
  assert.equal(p.signatures?.[0].certificates[0].notAfter,undefined);
  assert.deepEqual(p.signatures?.[1],{signatureCount:1,certificates:[]});
  assert.match(p.warnings.join(' '),/证书/);
  assert.deepEqual((await readSis(make())).signatures,[]);
  const broken=await readSis(make(field(39,word(99)),field(17,array(42))));
  assert.equal(broken.signatures,undefined);
  assert.equal(broken.dependencies,undefined);
  await assert.rejects(readSis(make().subarray(0,-1)),/SIS/);
});

test('download suffixes outside SISContents are excluded from installation and reported',async()=>{
  const input=sample(),files=(await readSis(input)).files;
  for(const suffix of [Buffer.alloc(4),Buffer.from('\0\0\0\0channel   '),Buffer.from('\r\n--boundary-1--\r\n')]){
    const p=await readSis(Buffer.concat([input,suffix]));
    assert.deepEqual(p.files,files);
    assert.match(p.warnings.join(' '),/附加数据/);
  }
  await assert.rejects(readSis(Buffer.concat([input,input])),/多余数据/);
});

test('screen hints keep installer comparisons separate from actual selected conditions',async()=>{
  const expr=(op:number,v:number,...args:Buffer[])=>field(29,word(op),word(v),...args);
  const width=expr(1,0,expr(15,31),expr(16,240)),height=expr(4,0,expr(16,320),expr(15,32));
  const branch=(e:Buffer)=>field(26,e,install([]),array(27));
  const p=await readSis(sample({additional:[branch(expr(7,0,width,height)),branch(width),
    branch(expr(1,0,expr(15,4096),expr(16,31)))]}));
  assert.deepEqual(p.displayConditions,[{axis:'width',operator:'=',value:240},{axis:'height',operator:'>',value:320}]);
});

test('S60 FP1 platform markers, device UID and pre-install package checks never consult host or private files',async()=>{
  const expr=(op:number,v:number,...args:Buffer[])=>field(29,word(op),word(v),...args);
  const exists=(name:string)=>expr(10,0,str(name));
  const installed=(id:number)=>expr(12,0,expr(16,id));
  const machine=(value:number)=>expr(1,0,expr(15,5),expr(16,value));
  const choice=(condition:Buffer)=>field(26,condition,
    install([description('C:/data/first',0,app)]),
    array(27,field(27,expr(9,0,expr(16,0)),install([description('C:/data/second',0,app)]))));
  const groups=[
    [exists('Z:\\system\\install\\Series60v3.1.sis'),machine(0x20002d7e),installed(0x101f7961),installed(0x102032be),
      expr(1,0,expr(15,0),expr(16,2))],
    [exists('z:/SYSTEM/install/Series60v5.0.sis'),machine(0),installed(0x102752ae),installed(uid),exists('M:/data/first')],
    [exists('C:\\data\\first'),exists('Z:/system/install/unknown.sis'),installed(0x20000001),expr(12,0,expr(15,5)),
      exists('M:/invalid/../file')],
  ];
  const p=await readSis(sample({additional:groups.flat().map(choice)}));
  const states=p.files.slice(2).map(f=>f.condition);
  for(const [i,pair] of [['match','skip'],['skip','match'],['unknown','unknown']].entries()){
    for(const _ of groups[i])assert.deepEqual(states.splice(0,2),pair);
  }
});

// An independent OPTIONn = 1 per language, with no installed neutral view.
// The application, registration and localisable record are synthetic.
function languageOptions({regUid=uid,qualifier=0x42002,hidden=false,operation=1,extra=false,
    nested=false,alternative=false,duplicate=false,compound=false,otherDrive=false,run=false}={}){
  const program=exe([0xe12fff1e]);
  program.writeUInt32LE(0x100039ce,4);
  const text=(s:string)=>Buffer.concat([Buffer.of(s.length,0xab),Buffer.from(s,'utf16le')]);
  function resource(records:Buffer[],type=0,id=0){
    const index=20+records.reduce((n,b)=>n+b.length,0);
    const bytes=Buffer.alloc(index+2*(records.length+1));
    bytes.writeUInt32LE(0x101f4a6b,0);bytes.writeUInt32LE(type,4);bytes.writeUInt32LE(id,8);
    let offset=20;
    records.forEach((b,i)=>{
      bytes.writeUInt16LE(offset,index+2*i);
      b.copy(bytes,offset);offset+=b.length;
    });
    bytes.writeUInt16LE(index,bytes.length-2);
    return bytes;
  }
  const reg=resource([Buffer.concat([Buffer.alloc(8),text('AB'),word(0),text('/resource/apps/AB'),
    word(qualifier),Buffer.of(Number(hidden))])],0x101f8021,regUid);
  const local=(s:string)=>resource([Buffer.concat([word(4),word(0x42001)]),
    Buffer.concat([Buffer.alloc(8),text(s),Buffer.alloc(8),text(s)])]);
  const en=local('Demo'),zh=local('程序');
  const expr=(op:number,value:number,...args:Buffer[])=>field(29,word(op),word(value),...args);
  const checked=(id:number)=>expr(1,0,expr(14,id),expr(16,1));
  const branch=(n:number,lang:string,value:Buffer)=>{
    const suffix='.r'+lang;
    const files=[description('!:/resource/apps/AB'+suffix,n,value,operation),
      description((otherDrive?'E':'!')+':/private/10003a3f/import/apps/AB_reg'+suffix,3,reg)];
    if(extra)files.push(description('!:/sys/bin/setup.exe',0,program,2));
    const e=checked(n);
    const body=install(files,nested?[field(26,e,install([]),array(27))]:[]);
    return field(26,compound?expr(7,0,e,expr(16,1)):e,body,
      alternative?array(27,field(27,expr(16,1),install([]))):array(27));
  };
  const options=field(16,array(33,field(33,array(1,str('A'),str('A'))),field(33,array(1,str('B'),str('B')))));
  const input=sis(field(13,info(uid),supported,options,
    install([description('!:/sys/bin/AB.exe',0,program,run?2:1)],
      [branch(1,duplicate?'31':'01',en),branch(2,'31',zh)]),index(0)),unit(program,en,zh,reg));
  return {input,en:new Uint8Array(en),zh:new Uint8Array(zh)};
}

test('AppUi can read an exact verified locale without selecting or mounting optional components',async()=>{
  const {input,en,zh}=languageOptions(),exe='C:/sys/bin/AB.exe';
  const p=await readSis(input),drives=new SymbianDrives(p);
  assert.deepEqual(p.files.slice(1).map(f=>f.condition),Array(4).fill('unknown'));
  assert.deepEqual(drives.appResource(exe),zh);
  drives.appResource(exe)!.fill(0);
  assert.deepEqual(drives.appResource(exe),zh);
  assert.equal(drives.appResource('E:/sys/bin/AB.exe'),undefined);
  assert.deepEqual(drives.list('C:/resource/apps'),[]);
  assert.deepEqual(drives.applicationRegistration(exe)?.files,[]);
  assert.equal(drives.mainExecutable,undefined);
  assert.match(drives.warnings.join(' '),/未安装可选组件/);
  const view=async(language:number,selectedOptions?:number[])=>
    new SymbianDrives(await readSis(input,{language,selectedOptions})).appResource(exe);
  assert.deepEqual(await view(1),en);
  assert.equal(await view(31,[]),undefined);
  assert.deepEqual(await view(31,[1]),en);
  assert.deepEqual(await view(31,[1,2]),zh);
  assert.deepEqual(await view(1,[1,2]),en);
});

test('ambiguous, conditional, malformed or executable options cannot supply an AppUi fallback',async()=>{
  for(const scenario of [{regUid:uid+1},{qualifier:0x43002},{hidden:true},{operation:2},{extra:true},
    {nested:true},{alternative:true},{duplicate:true},{compound:true},{otherDrive:true},{run:true}]){
    const {input}=languageOptions(scenario);
    const d=new SymbianDrives(await readSis(input));
    assert.equal(d.appResource('C:/sys/bin/AB.exe'),undefined,JSON.stringify(scenario));
    assert.equal(d.read('C:/sys/bin/setup.exe'),undefined);
    assert.equal(d.mainExecutable,undefined);
    if(scenario.run)assert.deepEqual(d.executables,[]);
  }
});

function wrapper({action=1,extra=false,conditional=false,incorrectIndex=false,registered=true,secondLayer=false}={}){
  const app=exe([0xe12fff1e]);
  app.writeUInt32LE(0x100039ce,4);
  app.writeUInt32LE(uid+1,8);
  // APP_REGISTRATION_INFO with one two-letter EXE basename ("AB").
  const reg=Buffer.alloc(42);
  reg.writeUInt32LE(0x101f4a6b,0);reg.writeUInt32LE(0x101f8021,4);
  reg.writeUInt32LE(registered?uid+1:uid,8);
  reg.writeUInt16LE(18,17);reg[28]=2;reg[29]=0xab;
  reg.write('AB',30,'utf16le');reg.writeUInt16LE(20,38);reg.writeUInt16LE(38,40);
  const child=field(13,info(uid+1),supported,requires,
    install([description('!:/sys/bin/AB.exe',0,app,action),
      description('!:/private/10003a3f/import/apps/AB_reg.rsc',1,reg)],[],secondLayer?[field(13)]:[]),
    chain(cert('Child','Publisher')),index(incorrectIndex?0:1));
  const marker=Buffer.from('channel');
  const children=extra?[child,child]:[child];
  const branches=conditional?[field(26,field(29,word(16),word(1)),install([],[],children),array(27))]:[];
  const parent=field(13,info(uid),supported,install([description('C:/data/channel.txt',0,marker)],branches,
    conditional?[]:children),index(0));
  return sis(parent,unit(marker),unit(app,reg));
}

test('one registered embedded app mounts only its own unit, with the wrapper kept separate',async()=>{
  const p=await readSis(wrapper());
  assert.equal(p.uid,uid+1);
  assert.equal(p.outerPackage?.uid,uid);
  assert.equal(p.outerPackage?.files.length,1);
  assert.deepEqual(p.outerPackage?.signatures,[]);
  assert.equal(p.signatures?.[0].certificates[0].subject,'Child');
  assert.equal(p.dependencies?.[1].uid,42);
  const drives=new SymbianDrives(p);
  assert.equal(drives.mainExecutable,'C:\\sys\\bin\\AB.exe');
  assert.equal(drives.read('C:/data/channel.txt'),undefined);
  assert.match(p.warnings.join(' '),/内嵌应用/);
});

test('ambiguous nested installs, actions and incorrect data indices never become launch selections',async()=>{
  for(const options of [{extra:true},{conditional:true},{action:2},{incorrectIndex:true},{registered:false},{secondLayer:true}]){
    const p=await readSis(wrapper(options));
    assert.equal(p.uid,uid);
    assert.equal(p.outerPackage,undefined);
    assert.deepEqual(new SymbianDrives(p).executables,[]);
    assert.match(p.warnings.join(' '),/嵌套安装包/);
  }
});
