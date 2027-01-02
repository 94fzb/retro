// Exercise a real IndexedDB conflict with two concurrent FatFs snapshots.
// Chrome reports ArrayBuffer / external string storage, not native process RSS.
import assert from 'node:assert/strict';
import {chromium} from '@playwright/test';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
import {existsSync} from 'node:fs';

const dist=resolve(process.env.RETRO_RUNTIME_DIST||fileURLToPath(new URL('../../dist/',import.meta.url)));
const browser=await chromium.launch({channel:process.env.RETRO_BROWSER||'chrome'});
try{
  const page=await browser.newPage({isMobile:true,hasTouch:true,viewport:{width:375,height:812}});
  const home='https://storage.test/';
  await page.route('**/*',route=>{
    const url=route.request().url();
    if(url===home)return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8>'});
    const path=url.slice(home.length);
    if(url.startsWith(home)&&/^(?:assets\/)?[\w-]+\.js$/.test(path)&&existsSync(resolve(dist,path)))
      return route.fulfill({path:resolve(dist,path),contentType:'text/javascript'});
    return route.abort();
  });
  await page.goto(home);
  const inspector=await page.context().newCDPSession(page);
  const memory=async()=>{
    await inspector.send('HeapProfiler.collectGarbage');
    return (await inspector.send('Runtime.getHeapUsage')).backingStorageSize;
  };
  await page.evaluate(async()=>{
    window.runtime=await import('./runtime.js');
    const info=await runtime.manageCard('');
    if(info.capacity!==256*1024*1024)throw Error('capacity');
    window.waiting=[];
    // Hold each importer precisely between opening its snapshot and mutation.
    window.begin=name=>{
      const file=new File([new Uint8Array(131073).fill(name.charCodeAt(0))],name);
      const read=file.arrayBuffer.bind(file);
      file.arrayBuffer=()=>new Promise(resolve=>waiting.push(()=>resolve(read())));
      return runtime.manageCard('',{type:'import',file}).then(()=>true,e=>String(e));
    };
  });
  const baseline=await memory();
  await page.evaluate(()=>{window.first=begin('A.bin');});
  await page.waitForFunction(()=>waiting.length===1);
  const single=await memory();
  await page.evaluate(()=>{window.second=begin('B.bin');});
  await page.waitForFunction(()=>waiting.length===2);
  const concurrent=await memory();
  console.log('Chrome backing storage bytes',JSON.stringify({baseline,single,concurrent}));
  const result=await page.evaluate(async()=>{
    waiting[0]();const a=await first;
    waiting[1]();const b=await second;
    const contents=await runtime.exportCardFile('/A.bin');
    const {entries}=await runtime.manageCard('');
    return {a,b,names:entries.map(e=>e.name),correct:contents.length===131073&&contents.every(n=>n===65)};
  });
  assert.equal(result.a,true);
  assert.match(result.b,/另一窗口/);
  assert.deepEqual(result.names,['A.bin']);
  assert.ok(result.correct);
  if(!process.env.RETRO_CARD_BASELINE)assert.ok(concurrent-baseline<16*1024*1024,'two empty mounts must remain sparse');
  console.log('PASS concurrent shared-card imports, revision conflict, unchanged content and capacity');
}finally{await browser.close();}
