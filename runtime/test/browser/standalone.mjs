// After npm run build: node test/browser/standalone.mjs [path/to/qq_2012_0_0_1655_s60v3.sisx]
// RETRO_RUNTIME_DIST can point to an extracted JAR's META-INF/retro-runtime/browser.
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {chromium} from '@playwright/test';
import {tsImport} from 'tsx/esm/api';

const {storageProbe}=await tsImport('../fixtures/symbian.ts',import.meta.url);
const {archive}=await tsImport('../fixtures/jar.ts',import.meta.url);
const dist=resolve(process.env.RETRO_RUNTIME_DIST||fileURLToPath(new URL('../../dist/',import.meta.url)));
const qq=process.argv[2];
const home='https://standalone.test/';
const errors=[];
const channel=process.env.RETRO_BROWSER||(existsSync(chromium.executablePath())?'chromium':'chrome');
const browser=await chromium.launch({channel});

// No dev server, import map, React global, package endpoint or online fallback.
// Only library entries and their own Vite chunks may be requested.
async function host(){
  const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false});
  await context.routeWebSocket('**/*',socket=>{
    errors.push('Unexpected WebSocket');
    return socket.close();
  });
  await context.route('**/*',route=>{
    const request=route.request(),url=request.url();
    if(request.method()==='GET'&&url.startsWith(home)){
      const path=url.slice(home.length);
      if(!path)return route.fulfill({contentType:'text/html',body:'<!doctype html><input type=file><textarea></textarea>'});
      if(/^(?:runtime|symbian|html|(?:assets\/)?[\w-]+-[\w-]{8})\.js$/.test(path)&&existsSync(resolve(dist,path))){
        return route.fulfill({path:resolve(dist,path),contentType:'text/javascript'});
      }
    }
    errors.push(request.method()+' '+url);
    return route.abort();
  });
  const page=await context.newPage();
  page.on('pageerror',error=>errors.push(error.message));
  await page.goto(home);
  return page;
}

async function checkIme(page){
  const input=page.locator('textarea');
  await input.evaluate(async field=>{
    const {createTextBridge}=await import('./runtime.js');
    const bridge=createTextBridge({onEdit:(value,caret)=>field.dataset.edits=(field.dataset.edits||'')+value+'@'+caret});
    field.addEventListener('compositionstart',bridge.start);
    field.addEventListener('compositionend',()=>bridge.end(field));
    field.addEventListener('input',()=>bridge.publish(field));
  });
  await input.focus();
  const session=await page.context().newCDPSession(page);
  await session.send('Input.imeSetComposition',{text:'ni',selectionStart:2,selectionEnd:2});
  assert.equal(await input.inputValue(),'ni');
  assert.equal(await input.getAttribute('data-edits'),null,'IME draft sent to guest');
  await session.send('Input.insertText',{text:'你'});
  assert.equal(await input.getAttribute('data-edits'),'你@1','Commit exactly once with its caret');
  await session.detach();
  const replies=await page.evaluate(async()=>{
    const {bindHandsetEditor}=await import('./runtime.js');
    const secret=document.body.appendChild(document.createElement('input'));
    const results=[];
    const binding=bindHandsetEditor(secret,{id:1,title:'',text:'',maxLength:4,
      multiline:false,password:true,inputMode:'numeric'},(ok,value)=>results.push([ok,value]));
    secret.focus();
    secret.value='0123';
    secret.dispatchEvent(new Event('input'));
    binding.pause(true);
    if(secret.type!=='password'||secret.value||binding.finish(true))throw Error('Password pause');
    binding.pause(false);
    secret.focus();
    if(secret.value!=='0123')throw Error('Password draft lost');
    secret.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
    if(secret.value||binding.finish(true))throw Error('Editor did not close');
    return results;
  });
  assert.deepEqual(replies,[[true,'0123']]);
}

async function checkRestrictedDevices(page){
  const result=await page.evaluate(async()=>{
    const {handsetAppAccess,openHandsetDevices}=await import('./runtime.js');
    const deny={sharedCard:false,browserBattery:false,browserAudio:false};
    const quiet=handsetAppAccess('s60',{audio:{volume:0,muted:false}});
    const restricted=handsetAppAccess('s60',{},deny,{sharedCard:true});
    const warnings=[];
    // This isolated browser context has a new FAT card. Write one unallocated
    // sector through the board interface, then reopen it with different hosts.
    async function sector(policy,value){
      const devices=await openHandsetDevices('RM-303',message=>warnings.push(message),undefined,policy);
      try{
        const {sd}=devices,last=256*1024*1024-512;
        sd.command(7,1<<16);
        sd.command(17,last);
        const previous=sd.transfer(1);
        sd.command(12,0);
        if(value!==undefined){
          sd.command(24,last);
          for(let byte=0;byte<512;byte++)sd.transfer(1,value);
        }
        if(policy===deny&&devices.battery.read().source!=='simulated')throw Error('Browser battery was exposed');
        return previous;
      }finally{await devices.close();}
    }
    return {
      quiet:[quiet.audio.available,quiet.audio.muted,quiet.audio.enabled],
      denied:[restricted.sharedCard.enabled,restricted.battery.enabled,restricted.audio.available],
      sectors:[await sector(undefined,73),await sector(deny,91),await sector(undefined)],
      warnings,
    };
  });
  assert.deepEqual(result.quiet,[true,true,false]);
  assert.deepEqual(result.denied,[false,false,false]);
  assert.deepEqual(result.sectors,[0,0,73]);
  assert.equal(result.warnings.length,1);
  assert.match(result.warnings[0],/临时卡/);
}

async function checkCapture(page){
  const result=await page.evaluate(async()=>{
    const {capturePlayerPng,recordPlayerVideo}=await import('./runtime.js');
    // No DOM attachment, CSS or child order. The strip has its own render scale.
    function layer(color,height){
      const canvas=document.createElement('canvas');
      canvas.width=80;canvas.height=height;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=color;ctx.fillRect(0,0,80,height);
      return canvas;
    }
    const screen=layer('red',60),softkeys={canvas:layer('lime',20),height:10};
    const replacement=layer('blue',60);
    replacement.getContext('2d').clearRect(0,0,80,30);
    function pixel(frame,y){return [...frame.getContext('2d').getImageData(10,y,1,1).data];}
    const bitmap=await createImageBitmap(await capturePlayerPng({screen,softkeys}));
    const frame=layer('black',60);
    frame.getContext('2d').drawImage(bitmap,0,0);
    bitmap.close();
    const strip=[pixel(frame,49),pixel(frame,50)];
    const captureStream=HTMLCanvasElement.prototype.captureStream;
    let output,stream,reads=0;
    HTMLCanvasElement.prototype.captureStream=function(fps){
      output=this;
      return stream=captureStream.call(this,fps);
    };
    try{
      let layers={screen,softkeys};
      const recording=recordPlayerVideo(()=>{reads++;return layers;});
      const before=[pixel(output,10),pixel(output,55)];
      layers={screen,softkeys,replacement};
      const deadline=performance.now()+3000;
      while(reads===1&&performance.now()<deadline)await new Promise(requestAnimationFrame);
      const after=[pixel(output,10),pixel(output,55)];
      recording.cancel();
      recording.stop();
      const error=await recording.done.then(()=>'unexpected export',error=>error.name);
      return {strip,before,after,error,track:stream.getVideoTracks()[0].readyState};
    }finally{HTMLCanvasElement.prototype.captureStream=captureStream;}
  });
  const strip=[[255,0,0,255],[0,255,0,255]];
  assert.deepEqual(result,{strip,before:strip,after:[[0,0,0,255],[0,0,255,255]],error:'AbortError',track:'ended'});
}

async function checkHtml(page){
  const zip=archive([
    ['demo/INDEX.html','<!doctype html><title>离线</title><link rel="stylesheet" href="../style.css">'+
      '<body><script src="https://cdn.invalid/blocked.js"></script><script src="app.js"></script>'],
    ['style.css','body{background:#123456}'],
    ['demo/app.js','document.body.textContent=localStorage.last||"empty";'+
      'onkeydown=e=>{localStorage.last=e.code;document.body.textContent=e.code};'],
  ]);
  await page.evaluate(async bytes=>{
    const {openHtmlGame,inspectHtml}=await import('./html.js');
    const {game,name}=await inspectHtml(new Uint8Array(bytes),'demo.ZIP');
    if(name!=='离线')throw Error('HTML metadata');
    localStorage.last='host';
    const frame=document.body.appendChild(document.createElement('iframe'));
    window.play=store=>new Promise((resolve,reject)=>{
      window.player=openHtmlGame(frame,{game,sha256:'a'.repeat(64),store,onError:reject,onReady:resolve});
    });
    await window.play();
  },[...zip]);
  const body=page.frameLocator('iframe').frameLocator('iframe').locator('body');
  assert.equal(await body.textContent(),'empty');
  const isolation=await body.evaluate(()=>{
    const blocked=fn=>{try{fn();return false;}catch(error){return error.name==='SecurityError';}};
    return [origin,blocked(()=>document.cookie),blocked(()=>top.localStorage),blocked(()=>indexedDB.open('retro-software'))];
  });
  assert.deepEqual(isolation,['null',true,true,true]);
  const sample=await page.evaluate(async()=>{
    window.player.pause();
    const {blob}=await window.player.capture();
    const bitmap=await createImageBitmap(blob);
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.drawImage(bitmap,0,0);
    bitmap.close();
    window.player.resume();
    window.player.input('7',true);
    window.player.input('7',false);
    return [...ctx.getImageData(100,100,1,1).data];
  });
  assert.deepEqual(sample,[18,52,86,255]);
  await page.waitForFunction(async()=>JSON.parse(await window.player.backup('demo').text()).localStorage.last==='Digit7');
  await page.evaluate(async()=>{
    await window.player.flushSaves();
    window.player.stop();
    await window.play();
  });
  assert.equal(await body.textContent(),'Digit7');
  await page.evaluate(async()=>{
    const data=JSON.parse(await window.player.backup('demo').text());
    data.localStorage.last='restored';
    await window.player.restore(new Blob([JSON.stringify(data)]));
  });
  await body.filter({hasText:'restored'}).waitFor();
  // Hold the host transaction until another launch is requested. No new
  // game can see stale data or write it back over the imported snapshot.
  const outcome=await page.evaluate(async()=>{
    const began=Promise.withResolvers(),commit=Promise.withResolvers();
    window.player.stop();
    await window.play(()=>{began.resolve();return commit.promise;});
    const data=JSON.parse(await window.player.backup('demo').text());
    data.localStorage.last='committed';
    const importing=window.player.restore(new Blob([JSON.stringify(data)])).catch(error=>error.name);
    await began.promise;
    window.player.restart();
    await new Promise(requestAnimationFrame);
    const loading=document.querySelector('iframe').hasAttribute('srcdoc');
    commit.resolve();
    return [loading,await importing];
  });
  assert.deepEqual(outcome,[false,'AbortError']);
  await body.filter({hasText:'committed'}).waitFor();
  const state=await page.evaluate(async()=>{
    const {loadHtmlSave,deleteHtmlSave}=await import('./html.js');
    const id='html:'+'a'.repeat(64);
    window.player.stop();
    await window.player.flushSaves();
    await deleteHtmlSave(id);
    return [localStorage.last,await loadHtmlSave(id)];
  });
  assert.deepEqual(state,['host',{localStorage:{},sessionStorage:{}}]);
}

async function checkQq(page){
  const input=page.locator('input[type=file]');
  await input.setInputFiles(resolve(qq));
  const metadata=await input.evaluate(async field=>{
    const {inspectPackage,selectApplication}=await import('./runtime.js');
    const info=await inspectPackage(field.files[0],{platform:'s60'});
    const app=selectApplication(info);
    if(!app?.icon?.size||!info.icon||await info.icon.text()!==await app.icon.text())throw Error('Missing registered icon');
    const url=URL.createObjectURL(app.icon);
    try{
      const image=new Image();
      image.src=url;
      await image.decode();
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(image,0,0,32,32);
      const pixels=ctx.getImageData(0,0,32,32).data;
      return {platform:info.platform,name:info.name,version:info.version,entry:app.entry,uid:app.uid,
        caption:app.name,type:app.icon.type,visible:pixels.some((v,i)=>i%4===3&&v>0)};
    }finally{URL.revokeObjectURL(url);}
  });
  assert.deepEqual(metadata,{platform:'s60',name:'手机QQ',version:'12.0.1655',entry:'C:\\sys\\bin\\QQ_0x20027579.exe',
    uid:0x20027579,caption:'QQ2012',type:'image/svg+xml',visible:true});
}

// The fixture creates a private file on first boot, then returns its byte on
// subsequent boots. Import into a fresh context to exclude any stale IndexedDB.
async function runProbe(page,backup){
  const input=page.locator('input[type=file]');
  await input.setInputFiles({name:'payload.bin',mimeType:'application/octet-stream',buffer:storageProbe(42)});
  const result=await input.evaluate(async(field,backup)=>{
    const {inspectPackage,createSaveTransfer}=await import('./runtime.js');
    const file=field.files[0];
    const info=await inspectPackage(file,{platform:'s60'});
    if(info.platform!=='s60'||info.icon||!info.mainEntry)throw Error('Unexpected synthetic SIS metadata');
    const {testSymbian,exportSymbianSave,importSymbianSave}=await import('./symbian.js');
    const transfer=createSaveTransfer();
    if(backup){
      transfer.select(new File([backup],'counter.json'));
      await transfer.confirm((data,signal)=>importSymbianSave(file,info.mainEntry,data,signal));
    }
    const report=await testSymbian(file,info.mainEntry,new AbortController().signal);
    if(!backup)await transfer.export(signal=>exportSymbianSave(file,info.mainEntry,signal),async blob=>{backup=await blob.text();});
    return {backup,exit:report.exitCode,notice:report.reason||transfer.state.notice};
  },backup);
  assert.equal(result.exit,backup?42:0,result.notice);
  assert.ok(result.backup,result.notice);
  return result.backup;
}

try{
  const page=await host();
  // Render an isolated PCM pulse through the distributed
  // AudioEngine. Disconnect the speakers and observe the actual master output.
  const amplitude=await page.evaluate(async()=>{
    const {AudioEngine}=await import('./runtime.js');
    const context=new AudioContext();
    const audio=new AudioEngine({context,autoTimer:false});
    try{
      audio.master.disconnect();
      const analyser=context.createAnalyser(),silent=context.createGain();
      silent.gain.value=0;
      audio.master.connect(analyser).connect(silent).connect(context.destination);
      await audio.unlock();
      audio.setVolume(50);
      const samples=new Float32Array(1600).fill(.5);
      audio.handle({id:7,serial:1,action:'pcm',samples,channels:1,rate:8000,level:50});
      const data=new Float32Array(analyser.fftSize);
      let peak=0;
      for(let i=0;i<60&&peak<.12;i++){
        await new Promise(resolve=>setTimeout(resolve,10));
        analyser.getFloatTimeDomainData(data);
        peak=Math.max(peak,...data);
      }
      audio.setMuted(true);
      audio.handle({id:7,serial:1,action:'pcm-stop'});
      audio.handle({id:7,serial:2,action:'pcm',samples,channels:1,rate:8000,level:100});
      const at=context.currentTime;
      for(let i=0;i<60&&context.currentTime-at<.12;i++)await new Promise(resolve=>setTimeout(resolve,10));
      if(context.currentTime-at<.12)throw Error('Audio clock did not advance');
      analyser.getFloatTimeDomainData(data);
      return {peak,muted:Math.max(...data.map(Math.abs))};
    }finally{audio.dispose();}
  });
  assert.ok(amplitude.peak>.12&&amplitude.peak<.15,'PCM should pass through per-stream and master gain');
  assert.equal(amplitude.muted,0);
  await page.evaluate(async()=>{
    const {createSessionController,playerDebugReport}=await import('./runtime.js');
    const controller=createSessionController(),{metrics}=controller.start();
    metrics.loaded();metrics.ready();metrics.paint();metrics.interactive();
    await new Promise(requestAnimationFrame);
    controller.stop();
    const session=metrics.getSnapshot();
    const report=playerDebugReport({platform:'Test',source:'local',title:'Test',status:'idle',session});
    if(session.frames!==1||session.outcome!=='stopped'||!report.text.includes('首帧'))throw Error('Session diagnostics');
  });
  const access=await page.evaluate(async()=>{
    const {createRuntimeSettings,handsetAppAccess}=await import('./runtime.js');
    const settings=createRuntimeSettings();
    Object.defineProperty(navigator,'vibrate',{value:()=>true,configurable:true});
    settings.update('device',{vibration:true});
    const saved=createRuntimeSettings().getSnapshot();
    return ['mrp','s60','java','nes'].map(platform=>{
      const {http,vibration}=handsetAppAccess(platform,saved,{appVibration:true});
      return [http.enabled,vibration.enabled];
    });
  });
  assert.deepEqual(access,[[false,true],[false,true],[false,true],[false,false]]);
  await checkRestrictedDevices(page);
  await checkIme(page);
  await checkCapture(page);
  await checkHtml(page);
  if(qq)await checkQq(page);
  const backup=await runProbe(page);
  await page.context().close();
  await runProbe(await host(),backup);
  assert.deepEqual(errors,[]);
  console.log('PASS standalone runtime: app settings, restricted devices, IME, layered PNG and recording, HTML sandbox, S60 inspection, cross-context save transfer'+(qq?', QQ2012 registered icon':''));
}finally{await browser.close();}
