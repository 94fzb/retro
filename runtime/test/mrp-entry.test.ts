import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {resolveMrpEntry} from '../src/core/mrp/entry';
import {readMrp} from '../src/core/mrp/package';
import {readMrScript} from '../src/core/mrp/script';
import {MrpVM} from '../src/core/mrp/vm';
import {getPackageInfo,selectApplication} from '../src/core/package-info';
import {app} from './mrp-fixture';

const native=new TextEncoder().encode('MRPGCMAP\0\0\0\0');
const script=app().slice(265);
const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
async function inspect(entries:Record<string,Uint8Array>){
  const pkg=await readMrp(app());
  const info=getPackageInfo({...pkg,files:new Map(Object.entries(entries))});
  assert.equal(info.platform,'mrp');
  assert.equal(info.applications.length,1);
  assert.equal(info.applications[0].entry,info.mainEntry);
  assert.equal(selectApplication(info),info.applications[0]);
  return info.mainEntry;
}

test('MRP startup scripts have priority, preserving the ABI EXT name and explicit overrides',async()=>{
  const files={'start.mr':script,'game.ext':native,'cfunction.ext':native};
  assert.equal(await inspect(files),'start.mr');
  const launch=resolveMrpEntry(new Map(Object.entries(files)));
  assert.equal(launch.selected,'cfunction.ext');
  assert.equal(launch.ext,undefined);
  assert.equal(launch.script,script);
  const override=resolveMrpEntry(new Map(Object.entries(files)),'start.mr','game.ext');
  assert.equal(override.mainEntry,'game.ext');
  assert.equal(override.ext,native);
  assert.equal(override.script,undefined);
  assert.equal(await inspect({'shell.mr':script,'game.ext':native}),'game.ext');
  assert.equal(await inspect({'a.ext':native,'cfunction.ext':native}),'cfunction.ext');
  assert.equal(await inspect({'folder/game.ext':native}),'folder/game.ext');
});

test('script probes read only the header and length for compact and legacy formats',async()=>{
  const legacy=Uint8Array.of(27,77,82,80,80,1,4,4,4,6,8,9,9,4,118,94,223,1,...script.slice(6));
  assert.deepEqual(readMrScript(legacy),readMrScript(script));
  for(const bytes of [script,legacy]){
    const header=bytes.length-40;
    const probe=new Proxy(bytes,{get(target,key){
      if(key==='length'||Number(key)<header)return Reflect.get(target,key,target);
      throw Error('metadata inspected the script body');
    }});
    assert.equal(await inspect({'start.mr':probe}),'start.mr');
  }
});

test('ambiguous, unsupported and missing entrypoints do not guess or bypass a damaged script',async()=>{
  const oversized=new Uint8Array(4*1024*1024+1);
  oversized.set(native);
  const invalid:Record<string,Uint8Array>[]=[
    {},{'game.EXT':native},{'a.ext':native,'b.ext':native},{'a.ext':script},
    {'start.mr':native,'game.ext':native},{'start.mr':script.slice(0,6)},
    {'cfunction.ext':oversized,'game.ext':native},
  ];
  for(const files of invalid)assert.equal(await inspect(files),undefined);
  const launch=resolveMrpEntry(new Map([['a.ext',native],['b.ext',native]]));
  assert.match(launch.error!,/多个 EXT/);
});

test('VM and package information agree on shell.mr fallback and malformed script checks',async()=>{
  const bytes=app();
  bytes.set(new TextEncoder().encode('shell.mr'),244);
  const vm=await MrpVM.create(await wasm);
  const pkg=await vm.load(bytes);
  assert.equal(vm.startFile,'shell.mr');
  assert.equal(getPackageInfo(pkg).mainEntry,vm.startFile);
  vm.stop();
  bytes[265]=0;
  assert.equal(getPackageInfo(await readMrp(bytes)).mainEntry,undefined);
  const broken=await MrpVM.create(await wasm);
  await assert.rejects(broken.load(bytes),/尚未支持此 Lua\/MR 格式/);
});
