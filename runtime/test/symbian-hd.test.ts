import assert from 'node:assert/strict';
import test from 'node:test';
import type {ImageDraw} from '../src/core/symbian/image-layer';
import type {HdTexturePack} from '../src/platform/hd-image-pack';
import {SymbianHd} from '../src/platform/symbian-hd';

const source={} as CanvasImageSource;
const whole=[0,0,8,6];
const waiting='高清素材已加载，等待匹配位图。';
const enabled='已启用高清素材。';
const fallback='此版本没有可用的高清素材，使用原始像素。';
function sprite():ImageDraw{
  const rgba=new Uint8Array(8*6*4+8).subarray(4,-4).fill(127);
  return {
    source:{width:8,height:6,rgba,path:'test.mbm',index:1},
    region:[2,1,4,3],src:[2.5,2,3,1],rect:[11,7,4,2],
    mask:Uint8Array.of(255,255,0,255,0,255,255,255),
  };
}
function deferred<T>(){
  let resolve!:(value:T)=>void;
  const promise=new Promise<T>(done=>{resolve=done;});
  return {promise,resolve};
}
function setup(overrides:Partial<HdTexturePack>={}){
  const calls:unknown[][]=[],reports:string[]=[];
  let invalidations=0;
  const pack:HdTexturePack={
    async preload(){calls.push(['preload']);return true;},
    async identify(bytes,width,height,encoding){
      calls.push(['identify',bytes,width,height,encoding]);
      return 'rgba8:fixture';
    },
    async load(keys:Set<string>){calls.push(['load',...keys]);return true;},
    get(key,region){calls.push(['get',key,region]);return {source,factor:2};},
    dispose(){calls.push(['dispose']);},
    ...overrides,
  };
  const hd=new SymbianHd(pack,()=>invalidations++,message=>reports.push(message));
  async function prepare(draw:ImageDraw){
    hd.setEnabled(true);
    await hd.idle();
    assert.equal(hd.active([draw]),false);
    await hd.idle();
  }
  return {hd,calls,reports,prepare,invalidations:()=>invalidations};
}
function canvas(fail=false){
  const calls:unknown[][]=[];
  const ctx={
    save(){calls.push(['save']);},
    beginPath(){calls.push(['begin']);},
    rect(...args:number[]){calls.push(['rect',...args]);},
    clip(){calls.push(['clip']);},
    drawImage(...args:unknown[]){calls.push(['draw',...args]);if(fail)throw Error('bitmap closed');},
    restore(){calls.push(['restore']);},
  } as unknown as OffscreenCanvasRenderingContext2D;
  return {ctx,calls};
}

test('S60 original mode performs no lookup, toggling off suppresses late preload and pending draws',async()=>{
  const delay=deferred<boolean>();
  let requests=0;
  const {hd,calls,reports,invalidations}=setup({preload(){requests++;return delay.promise;}});
  const draw=sprite(),output=canvas();
  hd.setEnabled(false);
  assert.equal(hd.active([draw]),false);
  assert.equal(requests,0);
  assert.equal(calls.length,0);
  assert.equal(invalidations(),0);
  hd.setEnabled(true);
  hd.setEnabled(true);
  assert.equal(hd.active([draw]),false);
  assert.equal(requests,1);
  hd.setEnabled(false);
  delay.resolve(true);
  await hd.idle();
  assert.equal(calls.length,0);
  assert.equal(invalidations(),2);
  assert.deepEqual(reports,['正在读取高清素材…']);
  hd.setEnabled(true);
  assert.equal(reports.at(-1),waiting);
  assert.equal(hd.active([draw,draw]),false);
  await hd.idle();
  assert.equal(hd.active([draw]),true);
  hd.setEnabled(false);
  hd.render(output.ctx);
  assert.equal(output.calls.length,0);
  assert.equal(hd.active([draw]),false);
  hd.setEnabled(true);
  assert.equal(hd.active([draw]),true);
  hd.render(output.ctx);
  assert.equal(reports.at(-1),enabled);
  assert.equal(requests,1);
  assert.deepEqual(calls.map(c=>c[0]),['identify','load','get','get']);
});

test('S60 hashes the entire RGBA view once and clips the local sprite in logical LCD coordinates',async()=>{
  const {hd,calls,reports,prepare}=setup();
  const draw=sprite(),output=canvas();
  await prepare(draw);
  assert.equal(hd.active([draw]),true);
  hd.render(output.ctx);
  assert.deepEqual(calls,[
    ['preload'],['identify',draw.source.rgba,8,6,'rgba8'],['load','rgba8:fixture'],
    ['get','rgba8:fixture',draw.region],
  ]);
  assert.deepEqual(output.calls,[
    ['save'],['begin'],['rect',11,7,2,1],['rect',14,7,1,1],['rect',12,8,3,1],
    ['clip'],['draw',source,1,2,6,2,11,7,4,2],['restore'],
  ]);
  hd.render(output.ctx);
  assert.equal(output.calls.length,8);
  assert.equal(hd.active([draw]),true);
  hd.render(output.ctx);
  assert.deepEqual(reports,['正在读取高清素材…',waiting,enabled]);
});

test('atlas hits and full-image fallback use absolute MBM coordinates after multiple crops',async()=>{
  for(const kind of ['atlas','whole','missing','unavailable']){
    const draw=sprite(),output=canvas(),lookups:number[][]=[];
    const {hd,prepare}=setup({
      get(_key,region:number[]){
        lookups.push(region);
        if(kind==='unavailable'||kind!=='atlas'&&region[2]!==8)return null;
        return {source,factor:2,atlas:kind==='atlas'};
      },
    });
    if(kind==='missing')draw.region=undefined;
    draw.mask=undefined;
    await prepare(draw);
    assert.equal(hd.active([draw]),kind!=='unavailable');
    hd.render(output.ctx);
    assert.deepEqual(lookups,kind==='atlas'?[draw.region]:kind==='missing'?[whole]:[draw.region,whole]);
    assert.deepEqual(output.calls,kind==='unavailable'?[]:[
      ['save'],['begin'],['rect',11,7,4,2],['clip'],['draw',source,5,4,6,2,11,7,4,2],['restore'],
    ]);
  }
});

test('a slow unmatched source invalidates the static LCD for a newer source and caches misses',async()=>{
  const delay=deferred<string|null>();
  let identified=0;
  const {hd,invalidations,calls}=setup({async identify(){return ++identified===1?delay.promise:'new';}});
  const first=sprite(),next=sprite();
  hd.setEnabled(true);
  await hd.idle();
  const before=invalidations();
  assert.equal(hd.active([first]),false);
  assert.equal(hd.active([next]),false);
  assert.equal(identified,1);
  delay.resolve(null);
  await hd.idle();
  assert.equal(invalidations(),before+1);
  assert.equal(hd.active([first,next]),false);
  await hd.idle();
  assert.equal(invalidations(),before+2);
  assert.equal(hd.active([first,next]),true);
  assert.equal(identified,2);
  assert.deepEqual(calls,[['preload'],['load','new'],['get','new',next.region]]);
});

test('switching back to original mode during identification skips the decode until re-enabled',async()=>{
  const delay=deferred<string>();
  const {hd,calls}=setup({identify:()=>delay.promise});
  const draw=sprite();
  hd.setEnabled(true);
  await hd.idle();
  assert.equal(hd.active([draw]),false);
  hd.setEnabled(false);
  delay.resolve('delayed');
  await hd.idle();
  assert.deepEqual(calls,[['preload']]);
  hd.setEnabled(true);
  assert.equal(hd.active([draw]),false);
  await hd.idle();
  assert.equal(hd.active([draw]),true);
  assert.deepEqual(calls,[['preload'],['load','delayed'],['get','delayed',draw.region]]);
});

test('missing, rejected and undecodable packs fall back without request loops',async()=>{
  for(const failure of ['missing','rejected','identify','decode']){
    let requests=0;
    const {hd,prepare,reports,calls}=setup({
      async preload(){
        requests++;
        if(failure==='rejected')throw Error('offline');
        return failure!=='missing';
      },
      async identify(){if(failure==='identify')throw Error('unavailable');return 'key';},
      async load(){return false;},
    });
    const draw=sprite();
    await prepare(draw);
    assert.equal(reports.at(-1),fallback);
    const before=reports.length;
    assert.equal(hd.active([draw]),false);
    assert.equal(hd.active([sprite()]),false);
    assert.equal(reports.length,before);
    hd.setEnabled(false);
    hd.setEnabled(true);
    await hd.idle();
    assert.equal(reports.at(-1),fallback);
    assert.equal(hd.active([draw]),false);
    assert.equal(requests,1);
    assert.equal(calls.length,0);
  }
});

test('a discarded bitmap restores the clip stack and schedules a fresh native frame after the current snapshot',async()=>{
  const {hd,prepare,reports,invalidations}=setup();
  const draw=sprite(),output=canvas(true);
  await prepare(draw);
  const before=invalidations();
  assert.equal(hd.active([draw,draw]),true);
  assert.doesNotThrow(()=>hd.render(output.ctx));
  assert.equal(output.calls.at(-1)![0],'restore');
  assert.equal(output.calls.filter(c=>c[0]==='draw').length,1);
  assert.equal(reports.at(-1),fallback);
  assert(!reports.includes(enabled));
  assert.equal(invalidations(),before);
  await hd.idle();
  assert.equal(invalidations(),before+1);
  assert.equal(hd.active([draw]),false);
  hd.render(output.ctx);
  assert.equal(output.calls.filter(c=>c[0]==='draw').length,1);
});

test('disposing S60 artwork during preload, identification or decode suppresses late updates and releases the pack once',async()=>{
  for(const stage of ['preload','identify','load']){
    const delay=deferred<boolean>(),started=deferred<boolean>();
    let loads=0;
    const wait=()=>{started.resolve(true);return delay.promise;};
    const {hd,calls,reports,invalidations}=setup({
      async preload(){return stage==='preload'?wait():true;},
      async identify(){if(stage==='identify')await wait();return 'fixture';},
      async load(){loads++;return wait();},
    });
    const draw=sprite();
    hd.setEnabled(true);
    if(stage!=='preload'){
      await hd.idle();
      assert.equal(hd.active([draw]),false);
    }
    await started.promise;
    const before=[reports.length,invalidations()];
    hd.dispose();
    hd.dispose();
    delay.resolve(false);
    await hd.idle();
    hd.setEnabled(false);
    hd.setEnabled(true);
    assert.equal(hd.active([draw]),false);
    assert.deepEqual([reports.length,invalidations()],before);
    assert.equal(loads,stage==='load'?1:0);
    assert.deepEqual(calls,[['dispose']]);
  }
});
