import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from '../../runtime/node_modules/playwright/index.mjs';

const site=resolve(process.argv[2]??fileURLToPath(new URL('../site/',import.meta.url)));
const mime={'.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.html':'text/html; charset=utf-8',
  '.png':'image/png','.json':'application/json','.webp':'image/webp','.jar':'application/java-archive'};
const html=await readFile(join(site,'index.html'),'utf8');
const worker=await readFile(join(site,'offline-worker.js'),'utf8');
const original=html.match(/name="retro-build" content="([0-9a-f]+)"/)?.[1];
assert.ok(original,'Build the production Playground before running offline.mjs');
const digest=text=>'sha256-'+createHash('sha256').update(text).digest('base64');
const next='f'.repeat(64);
const nextPage=html.replace(original,next);
const nextWorker=worker.replace(original,next).replace(digest(html),digest(nextPage));
let release='original';
const server=createServer(async(req,res)=>{
  const path=req.url.split('?')[0];
  if(!/^\/play\/[\w./-]*$/.test(path)||path.includes('..'))return res.writeHead(404).end();
  const file=path.slice('/play/'.length)||'index.html';
  try{
    let content=await readFile(join(site,file));
    if(release!=='original'&&file==='index.html')content=nextPage;
    if(release!=='original'&&file==='offline-worker.js')content=nextWorker;
    if(release==='broken'&&file==='probe.mrp')content='partial release';
    res.writeHead(200,{'Content-Type':mime[extname(file)]||'application/octet-stream','Cache-Control':'no-store'}).end(content);
  }catch{res.writeHead(404).end();}
});
const channel=process.env.RETRO_BROWSER??(existsSync(chromium.executablePath())?undefined:'chrome');
const browser=await chromium.launch({channel});
try{
  await new Promise((done,reject)=>server.once('error',reject).listen(0,'127.0.0.1',done));
  const base='http://127.0.0.1:'+server.address().port+'/play/';
  const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  const page=await context.newPage();
  page.setDefaultTimeout(10000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  const ready=()=>page.getByText('离线可用',{exact:true}).waitFor();
  const running=()=>page.locator('.retro-player[data-state=running]').waitFor();
  const home=async()=>{await page.locator('.brand').click();await ready();};
  await page.goto(base);
  await ready();
  const manifest=await page.evaluate(async()=>await (await fetch(document.querySelector('link[rel=manifest]').href)).json());
  assert.equal(manifest.display,'standalone');
  assert.deepEqual(manifest.icons.map(icon=>icon.sizes),['192x192','512x512']);
  const keys=()=>page.evaluate(async()=>await caches.keys());
  const originalCache='retro-playground:'+base+':'+original;
  assert.ok((await keys()).includes(originalCache));
  await page.evaluate(async()=>{
    await caches.open('other-host');
    for(const path of ['firmware-catalog.json','firmware-library/rm303.json','hd-library/demo.bin','demos/bounce-tales.jar','checker.nes?user=1']){
      await fetch(path);
    }
  });
  const paths=await page.evaluate(async key=>(await (await caches.open(key)).keys()).map(item=>item.url),originalCache);
  assert.ok(paths.every(url=>url.startsWith(base)&&!/(firmware-catalog|firmware-library|hd-library|demos\/|\?)/.test(url)));
  assert.ok(paths.filter(url=>url.endsWith('.jar')).every(url=>/\/assets\/counter-[\w-]+\.jar$/.test(url)));

  // A partially deployed update must not replace the last complete build.
  const update=()=>page.evaluate(async()=>{
    const registration=await navigator.serviceWorker.getRegistration();
    await registration.update();
    const installing=registration.installing??registration.waiting;
    if(!installing)return;
    await new Promise(resolve=>installing.addEventListener('statechange',()=>{
      if(['activated','redundant'].includes(installing.state))resolve();
    }));
  });
  release='broken';
  await update();
  await context.setOffline(true);
  await page.reload();
  await ready();
  assert.equal(await page.locator('meta[name=retro-build]').getAttribute('content'),original);
  await page.getByRole('button',{name:/口袋计数器/}).click();
  await running();
  await home();
  await page.locator('.color-mrp .platform-demo').click();
  await running();
  await home();
  await page.locator('.color-nes .platform-demo').click();
  await running();
  await home();
  await page.locator('.playground-hub input[type=file]').setInputFiles(join(site,'checker.nes'));
  await running();
  await home();
  await context.setOffline(false);
  release='next';
  await update();
  await page.reload();
  await ready();
  assert.equal(await page.locator('meta[name=retro-build]').getAttribute('content'),next);
  assert.ok(!(await keys()).includes(originalCache));
  assert.ok((await keys()).includes('other-host'));
  assert.deepEqual(errors,[]);
  console.log('Offline Playground passed ('+paths.length+' files, '+browser.version()+')');
}finally{
  await browser.close();
  server.close();
}
