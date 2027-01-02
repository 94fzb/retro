import assert from 'node:assert/strict';
import test from 'node:test';
import {uid,word,field,str,array,app,image,description,install,target,sample} from './fixtures/symbian';
import {readSis} from '../src/core/symbian/sis';
import {SymbianDrives} from '../src/core/symbian/drives';

test('SIS9 reads stored and zlib controllers, localized metadata and indexed file bodies',async()=>{
  for(const method of [0,1]) {
    const input=sample({method});
    const p=await readSis(Buffer.concat([Buffer.of(0),input]).subarray(1));
    assert.equal(p.uid,uid);
    assert.equal(p.name,'计数器');
    assert.equal(p.vendor,'作者');
    assert.equal(p.version,'2.5.20');
    assert.deepEqual(p.options,[]);
    assert.deepEqual(p.warnings,[]);
    assert.equal(p.files.length,2);
    assert.equal(p.files[0].path,target);
    assert.equal(p.files[0].operation,1);
    assert.deepEqual(Buffer.from(p.files[0].bytes),app);
    assert.deepEqual(Buffer.from(p.files[1].bytes),image);
  }
});

test('SIS9 exposes conditional files as alternatives and flags embedded controllers',async()=>{
  const p=await readSis(sample({extra:true}));
  assert.deepEqual(p.files.map(f=>[f.index,!!f.conditional]),[[0,false],[1,false],[1,true],[1,true]]);
  assert.equal(p.files[1].bytes,p.files[3].bytes);
  assert.equal(p.warnings.length,2);
});

const expression=(op:number,value:number,...children:Buffer[])=>field(29,word(op),word(value),...children);
const equal=(variable:number,n:number)=>expression(1,0,expression(15,variable),expression(16,n));
const otherwise=expression(9,0,expression(16,0));
function choice(expr:Buffer,block:Buffer,...alternatives:[Buffer,Buffer][]) {
  return field(26,expr,block,array(27,...alternatives.map(([expr,block])=>field(27,expr,block))));
}
const optionLabels=(...labels:string[])=>field(33,array(1,...labels.map(str)));
const supported=(...options:Buffer[])=>field(16,array(33,...options));

test('SIS options expose localized one-based IDs and mount only explicitly selected components',async()=>{
  // Independent language components, as used by AlternateReader 1.08(3).
  const en='!:/resource/apps/Counter.r01',ru='!:/resource/apps/Counter.r16';
  const input=sample({
    options:supported(optionLabels('English','英语'),optionLabels('Russian','俄语')),
    additional:[
      choice(expression(14,1),install([description(en,0,app)])),
      choice(expression(14,2),install([description(ru,1,image)])),
    ],
  });
  const pending=await readSis(input);
  assert.deepEqual(pending.options,[{id:1,label:'英语'},{id:2,label:'俄语'}]);
  assert.deepEqual(pending.files.slice(2).map(f=>f.condition),['unknown','unknown']);
  assert.deepEqual(new SymbianDrives(pending).list('C:/resource/apps'),[]);
  const one=await readSis(input,{language:1,selectedOptions:[1]});
  assert.deepEqual(one.options,[{id:1,label:'English'},{id:2,label:'Russian'}]);
  assert.deepEqual(one.files.slice(2).map(f=>f.condition),['match','skip']);
  assert.deepEqual(new SymbianDrives(one).read(en),new Uint8Array(app));
  assert.equal(new SymbianDrives(one).read(ru),undefined);
  const both=await readSis(input,{selectedOptions:[2,1]});
  assert.deepEqual(new SymbianDrives(both).list('C:/resource/apps'),['Counter.r01','Counter.r16']);
  const none=await readSis(input,{selectedOptions:[]});
  assert.deepEqual(none.files.slice(2).map(f=>f.condition),['skip','skip']);
});

test('absent and empty SIS option tables remain compatible while malformed option arrays fail',async()=>{
  for(const options of [Buffer.alloc(0),field(16),supported()]){
    assert.deepEqual((await readSis(sample({options}))).options,[]);
  }
  for(const options of [field(16,array(1)),supported(optionLabels('English')),
    supported(field(33,array(1,str('a'),str('b')),word(0))),Buffer.concat([supported(),supported()])]){
    await assert.rejects(readSis(sample({options})),/SIS/);
  }
});

test('unknown option references leave both IF and ELSE undecided and invalid selections fail',async()=>{
  const branch=install([description('C:/data/branch',1,image)]);
  const input=sample({options:supported(optionLabels('Component','组件')),
    additional:[choice(expression(14,2),branch,[otherwise,branch])]});
  const pkg=await readSis(input,{selectedOptions:[1]});
  assert.deepEqual(pkg.files.slice(2).map(f=>f.condition),['unknown','unknown']);
  for(const id of [0,2,0.5,NaN])await assert.rejects(readSis(input,{selectedOptions:[id]}),/选项编号/);
});

test('selects one language branch while retaining all records, defaulting to PRC then English then first',async()=>{
  const path='!:\\resource\\apps\\Counter.rsc';
  // Like OggPlay, these language records have a zero file operation.
  const zh=install([description(path,0,app,0)]), en=install([description(path,1,image,0)]);
  const additional=[choice(equal(0x1000,31),zh,[equal(0x1000,1),en],[otherwise,zh])];
  const input=sample({additional});
  const p=await readSis(input);
  assert.equal(p.language,31);
  assert.deepEqual(p.files.filter(f=>f.conditional).map(f=>f.condition),['match','skip','skip']);
  assert.deepEqual(new SymbianDrives(p).read(path),new Uint8Array(app));
  const english=await readSis(input,{language:1});
  assert.equal(english.name,'Counter');
  assert.deepEqual(english.files.slice(2).map(f=>f.condition),['skip','match','skip']);
  assert.deepEqual(new SymbianDrives(english).read(path),new Uint8Array(image));
  assert.equal((await readSis(sample({languageIds:[16,1],additional}))).language,1);
  const fallback=await readSis(sample({languageIds:[16,2],additional}));
  assert.equal(fallback.language,16);
  assert.deepEqual(fallback.files.slice(2).map(f=>f.condition),['skip','skip','match']);
});

test('selects HAL display dimensions, gates nested branches and respects explicit option choices',async()=>{
  const variant=(path:string)=>description('C:/data/'+path,1,image);
  const qvga=expression(7,0,equal(31,240),equal(32,320));
  const option=choice(expression(14,1),install([variant('chosen')]),[otherwise,install([variant('declined')])]);
  const input=sample({additional:[choice(qvga,install([variant('portrait')],[option]),
    [otherwise,install([variant('other')])])]});
  const files=async (settings={})=>new SymbianDrives(await readSis(input,settings)).list('C:/data');
  assert.deepEqual(await files(),['portrait']);
  assert.deepEqual(await files({selectedOptions:[1]}),['chosen','portrait']);
  assert.deepEqual(await files({selectedOptions:[]}),['declined','portrait']);
  assert.deepEqual(await files({width:320,height:240,selectedOptions:[1]}),['other']);
});

test('unrecognized, malformed and too deep expressions never activate ELSE or suppress independent IFs',async()=>{
  let deep=otherwise;
  for (let i=0;i<40;i++) deep=expression(9,0,deep);
  for (const expr of [expression(10,0,str('C:/file')),expression(9,0,expression(12,0,expression(16,1))),
    equal(0x4444,1),field(29,word(1),word(0),word(29)),deep]) {
    const unsafe=install([description('C:/data/skipped',1,image)]);
    const p=await readSis(sample({additional:[choice(expr,unsafe,[otherwise,unsafe]),
      choice(otherwise,install([description('C:/data/selected',1,image)]))]}));
    assert.deepEqual(p.files.slice(2).map(f=>f.condition),['unknown','unknown','match']);
    assert.match(p.warnings.join(' '),/未确定/);
    assert.deepEqual(new SymbianDrives(p).list('C:/data'),['selected']);
  }
});

test('a conditional match does not authorize running files or interpreting zero operations as executables',async()=>{
  const p=await readSis(sample({additional:[choice(otherwise,install([
    description('C:/sys/bin/other.exe',1,image,0),description('C:/resource/apps/bin.exe',1,image,0),
    description('C:/data/bad.rsc',1,image,0),description('C:/resource/apps/run.rsc',1,image,2),
  ]))]}));
  const drives=new SymbianDrives(p);
  for (const file of p.files.slice(2)) assert.equal(drives.read(file.path),undefined);
  assert.match(drives.warnings.join(' '),/4 条非文件安装操作/);
});

test('SIS9 rejects invalid bounds, bad indices, inconsistent UIDs and traversal',async()=>{
  const valid=sample();
  const badRoot=Buffer.from(valid);badRoot.writeUInt32LE(0x7fffffff,20);
  for(const input of [valid.subarray(1),valid.subarray(0,-1),badRoot,sample({unit:1}),sample({index:99}),
    sample({path:'C:\\..\\app.exe'}),sample({path:'C:/folder/../x'}),sample({declaredUid:1})]){
    await assert.rejects(readSis(input),/SIS/);
  }
});

test('SIS9 enforces compression method and declared size limits before and during expansion',async()=>{
  await assert.rejects(readSis(sample({method:2})),/压缩方法/);
  await assert.rejects(readSis(sample({ctrlSize:0x7fffffff})),/上限/);
  await assert.rejects(readSis(sample({fileSize:0x7fffffff})),/上限/);
  await assert.rejects(readSis(sample({fileSize:1})),/解压失败/);
  await assert.rejects(readSis(sample({fileSize:app.length+1})),/解压大小/);
  await assert.rejects(readSis(sample({fileSize:1,method:0})),/原始大小/);
});
