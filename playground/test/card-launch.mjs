import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {chromium} from '../../runtime/node_modules/playwright/index.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const origin='http://127.0.0.1';
const output=root+'target/card-tests';
await mkdir(output,{recursive:true});
const browser=await chromium.launch({channel:'chrome'});
try{
  for(const width of [390,1280]){
    const page=await browser.newPage({viewport:{width,height:844},locale:'zh-CN',serviceWorkers:'block'});
    page.setDefaultTimeout(9000);
    const errors=[];
    page.on('pageerror',err=>errors.push(err.message));
    await page.route('**/*',async route=>{
      const url=new URL(route.request().url());
      if(url.origin!==origin)return route.abort();
      const path=url.pathname==='/'?'/index.html':url.pathname;
      await route.fulfill({path:root+'site'+path});
    });
    const button=name=>page.getByRole('button',{name,exact:true});
    const launch=name=>button('运行 '+name).click();
    const ready=()=>page.locator('.retro-player[data-state=running]').waitFor();
    const card=()=>page.locator('.file-manager [aria-current=page]').filter({hasText:'程序'}).first().waitFor();
    const exit=()=>page.locator('.launch-actions button').filter({hasText:/退\s*出/}).click();
    const count=n=>page.locator('canvas.lcd-display span').filter({hasText:'COUNT '+n}).waitFor({state:'attached'});
    await page.goto(origin+'/#devices/storage');
    await button('新建文件夹').click();
    await page.locator('#new-folder').fill('程序');
    await page.locator('#new-folder').press('Enter');
    await button('程序').click();
    await card();
    for(const file of ['samples/counter/counter.jar','site/probe.mrp','site/checker.nes']){
      await page.locator('.file-manager input[type=file]').setInputFiles(root+file);
      await button('运行 '+file.split('/').pop()).waitFor();
    }
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width);
    await page.screenshot({path:output+'/directory-'+width+'.png'});
    await launch('counter.jar');
    await ready();await count(0);
    await page.keyboard.press('F1');
    await count(1);
    await exit();await card();
    await launch('counter.jar');
    await ready();await count(1);
    await button('存储卡').click();
    await card();
    await launch('probe.mrp');
    await page.locator('.ant-popconfirm').getByRole('button',{name:/运\s*行/}).click();
    await page.locator('.player-page.color-mrp .retro-player[data-state=running]').waitFor();
    await exit();await card();
    await launch('checker.nes');
    await ready();
    await page.locator('.save-actions button').filter({hasText:'保存即时存档'}).click();
    await page.getByText(/最近保存/).waitFor();
    await exit();await card();
    await page.goto(origin+'/#playground');
    await page.locator('.playground-hub input[type=file]').setInputFiles(root+'samples/counter/counter.jar');
    await ready();await count(1);
    assert.deepEqual(errors,[]);
    console.log('Card launch, return, shared RMS and NES snapshot passed at',width);
    await page.close();
  }
}finally{await browser.close();}
