// Offline audit of caller-supplied packages, one clean origin per file.
// RETRO_RUNTIME_DIST=dist node test/browser/s60-batch.mjs output-dir app.sisx ...
// Optional S60_KEYS=ArrowDown,Enter,5:2000 (last key held for 2 seconds). Wait:3500 delays without sending a key.
// Edit:x:y opens a visible field using the public editor bridge. Supply
// non-secret fixture text with S60_EDIT_TEXT. Never fill password prompts.
// S60_CARD_FILE imports one test file into a fresh temporary card and
// mounts it for the specified launch only. No user card or save is accessed.
// S60_AUDIO_PROBE=1 measures PCM frame counts and master output peaks for
// synthetic audio fixtures. No sound is sent to speakers or saved to disk.
// S60_REOPEN=1 repeats after a normal exit and page reload without
// pressing any keys. S60_REOPEN_KEYS also enables a second launch. Use
// S60_REMOUNT=1 to explicitly mount the same test volume on that launch.
import {chromium} from '@playwright/test';
import {existsSync} from 'node:fs';
import {mkdir,writeFile} from 'node:fs/promises';
import {basename,resolve} from 'node:path';
import assert from 'node:assert/strict';

const [folder,...paths]=process.argv.slice(2);
const cardFile=process.env.S60_CARD_FILE;
const audioProbe=process.env.S60_AUDIO_PROBE==='1';
if(audioProbe)assert(cardFile,'Supply a synthetic test file with S60_CARD_FILE');
const editText=process.env.S60_EDIT_TEXT;
if(cardFile)assert.equal(paths.length,1,'Select one package to test with the card');
const parseKeys=value=>value?value.split(',').map(input=>{
  if(input.startsWith('Edit:')){
    const [key,x,y,...extra]=input.split(':');
    assert(paths.length===1&&editText!==undefined&&!extra.length&&[x,y].every(n=>/^\d+$/.test(n)));
    return {key,point:{x:Number(x),y:Number(y)},hold:0};
  }
  const [key,ms='125',...extra]=input.split(':');
  const hold=Number(ms);
  assert(key&&!extra.length&&Number.isInteger(hold)&&hold>0&&hold<=10000,'Expected key[:holdMs] with 1..10000 ms');
  return {key,hold};
}):[];
const keys=parseKeys(process.env.S60_KEYS),reopen=parseKeys(process.env.S60_REOPEN_KEYS);
const relaunch=process.env.S60_REOPEN==='1'||reopen.length>0;
assert(paths.length,'Supply an output directory and at least one local SIS/SISX');
const dist=resolve(process.env.RETRO_RUNTIME_DIST||'dist');
assert(existsSync(resolve(dist,'symbian.js')));
await mkdir(folder,{recursive:true});
const browser=await chromium.launch({channel:process.env.RETRO_BROWSER||'chrome'});
const base='https://offline.test/';
async function inspect(path){
  const context=await browser.newContext({acceptDownloads:false,serviceWorkers:'block'});
  const errors=[];
  await context.routeWebSocket('**/*',socket=>{errors.push('WebSocket');return socket.close();});
  await context.route('**/*',route=>{
    const request=route.request(),url=request.url(),file=url.slice(base.length);
    if(url.startsWith(base)&&request.method()==='GET'){
      if(!file)return route.fulfill({contentType:'text/html',body:'<!doctype html><input type=file>'});
      if(/^(?:runtime|symbian|(?:assets\/)?[\w-]+-[\w-]{8})\.js$/.test(file)&&existsSync(resolve(dist,file)))
        return route.fulfill({path:resolve(dist,file),contentType:'text/javascript'});
    }
    errors.push('Unexpected asset request');
    return route.abort();
  });
  const name=basename(path);
  // A first-frame audit has no input. Allow the requested hold and settle
  // times on top of that deadline for longer interactive paths.
  const timeout=setTimeout(()=>void context.close(),(relaunch?60000:30000)+[...keys,...reopen].reduce((n,k)=>n+k.hold+1100,0));
  try{
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    await page.goto(base);
    await page.locator('input').setInputFiles(resolve(path));
    if(cardFile){
      await page.evaluate(()=>{const input=document.createElement('input');input.type='file';document.body.append(input);});
      await page.locator('input').nth(1).setInputFiles(resolve(cardFile));
    }
    const launch=(keys,remount=false)=>page.evaluate(async ({keys,remount,editText,audioProbe})=>{
      const {inspectPackage,getPackageThumbnail,AudioEngine}=await import('./runtime.js');
      const {runSymbian,selectSymbianEntry}=await import('./symbian.js');
      const file=document.querySelector('input').files[0];
      const info=await inspectPackage(file,{platform:'s60'});
      // Older release artifacts only exposed the selected icon on PackageInfo.
      const entry=selectSymbianEntry(info);
      const icon=getPackageThumbnail?getPackageThumbnail(info,entry):info.icon;
      const result={name:info.name,version:info.version,entry,icon:icon?.type,frames:0,images:[]};
      if(icon){
        const img=new Image();
        img.src=URL.createObjectURL(icon);
        try{await img.decode();result.decoded=img.naturalWidth>0;}
        catch{result.decoded=false;}
        finally{URL.revokeObjectURL(img.src);}
      }
      if(!entry)return result;
      const lifetime=new AbortController(),canvas=document.createElement('canvas');
      const documentFile=document.querySelectorAll('input')[1]?.files[0];
      if(documentFile){
        const {manageCard}=await import('./runtime.js');
        await manageCard('',{type:'import',file:documentFile});
      }
      let ready=false,ended=false;
      function frame(f,stage){
        if(!f)return;
        const {width,height,rgba}=f;
        const pixels=new Uint32Array(rgba.buffer,rgba.byteOffset,rgba.length/4);
        if(!pixels.some(pixel=>pixel!==pixels[0]))return;
        result.frames++;
        if(stage==='running')ready=true;
        if(canvas.width!==width||canvas.height!==height){canvas.width=width;canvas.height=height;}
        canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba),width,height),0,0);
        if(!result.first){result.first=stage;result.images.push(canvas.toDataURL());}
      }
      let requested=false;
      const onEditor=(request,submit)=>{
        const accept=requested&&!request.password&&editText!==undefined;
        requested=false;
        if(accept)result.edits=(result.edits??0)+1;
        submit(accept,accept?editText:'');
      };
      // One fresh page per launch. Count guest PCM separately from the
      // post-gain signal so a silent buffer cannot pass as audible output.
      let meter;
      if(audioProbe){
        const audio=result.audio={frames:0,stops:0,peak:0,steps:[]};
        const {initialize,handle}=AudioEngine.prototype;
        AudioEngine.prototype.initialize=function(context){
          initialize.call(this,context);
          this.master.disconnect();
          const analyser=context.createAnalyser(),silent=context.createGain();
          silent.gain.value=0;
          this.master.connect(analyser).connect(silent).connect(context.destination);
          const samples=new Float32Array(analyser.fftSize);
          meter=setInterval(()=>{
            analyser.getFloatTimeDomainData(samples);
            for(const value of samples)audio.peak=Math.max(audio.peak,Math.abs(value));
          },20);
        };
        AudioEngine.prototype.handle=function(command){
          if(command.action==='pcm'){
            audio.rate=command.rate;audio.channels=command.channels;
            audio.frames+=command.samples.length/command.channels;
          }else if(command.action==='pcm-stop')audio.stops++;
          return handle.call(this,command);
        };
      }
      const live=runSymbian(file,entry,lifetime.signal,f=>frame(f,'running'),undefined,onEditor,undefined,
        {sharedCard:!!documentFile||remount,browserAudio:audioProbe,browserBattery:false,onStartupFrame:f=>frame(f,'startup')});
      const done=live.done.then(report=>{
        result.reason=report.reason;result.exitCode=report.exitCode;result.instructions=report.instructions;
        if(report.restoredFiles!==undefined)result.restoredFiles=report.restoredFiles;
        if(report.savedFiles!==undefined)result.savedFiles=report.savedFiles;
      },e=>{if(!lifetime.signal.aborted)result.error=e.message;}).finally(()=>{ended=true;});
      const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
      const until=performance.now()+14000;
      while(!ended&&!ready&&performance.now()<until)await delay(80);
      if(ready){
        await delay(500);
        for(const {key,hold,point} of keys){
          if(ended)break;
          if(key==='Wait')await delay(hold);
          else if(key==='Edit'){requested=true;live.edit(point);}
          else{live.key(key,true);await delay(hold);live.key(key,false);}
          await delay(1100);
          requested=false;
          if(audioProbe){
            const {frames,stops,peak}=result.audio;
            result.audio.steps.push({key,frames,stops,peak});
          }
          result.images.push(canvas.toDataURL());
        }
        result.images.push(canvas.toDataURL());
      }
      if(!ended)result.state=ready?'interactive frame received':'time limit';
      lifetime.abort();await done;
      clearInterval(meter);
      return result;
    },{keys,remount,editText,audioProbe});
    const {images,...result}=await launch(keys);
    if(relaunch&&result.exitCode===0){
      await page.reload();
      await page.locator('input').setInputFiles(resolve(path));
      const {images:next,...second}=await launch(reopen,!!cardFile&&process.env.S60_REMOUNT==='1');
      result.reopened=second;
      for(const [i,data] of next.entries())await writeFile(resolve(folder,name+'-reopen-'+i+'.png'),Buffer.from(data.split(',')[1],'base64'));
    }
    for(const [i,data] of images.entries())await writeFile(resolve(folder,name+'-'+i+'.png'),Buffer.from(data.split(',')[1],'base64'));
    return {file:name,...result,errors};
  }catch(e){return {file:name,error:e.message,errors};}
  finally{clearTimeout(timeout);await context.close();}
}
try{
  const queue=paths.slice();
  await Promise.all(Array.from({length:Math.min(3,paths.length)},async()=>{
    while(queue.length){
      const path=queue.shift(),result=await inspect(path);
      console.log(JSON.stringify(result));
      await writeFile(resolve(folder,basename(path)+'.json'),JSON.stringify(result,null,2));
    }
  }));
}finally{await browser.close();}
