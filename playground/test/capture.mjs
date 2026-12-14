import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {chromium}=createRequire(new URL('../../runtime/package.json',import.meta.url))('@playwright/test');
const {outputFiles}=await build({
  bundle:true,write:false,outdir:'capture-test',jsx:'automatic',define:{'process.env.NODE_ENV':'"production"'},
  stdin:{loader:'tsx',resolveDir:fileURLToPath(new URL('../web/',import.meta.url)),contents:`
    import {createRoot} from 'react-dom/client';
    import {CaptureTools} from './CaptureTools';
    const canvas={current:document.querySelector('canvas')};
    const root=createRoot(document.querySelector('main'));
    window.mount=paused=>root.render(<CaptureTools canvas={canvas} name="Retro/Test" paused={paused}/>);
    window.exit=()=>root.unmount();
    window.mount(false);
  `},
});

const browser=await chromium.launch({channel:'chrome'});
try{
  const page=await browser.newPage({viewport:{width:320,height:660}});
  page.setDefaultTimeout(8000);
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  await page.setContent('<main></main><div><canvas width="160" height="120" tabindex="0"></canvas></div>');
  await page.evaluate(()=>{
    const base=document.querySelector('canvas');
    const ctx=base.getContext('2d');
    ctx.fillStyle='red';ctx.fillRect(0,0,160,120);
    window.showForm=()=>{
      base.hidden=true;
      const form=document.createElement('canvas');
      form.className='lcd-display';form.width=160;form.height=120;
      const context=form.getContext('2d');
      context.fillStyle='lime';context.fillRect(0,0,160,120);
      base.after(form);
    };
  });
  for(const file of outputFiles){
    if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
    else await page.addScriptTag({content:file.text});
  }
  const button=text=>page.getByRole('button',{name:text});
  async function checkDownload(action,ext,color){
    const pending=page.waitForEvent('download');
    await action();
    const download=await pending;
    assert.ok(download.suggestedFilename().startsWith('Retro_Test-'));
    assert.ok(download.suggestedFilename().endsWith('.'+ext));
    const data=await readFile(await download.path());
    assert.ok(data.length>100);
    const actual=await page.evaluate(async({url,image})=>{
      const frame=document.createElement(image?'img':'video');
      await new Promise((resolve,reject)=>{
        frame.onerror=()=>reject(Error('Cannot decode export'));
        if(image)frame.onload=resolve;
        else frame.onloadeddata=resolve;
        frame.src=url;
      });
      if(!image){
        frame.muted=true;
        await frame.play();
        await new Promise(resolve=>frame.requestVideoFrameCallback(resolve));
      }
      const ctx=document.createElement('canvas').getContext('2d');
      ctx.drawImage(frame,0,0);
      return {width:image?frame.width:frame.videoWidth,height:image?frame.height:frame.videoHeight,
        audio:image?0:frame.captureStream().getAudioTracks().length,pixel:[...ctx.getImageData(10,10,1,1).data]};
    },{url:'data:'+(ext==='png'?'image/png':'video/webm')+';base64,'+data.toString('base64'),image:ext==='png'});
    assert.deepEqual([actual.width,actual.height,actual.audio],[160,120,0]);
    assert.ok(actual.pixel[color]>240,JSON.stringify(actual));
  }
  const shot=()=>button('截图').click();
  const record=async()=>{
    await button('静音录制').click();
    await button(/停止.*00:01/).waitFor();
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  };
  await checkDownload(shot,'png',0);
  await page.evaluate(()=>{
    document.querySelector('canvas').hidden=true;
    window.recorder=window.MediaRecorder;
    window.MediaRecorder=undefined;
    window.mount(false);
  });
  await button('录制不可用').waitFor();
  assert.ok(await button('录制不可用').isDisabled());
  await shot();
  await page.getByText('当前画面无法导出').waitFor();
  await page.evaluate(()=>{window.MediaRecorder=window.recorder;window.mount(false);});
  await page.evaluate(()=>window.showForm());
  await checkDownload(shot,'png',1);
  await record();
  await checkDownload(()=>button(/停止/).click(),'webm',1);
  await record();
  await checkDownload(()=>page.evaluate(()=>window.mount(true)),'webm',1);
  assert.ok(await button('静音录制').isDisabled());
  await page.evaluate(()=>window.mount(false));
  await record();
  await checkDownload(()=>page.evaluate(()=>window.exit()),'webm',1);
  assert.deepEqual(errors,[]);
  console.log('Capture passed: PNG, hidden source, unsupported recorder, LCDUI, silent video, pause, unmount and mobile width');
} finally {await browser.close();}
