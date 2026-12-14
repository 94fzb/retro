import {expect,test} from '@playwright/test';
import {fileURLToPath} from 'node:url';

type Runtime = typeof import('../../src/index');

test.use({channel:'chrome'});
test.beforeEach(async({context,page})=>{
  await context.route('https://*.test/**',route=>{
    const name=new URL(route.request().url()).pathname.slice(1);
    if(!name)return route.fulfill({contentType:'text/html',body:'<!doctype html><title>Retro</title>'});
    if(name==='checker.nes')return route.fulfill({path:fileURLToPath(new URL('../../../playground/web/public/checker.nes',import.meta.url))});
    if(!/^(assets\/)?[\w.-]+\.js$/.test(name))return route.abort();
    return route.fulfill({path:fileURLToPath(new URL('../../dist/'+name,import.meta.url))});
  });
  await page.goto('https://play.test/');
});

test('legacy saves survive a reload and remain isolated by origin',async({page})=>{
  const hash='0'.repeat(64);
  const stores={score:{nextId:2,records:{1:[42]}}};
  await page.evaluate(async({hash,stores})=>{
    const url='/runtime.js';
    const runtime=await import(url) as Runtime;
    await runtime.saveData(hash,stores);
  },{hash,stores});
  const read=()=>page.evaluate(async hash=>{
    const url='/runtime.js';
    const runtime=await import(url) as Runtime;
    return runtime.loadSave(runtime.saveKey('j2me',hash));
  },hash);
  await page.reload();
  expect(await read()).toEqual(stores);
  await page.goto('https://library.test/');
  expect(await read()).toEqual({});
  await page.goto('https://play.test/');
  expect(await read()).toEqual(stores);
});

test('the NES worker can restore a good backup after rejecting a damaged one',async({page})=>{
  const result=await page.evaluate(async()=>{
    const url='/runtime.js';
    const runtime=await import(url) as Runtime;
    const bytes=new Uint8Array(await (await fetch('/checker.nes')).arrayBuffer());
    const hash=await runtime.sha256Hex(bytes);
    const audio=new runtime.NesAudio(()=>{});
    let fatal=false;
    const core=new runtime.NesCore(event=>{if(event.type==='error')fatal=true;},audio);
    try {
      await core.load(bytes,{width:256,height:240});
      core.pause();
      const backup=runtime.saveBackups.nes.create(hash,'checker.nes',await core.snapshot());
      const saved=runtime.saveNesData('state',hash,backup);
      const persisted=await runtime.loadNesData('state',hash);
      await saved;
      const snapshot=runtime.saveBackups.nes.read(hash,persisted);
      const refused=await core.restore({...snapshot,state:{}}).then(()=>false,()=>true);
      await core.restore(snapshot);
      return {refused,fatal};
    } finally {
      core.dispose();
      audio.dispose();
    }
  });
  expect(result).toEqual({refused:true,fatal:false});
});
