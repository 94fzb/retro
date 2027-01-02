// SPDX-License-Identifier: MIT
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {MrpFiles} from '../src/core/mrp/files';

import {fileURLToPath} from 'node:url';
import {collectMrpResources} from '../tools/mrp-resources';
import type {MrpResources} from '../src/core/mrp/resources';
const entries=collectMrpResources(fileURLToPath(new URL('../src/vendor/mrp/mythroad/',import.meta.url))).map(r=>r.spec);
const resources=(load:MrpResources['load'])=>({entries,load});

const path='system/gb12.uc2';
const font=readFileSync(new URL('../src/vendor/mrp/mythroad/system/gb12.uc2',import.meta.url));

test('MRP mounts the system bitmap font only when requested, once and outside the save',async()=>{
  let loads=0;
  const files=new MrpFiles({},undefined,undefined,resources(async()=>{loads++;return font;}));
  await files.prepareResource('other/gb12.uc2');
  await files.prepareResource('system/gb12_uc2.adl');
  assert.equal(loads,0);
  await Promise.all([files.prepareResource('C:\\mythroad\\System\\GB12.UC2'),files.prepareResource(path)]);
  assert.equal(loads,1);
  assert.equal(files.length(path),1179630);
  assert.equal(files.info(path),1);
  assert.equal(await files.open(path,10),0);
  assert.equal(await files.remove(path),-1);
  const fd=await files.open(path,1);
  assert.ok(fd);
  const offset='字'.charCodeAt(0)*18;
  assert.equal(files.seek(fd,offset,0),0);
  const glyph=files.read(fd,18)!;
  assert.ok(glyph.some(Boolean));
  assert.deepEqual(glyph,Uint8Array.from(font.subarray(offset,offset+18)));
  assert.ok(await files.open('system/gb12_uc2.adl',10));
  assert.deepEqual(Object.keys(files.data.files),['system/gb12_uc2.adl']);
  assert.deepEqual(files.data.directories,['system']);
});
test('saved font wins, including mixed case and relative opens',async()=>{
  let loads=0;
  const files=new MrpFiles({version:1,directories:['System'],files:{'System/GB12.uc2':[42]}},
    undefined,undefined,resources(async()=>{loads++;return font;}));
  assert.equal(files.changeDirectory('system'),0);
  assert.deepEqual(files.read(await files.open('gb12.uc2',1),1),Uint8Array.of(42));
  assert.equal(loads,0);
});
test('missing or corrupt optional font falls back without a virtual file or repeated loads',async()=>{
  for(const loader of [async()=>new Uint8Array(font.length),async()=>{throw Error('offline')}]){
    let calls=0;
    const files=new MrpFiles({},undefined,undefined,resources(async()=>{calls++;return loader();}));
    await files.prepareResource(path);
    assert.equal(await files.open(path,1),0);
    assert.equal(files.info(path),8);
    assert.equal(calls,1);
  }
});

test('only sequential system font reads add bounded work, never overriding explicit limits',async()=>{
  const {MrpCallBudget}=await import('../src/core/mrp/cpu');
  const budget=new MrpCallBudget(undefined,true),fixed=new MrpCallBudget(200,true);
  budget.compressedRead(1_000_000);
  const initial=budget.limit;
  budget.fontRead(8192,8192);
  assert.equal(budget.limit,initial);
  budget.fontRead(0,8192);
  const first=budget.limit;
  assert.ok(first>initial);
  budget.fontRead(0,8192);
  assert.equal(budget.limit,first);
  budget.fontRead(8192,font.length-8192);
  assert.equal(budget.limit,initial+20_000_000);
  fixed.fontRead(0,font.length);
  assert.equal(fixed.limit,200);
});

test('12 and 16 pixel files mount independently and never enter the save',async()=>{
  const large=readFileSync(new URL('../src/vendor/mrp/mythroad/system/gb16.uc2',import.meta.url));
  const seen:string[]=[];
  const files=new MrpFiles({},undefined,undefined,resources(async ({path:name})=>{
    seen.push(name);
    return name==='system/gb16.uc2'?large:font;
  }));
  await files.prepareResource('SYSTEM/GB16.UC2');
  assert.deepEqual(seen,['system/gb16.uc2']);
  assert.equal(files.length('system/gb16.uc2'),2097152);
  assert.equal(files.info(path),8);
  await files.prepareResource(path);
  assert.deepEqual(seen,['system/gb16.uc2','system/gb12.uc2']);
  assert.equal(files.length(path),1179630);
  assert.equal(await files.open('system/gb16.uc2',10),0);
  assert.deepEqual(Object.keys(files.data.files),[]);
});

test('a new MRP in the mirrored tree works through relative opens and cross-package startup',async t=>{
  const {mkdtempSync,mkdirSync,writeFileSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const root=mkdtempSync(join(tmpdir(),'mythroad-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'Plugins','中文'),{recursive:true});
  const path='Plugins/中文/Extra.mrp';
  writeFileSync(join(root,path),'MRPG');
  const [asset]=collectMrpResources(root);
  const seen:string[]=[];
  const files=new MrpFiles({},undefined,undefined,{entries:[asset.spec],load:async spec=>{
    seen.push(spec.path);
    return asset.source;
  }});
  assert.equal(files.changeDirectory('plugins/中文'),0);
  assert.deepEqual(files.list('C:/mythroad/Plugins/中文'),['Extra.mrp']);
  assert.equal(await files.open('missing.mrp',1),0);
  await assert.rejects(files.prepareResource('../secret.mrp'),/越界/);
  assert.deepEqual(seen,[]);
  const fd=await files.open('EXTRA.MRP',1);
  assert.deepEqual(files.read(fd,4),Uint8Array.of(77,82,80,71));
  assert.deepEqual(await files.readResource('C:/mythroad/plugins/中文/extra.mrp'),Uint8Array.of(77,82,80,71));
  assert.equal(await files.open('extra.mrp',10),0);
  assert.deepEqual(seen,[path]);
  const fresh=new MrpFiles({},undefined,undefined,{entries:[asset.spec],load:async()=>asset.source});
  assert.equal((await fresh.readResource(path))?.length,4);
  assert.equal(await fresh.readResource('unknown.mrp'),undefined);
  writeFileSync(join(root,'Plugins','中文','EXTRA.mrp'),'duplicate');
  assert.throws(()=>collectMrpResources(root),/Invalid MRP path/);
});

test('MRP restarts from a relative bundled package through the same virtual file lookup',async()=>{
  const {MrpVM}=await import('../src/core/mrp/vm');
  const {app}=await import('./mrp-fixture');
  const {crc32}=await import('../src/core/handset/crc32');
  const bytes=app(176,220);
  const spec={path:'plugins/Next.mrp',size:bytes.length,crc:crc32(bytes),sha:''};
  let loads=0;
  const vm=await MrpVM.create(readFileSync(new URL('../src/core/mrp/arm.wasm',import.meta.url)),{
    resources:{entries:[spec],load:async()=>{loads++;return bytes;}}
  });
  await vm.load(app());
  assert.equal(vm.files.changeDirectory('PLUGINS'),0);
  vm.cpu.u32(vm.table+0x190,vm.putString('next.mrp'));
  vm.cpu.u32(vm.statePointer,3);
  await vm.settleRestart();
  assert.equal(vm.filename,spec.path);
  assert.deepEqual(vm.packageBytes,bytes);
  assert.equal(loads,1);
  assert.equal(vm.files.data.files[spec.path],undefined);
});

test('VMRP helpers resolve by their original paths as read-only packages',async()=>{
  const {readMrp}=await import('../src/core/mrp/package');
  const loads:string[]=[];
  const files=new MrpFiles({},undefined,undefined,resources(async({path})=>{
    loads.push(path);
    return readFileSync(new URL('../src/vendor/mrp/mythroad/'+path,import.meta.url));
  }));
  const helpers=[
    ['plugins/flaengine.mrp','flaengine.ext'],
    ['plugins/ose/brwcore.mrp','brwcore.ext'],
    ['ydqtwo.mrp','start.mr']
  ];
  for(const [name,entry] of helpers){
    const bytes=await files.readResource('C:/mythroad/'+name.toUpperCase());
    assert.ok(bytes,name);
    assert.ok((await readMrp(bytes)).files.has(entry),entry);
    assert.equal(await files.open(name,10),0);
  }
  assert.deepEqual(loads,helpers.map(([name])=>name));
  assert.deepEqual(Object.keys(files.data.files),[]);
});
