import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdir, readFile, readdir, writeFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {basename, join, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const site=join(root,'site');
const output=join(root,'target/compatibility');
const origin='http://127.0.0.1';
const timeout=12500;
const firmware=process.env.RETRO_RM303_DIR;
const started=performance.now();
const elapsed=start=>Math.round(performance.now()-start);
const digest=async path=>createHash('sha256').update(await readFile(path)).digest('hex');
const report={version:1,startedAt:new Date().toISOString(),cases:[]};

// Serve the production bundle through interception, including worker assets.
// There is no HTTP listener, proxy or external resource fallback.
async function serve(route){
  const url=new URL(route.request().url());
  const path=resolve(site,'.'+(url.pathname==='/'?'/index.html':url.pathname));
  if(url.origin!==origin||!path.startsWith(site+sep))return route.abort();
  if(!existsSync(path))return route.fulfill({status:404});
  return route.fulfill({path});
}

async function launch(page,files,platform,checkMenu){
  await page.goto(origin);
  if(checkMenu)await page.evaluate(async()=>{
    const {manageCard}=await import('/engine/runtime.js');
    await manageCard('',{type:'mkdir',name:'RXTEST42'});
  });
  if(platform==='java'||platform==='firmware'){
    await page.locator('.playground-hub input[type=file]').setInputFiles(files);
    if(platform==='firmware')await page.locator('.selected-launch-btn').click();
  }else{
    await page.locator('.color-'+platform+' .platform-demo').click();
  }
  await page.locator('.retro-player[data-state="running"]').waitFor();
  await page.locator('.retro-player canvas:visible').first().waitFor();
}

async function readSave(page,key){
  return page.evaluate(async key=>{
    const engine=await import('/engine/runtime.js');
    return engine.loadSave(key);
  },key);
}

async function poll(read,check,reason,budget=timeout){
  const limit=performance.now()+budget;
  do{
    const value=await read();
    if(check(value))return value;
    await new Promise(done=>setTimeout(done,60));
  }while(performance.now()<limit);
  throw Error(reason);
}

async function java({page,phase,hash,reopen}){
  const form=page.locator('canvas.lcd-display[aria-label="Pocket Counter"]');
  const count=n=>form.locator('span').filter({hasText:'COUNT '+n}).waitFor({state:'attached'});
  await phase('form',()=>count(0));
  const frame=()=>form.evaluate(canvas=>canvas.toDataURL());
  const initial=await frame();
  await phase('increment',async()=>{
    await page.keyboard.press('F1');
    await count(1);
    assert.ok(initial!==await frame(),'The MIDP counter changed without repainting its LCD');
  });
  await phase('rms',()=>poll(()=>readSave(page,hash),
    save=>save.counter?.records?.[1]?.join(',')==='0,0,0,1','Missing RMS counter record'));
  await phase('reopen',async()=>{
    await reopen();
    await count(1);
  });
}

async function mrp({page,phase,hash,reopen}){
  // Probe's blinking target is independent of input. Only compare the block and score.
  const block=moved=>page.waitForFunction(moved=>{
    const canvas=document.querySelector('.retro-player canvas:not([hidden])');
    const ctx=canvas.getContext('2d');
    const green=x=>{
      const [r,g,b]=ctx.getImageData(x*canvas.width/240,118*canvas.height/320,1,1).data;
      return g>175&&g>r+70&&g>b+20;
    };
    return green(28)===!moved&&green(48)===moved;
  },moved);
  const score=()=>page.locator('.retro-player canvas:visible').evaluate(canvas=>{
    const ctx=canvas.getContext('2d');
    const x=canvas.width/240,y=canvas.height/320;
    return Array.from(ctx.getImageData(78*x,270*y,24*x,26*y).data).join(',');
  });
  await phase('initial-block',()=>block(false));
  const blank=await score();
  await phase('move-right',async()=>{
    await page.keyboard.press('ArrowRight');
    await block(true);
  });
  let one;
  await phase('collect-save',async()=>{
    await page.keyboard.press('Enter');
    await poll(()=>readSave(page,'mrp:'+hash),
      save=>save.files?.['score.dat']?.join(',')==='1,0,0,0','Missing score.dat');
    one=await poll(score,value=>value!==blank,'The score did not repaint');
  });
  await phase('reopen',async()=>{
    await reopen();
    await block(false);
    await poll(score,value=>value===one,'Wrong score after reopening');
  });
}

async function nes({page,phase,hash,reopen}){
  const colour=red=>page.waitForFunction(red=>{
    const canvas=document.querySelector('.retro-player canvas:not([hidden])');
    const pixels=canvas.getContext('2d').getImageData(96,96,2,1).data;
    return [0,4].some(i=>red?pixels[i]>pixels[i+2]+50:pixels[i+2]>pixels[i]+50);
  },red);
  await phase('checkerboard',()=>colour(false));
  await phase('controller-a',async()=>{
    await page.keyboard.down('z');
    await colour(true);
    await page.keyboard.up('z');
    await colour(false);
  });
  const battery=()=>readSave(page,'nes:battery:'+hash).then(save=>save.battery?.[0]);
  async function move(previous){
    await page.keyboard.down('ArrowRight');
    const current=await poll(battery,value=>value>0&&value!==previous,'No battery counter change');
    await page.keyboard.up('ArrowRight');
    return current;
  }
  const save=page.getByRole('button',{name:/保存即时存档/});
  const restore=page.getByRole('button',{name:/读取即时存档/});
  let saved;
  await phase('save',async()=>{
    await move(0);
    await save.click();
    const backup=await poll(()=>readSave(page,'nes:state:'+hash),
      data=>data.snapshot?.state?.cpu?.mem?.[0x21]>0,'Missing nonzero NES counter in snapshot');
    assert.equal(backup.sha256,hash);
    saved=backup.snapshot.state.cpu.mem[0x21];
  });
  await phase('slot-isolation',async()=>{
    await move(saved);
    await page.getByText('槽位 2',{exact:true}).click();
    await page.getByText('空槽位',{exact:true}).waitFor();
    assert.ok(await restore.isDisabled());
    await save.click();
    await poll(()=>readSave(page,'nes:state:'+hash+':2'),
      data=>data.snapshot?.state?.cpu?.mem?.[0x21]>saved,'Slot 2 did not save the later position');
    await page.getByText('槽位 3',{exact:true}).click();
    await page.getByText('空槽位',{exact:true}).waitFor();
    assert.ok(await restore.isDisabled());
  });
  await phase('restore',async()=>{
    await reopen();
    await colour(false);
    assert.ok(await battery()>saved,'Second position was not retained on cartridge');
    await restore.click();
    await page.locator('.status').filter({hasText:/已读取/}).waitFor();
    await poll(battery,value=>value===saved,'Restoring the snapshot did not rewind cartridge RAM');
  });
}

// RM-303 09.42, PPM R and red content pack, in the fixture loader's MCU/PPM/IMAGE order.
const rm303Red=[
  'b4280601dee32597c7240fba70dfd6b07cb1412aedc3597405d1780986c89927',
  'e1428ea92f2c8f7ef90d1025f6511d3ff6e3bdd39531e01ca2cbd29d44f0c7b1',
  '197385f884ce4fe0c14ffaeaa4ac76f1502ac13264b8bf24de9542546a3fc32f',
];

async function s40Menu(page,phase){
  const lcd=page.locator('canvas[aria-label="固件 LCD"]');
  const softkeys=[0,297,240,23],title=[0,24,120,19],index=[216,24,24,20];
  const standby=[
    '7c89f7920e4e658c91f1fc9320d208e76724f1faaaaa822f9e3d7d7497e9f89f',
    'c1421c9b52960354e32127ad384bf0dd7d2f24c674d14ca26bc71ad77e496c48',
  ];
  const menu='8303752ff8bfb4eb15240b6fd80c74cba888a4eb52d5bba255e58193ef9e98f1';
  const organiser='3b50a859a256af7f799676a92e332d1b1a7f68625369ac9e16d8383ef9dc984f';
  const selected='51b2acb8a9665241fd74505a233c553b46edc3355cee1332508d80d736649b56';
  const apps='be5b78fca062caa2445a865e3ef3efb1915e18936ae1dbc62a0f2ffb8db82767';
  // Compare only solid glyph pixels for the title and selection number.
  // Animated icons and the clock can change independently of user input.
  function read(region){
    return lcd.evaluate(async(canvas,{region,text})=>{
      const {data}=canvas.getContext('2d').getImageData(...region);
      const pixels=text?Uint8Array.from({length:data.length/4},(_,i)=>{
        const r=data[4*i],g=data[4*i+1],b=data[4*i+2];
        return (r===255&&g===0&&b===0)||(r===200&&g===200&&b===200);
      }):data;
      const hash=await crypto.subtle.digest('SHA-256',pixels);
      return Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
    },{region,text:region!==softkeys});
  }
  function match(region,expected,label,budget,settle=250){
    let since,last;
    return poll(()=>read(region),value=>{
      last=value;
      if(Array.isArray(expected)?!expected.includes(value):value!==expected){since=undefined;return false;}
      since??=performance.now();
      return performance.now()-since>=settle;
    },'Expected S40 '+label,budget).catch(error=>{
      throw Error(error.message+' (LCD '+last+')');
    });
  }
  const press=key=>page.keyboard.press(key,{delay:120});
  async function navigate(key,region,expected,label){
    const before=await read(region);
    await press(key);
    try{await match(region,expected,label,5500);}
    catch(error){
      // Retry once only while the previous selection/title is still visible.
      if(await read(region)!==before)throw error;
      await press(key);
      await match(region,expected,label);
    }
  }
  // The initial standby softkeys can paint before keypad scanning is ready.
  await phase('standby',()=>match(softkeys,standby,'standby',90000,3000));
  await phase('menu',()=>navigate('Enter',title,menu,'menu'));
  await phase('organiser',async()=>{
    await navigate('ArrowDown',index,selected,'Organiser selection');
    await navigate('Enter',title,organiser,'Organiser');
  });
  await phase('back-to-menu',async()=>{
    await press('e');
    await match(title,menu,'menu');
    await match(index,selected,'retained Organiser selection');
  });
  await phase('applications',async()=>{
    await navigate('ArrowRight',index,'4f35673c367c133156f87ff70c4e58508d8eee29862e12fdba093fd730704d77','Apps selection');
    await navigate('Enter',title,apps,'Applications');
  });
  const card='3c10b9603a6ee3cc83faac70f186dedd6c70b4766a1024a4315d92d01375794c';
  await phase('shared-card',async()=>{
    await navigate('Enter',title,card,'NO NAME card');
    await navigate('Enter',title,'f1f963d51e2f6aedcbcd867e319f0b15dc8f81c9298b398e5e3afd296cc0783b','RXTEST42 folder');
  });
  await phase('back-to-standby',async()=>{
    await press('e');
    await match(title,card,'NO NAME card');
    await press('e');
    await match(title,apps,'Applications');
    await press('e');
    await match(title,menu,'menu',timeout,1000);
    await press('e');
    await match(softkeys,standby,'standby');
  });
}

async function s40({page,phase,checkMenu}){
  await phase('lcd',()=>page.waitForFunction(()=>{
    const lcd=document.querySelector('canvas[aria-label="固件 LCD"]');
    const data=lcd.getContext('2d').getImageData(0,0,lcd.width,lcd.height).data;
    return new Uint32Array(data.buffer).some((p,i,a)=>p!==a[0]);
  }));
  if(checkMenu)await s40Menu(page,phase);
  else await phase('key',async()=>{
    // Wait for the boot sequence to settle before checking the direction key.
    const frame=()=>page.locator('canvas[aria-label="固件 LCD"]').evaluate(lcd=>lcd.toDataURL());
    const start=performance.now();
    let last,stableSince;
    const initial=await poll(frame,value=>{
      if(value!==last){last=value;stableSince=performance.now();}
      return performance.now()-start>6500&&performance.now()-stableSince>600;
    },'Firmware did not settle after boot');
    await page.keyboard.down('ArrowDown');
    await page.locator('[data-contact="ArrowDown"][data-pressed]').first().waitFor({state:'attached'});
    await page.keyboard.up('ArrowDown');
    await poll(frame,value=>value!==initial,'LCD did not change after ArrowDown');
  });
  await phase('stop',async()=>{
    await page.getByRole('button',{name:'停止固件'}).click();
    await page.locator('.retro-player[data-state="idle"]').waitFor();
  });
}

async function run(browser,platform,sample,exercise){
  const result={platform,status:'passed',phases:[]};
  report.cases.push(result);
  if(platform==='firmware'&&!firmware){
    result.status='skipped';
    result.reason='RETRO_RM303_DIR is unset';
    return;
  }
  const beginning=performance.now();
  const errors=[];
  let page;
  async function phase(name,action){
    const step={name,status:'passed'};
    result.phases.push(step);
    const start=performance.now();
    try{
      await action();
      assert.deepEqual(errors,[]);
    }catch(error){
      step.status='failed';
      throw error;
    }finally{step.durationMs=elapsed(start);}
  }
  try{
    let files;
    await phase('fixture',async()=>{
      if(platform==='firmware'){
        const names=await readdir(firmware);
        files=[/\.mcusw$/i,/\.ppm(_\w+)?$/i,/\.image(_\w+)?$/i].map(pattern=>{
          const entries=names.filter(name=>pattern.test(name));
          assert.equal(entries.length,1,'Expected exactly one firmware component matching '+pattern);
          return join(firmware,entries[0]);
        });
      }else files=[join(root,sample)];
      result.fixtures=await Promise.all(files.map(async file=>({name:basename(file),sha256:await digest(file)})));
      page=await browser.newPage({locale:'zh-CN',viewport:{width:1280,height:800},serviceWorkers:'block'});
      page.setDefaultTimeout(platform==='firmware'?90000:timeout);
      page.on('pageerror',error=>errors.push(error.message));
      await page.context().route('**/*',serve);
    });
    const checkMenu=platform==='firmware'&&rm303Red.every((sha,i)=>sha===result.fixtures[i].sha256);
    const reopen=()=>launch(page,files,platform,checkMenu);
    await phase('launch',reopen);
    await exercise({page,phase,hash:result.fixtures[0].sha256,reopen,checkMenu});
  }catch(error){
    result.status='failed';
    result.reason=error.message;
    result.pageErrors=errors;
    if(page)result.playerStatus=await page.locator('.status,.hub-error').allTextContents().catch(()=>[]);
    process.exitCode=1;
  }finally{
    await page?.close();
    result.durationMs=elapsed(beginning);
  }
}

let browser;
try{
  const {chromium}=createRequire(new URL('../../runtime/package.json',import.meta.url))('playwright');
  report.build=await digest(join(site,'index.html'));
  const channel=process.env.RETRO_BROWSER||(existsSync(chromium.executablePath())?'chromium':'chrome');
  browser=await chromium.launch({channel});
  report.browser=browser.version();
  await run(browser,'java','samples/counter/counter.jar',java);
  await run(browser,'mrp','site/probe.mrp',mrp);
  await run(browser,'nes','site/checker.nes',nes);
  await run(browser,'firmware',null,s40);
}catch(error){
  report.error=error.message;
  process.exitCode=1;
}finally{
  await browser?.close();
  report.durationMs=elapsed(started);
  await mkdir(output,{recursive:true});
  await writeFile(join(output,'report.json'),JSON.stringify(report,null,2)+'\n');
  console.log(JSON.stringify(report));
}
