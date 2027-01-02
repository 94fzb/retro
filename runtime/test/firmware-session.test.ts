import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {runFirmware,type FirmwareControls,type FirmwareHost} from '../src/firmware';
import {driveFirmware} from '../src/platform/firmware-session';

// Exercise the browser loop at the machine boundary, without redistributing
// any firmware or depending on elapsed host time.
function fixture(t:TestContext){
  const controller=new AbortController();
  const page=new EventTarget();
  for(const [name,value] of Object.entries({window:page,document:{hidden:false}})){
    const prior=Object.getOwnPropertyDescriptor(globalThis,name);
    Object.defineProperty(globalThis,name,{configurable:true,value});
    t.after(()=>prior?Object.defineProperty(globalThis,name,prior):Reflect.deleteProperty(globalThis,name));
  }
  const trace:string[]=[],instructions:number[]=[];
  const lcd={width:1,height:1,rgba:new Uint8ClampedArray(4),written:0};
  const host={
    signal:controller.signal,devices:{sim:{operatorName:'Test'}} as FirmwareHost['devices'],
    frame(frame){assert.equal(frame.pixels,lcd.rgba);trace.push('frame');},
    controls(_controls:FirmwareControls){trace.push('controls');},
    status:t.mock.fn(),network:t.mock.fn(),events:t.mock.fn(),
    metrics:{
      ready(){trace.push('ready');},
      paint(){trace.push('paint');},
      interactive(){trace.push('interactive');},
      progress({instructions:n}:{instructions:number}){instructions.push(n);},
      finish(outcome:string){trace.push(outcome);},
    } as FirmwareHost['metrics'],
  } satisfies FirmwareHost;
  const machine={
    elapsedMs:0,clockLeadMs:0,clockConfirmed:false,networkRegistration:1,signalStrengthPercent:60,
    flushFlash(){trace.push('flush');},closeFlash(){trace.push('close');},
    display:()=>lcd,queryNetworkRegistration:t.mock.fn(),syncClock:()=>true,
    keyScans:(_key:string):number|undefined=>0,setKey:(_key:string,_down:boolean)=>true,
    async runSlice(_budget:number){return {reason:'power-off',fetched:1};},
  };
  const run=()=>driveFirmware(machine as unknown as Parameters<typeof driveFirmware>[0],'RM-303 · test',host);
  return {controller,host,trace,machine,run,page,lcd,instructions};
}

test('firmware reports first visible pixels and input readiness once, skips unchanged frames and releases Flash',async t=>{
  const {host,machine,trace,instructions,lcd,run,page}=fixture(t);
  let slice=0;
  machine.runSlice=async budget=>{
    assert.equal(budget,150000);
    if(++slice===2)page.dispatchEvent(new Event('pagehide'));
    lcd.written=[0,0,1,1,2][slice];
    return {reason:slice===4?'power-off':'budget',fetched:slice*250};
  };
  await run();
  page.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(trace,['controls','ready','flush','frame','paint','interactive','frame','paint','close','exited']);
  assert.equal(instructions.at(-1),1000);
  assert.equal(host.network.mock.callCount(),1);
  assert.equal(host.status.mock.calls.at(-1)?.arguments[0],'固件停止 · power-off');
});

test('a machine fault reports failure and its final instruction count after closing Flash',async t=>{
  const {machine,trace,instructions,run}=fixture(t);
  machine.runSlice=async()=>({reason:'watchdog',fetched:102});
  await run();
  assert.deepEqual(trace,['controls','ready','close','failed']);
  assert.deepEqual(instructions,[102]);
});

test('failed ARM module loads close metrics and propagate the load error',async t=>{
  const {host,trace}=fixture(t);
  t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:404}));
  await assert.rejects(runFirmware([],host),/无法加载 ARM 内核/);
  assert.deepEqual(trace,['failed']);
});

test('key edges wait for the guest scan or deadline, including a release between two presses',async t=>{
  const {host,machine,run}=fixture(t);
  host.metrics=undefined;
  const keys:string[]=[];
  host.controls=({key}:FirmwareControls)=>{
    for(const name of ['1','2','Next']){key!(name,true);key!(name,false);}
  };
  let scans=0,slice=0;
  machine.keyScans=key=>key==='Next'?undefined:scans;
  machine.setKey=(key,down)=>{keys.push(machine.elapsedMs+':'+key+(down?'+':'-'));return true;};
  const times=[35,70,120,130,529,530,531,630,631];
  machine.runSlice=async()=>{
    if(slice===times.length)return {reason:'power-off',fetched:100};
    machine.elapsedMs=times[slice++];
    if(machine.elapsedMs===70||machine.elapsedMs===531)scans++;
    return {reason:'budget',fetched:slice};
  };
  await run();
  assert.deepEqual(keys,['0:1+','70:1-','130:2+','530:2-','531:Next+','631:Next-']);
});

test('aborting before loading skips the fetch, and a late machine is closed without binding controls',async t=>{
  const {controller,host,trace,run}=fixture(t);
  const fetch=t.mock.method(globalThis,'fetch',async()=>new Response());
  controller.abort();
  await assert.rejects(runFirmware([],host),{name:'AbortError'});
  assert.equal(fetch.mock.callCount(),0);
  await run();
  assert.deepEqual(trace,['close']);
});

test('abort wakes a throttled timer without running the next slice', {timeout:1500},async t=>{
  const {controller,trace,machine,run}=fixture(t);
  machine.clockLeadMs=60000;
  machine.runSlice=async()=>assert.fail('cancelled firmware was run');
  const running=run();
  controller.abort();
  await running;
  assert.deepEqual(trace,['controls','ready','close']);
});

test('aborting during an async slice discards its frame, radio state and statistics',async t=>{
  const {controller,trace,machine,host,instructions,lcd,run}=fixture(t);
  machine.runSlice=async()=>{
    lcd.written=1;
    controller.abort();
    return {reason:'budget',fetched:200};
  };
  await run();
  assert.deepEqual(trace,['controls','ready','close']);
  assert.deepEqual(instructions,[]);
  assert.equal(host.network.mock.callCount(),0);
  assert.equal(host.status.mock.callCount(),0);
});

test('render failures propagate after releasing firmware resources without reporting a frame',async t=>{
  const {host,trace,run,lcd,page}=fixture(t);
  lcd.written=1;
  host.frame=()=>{throw Error('paint failure');};
  await assert.rejects(run(),/paint failure/);
  page.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(trace,['controls','ready','close']);
});
