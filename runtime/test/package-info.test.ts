import assert from 'node:assert/strict';
import test from 'node:test';
import {getPackageIcon} from '../src/core/package-icon';
import {getPackageInfo,getPackageThumbnail,selectApplication} from '../src/core/package-info';
import {symbianDetailFields} from '../src/platform/symbian-details';
import {inspectPackage,packagePlatform} from '../src/platform/inspect-package';
import {selectSymbianEntry} from '../src/symbian';
import {symbianPackageInfo} from '../src/core/symbian/package-info';
import {readSis} from '../src/core/symbian/sis';
import {archive} from './fixtures/jar';
import {app} from './mrp-fixture';
import {makeNesFixture} from './nes-fixture';
import {sample,exe} from './fixtures/symbian';

test('detect only the path extension, and reject unknown formats and cancelled probes',async()=>{
  assert.equal(packagePlatform('https://local/game.SiSx?v=a.jar#b.nes'),'s60');
  assert.equal(packagePlatform('https://local/game?file=a.jar'),undefined);
  assert.equal(packagePlatform('thing.MRP#x'),'mrp');
  assert.equal(packagePlatform('thing.jar.zip'),undefined);
  const file=new File([makeNesFixture()],'game');
  await assert.rejects(inspectPackage(file),/无法识别/);
  await assert.rejects(inspectPackage(file,{platform:'bad' as never}),/无法识别/);
  await assert.rejects(inspectPackage(file,{platform:'nes',signal:AbortSignal.abort()}),{name:'AbortError'});
  await assert.rejects(inspectPackage(new File(['broken'],'wrong.JAR')),/JAR/);
});

test('MIDlet suite, ordered applications and shared icons stay distinct',async()=>{
  const gif=Buffer.from('R0lGODdhAQABAIEAABCggAAAAAAAAAAAACwAAAAAAQABAAAIBAABBAQAOw==','base64');
  const file=new File([archive([
    ['META-INF/MANIFEST.MF',[
      'MIDlet-Name: 套件','MIDlet-Version: 1.2','MIDlet-Vendor: 作者','MIDlet-Description: 示例',
      'MIDlet-2: 二,/icon.gif,test.Second','MIDlet-1: 一,/icon.gif,test.First',
      'MIDlet-3: 三,/bad,test.Third',
    ].join('\r\n')],['icon.gif',gif],['bad','broken'],
  ])],'suite.JaR');
  const info=await inspectPackage(file);
  assert.deepEqual([info.platform,info.name,info.version,info.vendor,info.description,info.fileCount],
    ['j2me','套件','1.2','作者','示例',3]);
  assert.equal(info.mainEntry,'test/First');
  assert.equal(selectApplication(info)?.name,'一');
  assert.equal(getPackageIcon(info)?.type,'image/gif');
  assert.equal(selectApplication(info,'test/Second')?.icon,info.icon);
  assert.equal(selectApplication(info,'test/Third')?.icon,undefined);
  assert.equal(selectApplication(info,'unknown'),undefined);
  assert.equal(getPackageThumbnail(info),info.icon);
  assert.equal(getPackageThumbnail(info,'test/Third'),null);
});

test('MRPG exposes the header and script entry, iNES exposes the cartridge without invented metadata',async()=>{
  const bytes=app();
  bytes.set(Buffer.from('Demo'),28);
  bytes.set(Buffer.from('Studio'),88);
  const view=new DataView(bytes.buffer);
  view.setUint32(68,456,true);
  view.setUint32(72,123,true);
  const mrp=await inspectPackage(new File([bytes],'sample.MRP'));
  assert.deepEqual([mrp.name,mrp.appId,mrp.version,mrp.vendor,selectApplication(mrp)?.entry],
    ['Demo',456,'123','Studio','start.mr']);
  const nes=await inspectPackage(new File([makeNesFixture()],'file'),{platform:'nes'});
  assert.deepEqual([nes.mapper,nes.battery,nes.name,nes.icon,selectApplication(nes)],[0,true,undefined,undefined,undefined]);
});

test('SIS inspection handles an unregistered EXE and a resource package without re-parsing',async()=>{
  const info=symbianPackageInfo(await readSis(sample({app:exe([0xe12fff1e])})));
  assert.equal(getPackageInfo(info),info);
  assert.match(selectSymbianEntry(info),/counter\.exe$/i);
  assert.equal(selectApplication(info)?.entry,info.mainEntry);
  assert.equal(selectApplication(info)?.uid,undefined);
  assert.equal(info.icon,undefined);
  const extra={...info,executables:['helper',...info.executables]};
  assert.equal(selectSymbianEntry(extra,'helper'),'helper');
  assert.equal(selectSymbianEntry(extra,'removed'),info.mainEntry);
  assert.equal(selectApplication(extra,'helper'),undefined);
  const data=symbianPackageInfo(await readSis(sample({path:'!:/resource/apps/font.dat'})));
  assert.equal(selectSymbianEntry(data),'');
  assert.equal(data.applications.length,0);
});

test('S60 thumbnails are original per-entry artwork, with no guessed helper or logo',async()=>{
  const base=symbianPackageInfo(await readSis(sample({app:exe([0xe12fff1e])})));
  const icon=new Blob(['<svg/>'],{type:'image/svg+xml'});
  const info={...base,executables:['helper','main'],applications:[{entry:'main',icon}],mainEntry:undefined};
  assert.equal(selectSymbianEntry(info),'');
  assert.equal(selectSymbianEntry(info,'helper'),'helper');
  assert.equal(getPackageThumbnail(info),null);
  assert.equal(getPackageThumbnail(info,'main'),icon);
  assert.equal(getPackageThumbnail({...info,mainEntry:'main',icon},'helper'),null);
  assert.equal(getPackageThumbnail({...info,mainEntry:'main'}),icon);
});

test('S60 metadata keeps installer declarations separate from resource, build and untrusted certificate evidence',async()=>{
  const info=symbianPackageInfo(await readSis(sample({app:exe([0xe12fff1e])})));
  const fields=Object.fromEntries(symbianDetailFields({...info,languages:[1,31],resourceLanguages:[29,30],
    createdAt:'2009-03-04T01:02:03Z',applications:[{entry:info.mainEntry!,builtAt:'2009-01-05T12:34:56Z'}],
    signatures:[{signatureCount:1,certificates:[{subject:'A\u202eB',notBefore:'2008-01-01',notAfter:'2011-01-02'}]}],
    dependencies:[{kind:'platform',uid:0x102032be},{kind:'package',uid:0x20022ee8,from:'1.9.6'}],
    displayConditions:[{axis:'width',operator:'<=',value:320}]}));
  assert.equal(fields.安装语言,'简体中文、英文');
  assert.equal(fields.资源语言,'繁体中文（台湾）、繁体中文（香港）');
  assert.equal(fields.打包日期,'2009-03-04');
  assert.equal(fields.程序构建,'2009-01-05');
  assert.equal(fields.证书主体,'AB');
  assert.equal(fields.证书期限,'2008-01-01 至 2011-01-02');
  assert.match(fields.签名,/未验签/);
  assert.match(fields.依赖提示,/PyS60.*1\.9\.6/);
  assert.match(fields.适配声明,/FP1/);
  assert.equal(fields.屏幕条件,'宽<=320（安装分支）');
  assert.equal(Object.fromEntries(symbianDetailFields({...info,signatures:[]})).签名,'未签名');
});
