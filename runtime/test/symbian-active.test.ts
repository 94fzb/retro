import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {ActiveScheduler} from '../src/core/symbian/active';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const a=RAM_BASE+0x100,b=a+64,c=b+64,timer=c+64,ptr=timer+64;
const vtable=RAM_BASE+0x800,runL=vtable+64,doCancel=vtable+128;
const pending=0x80000001;

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const calls:number[]=[], cancelled:number[]=[];
  cpu.u32(vtable+12,doCancel);
  cpu.u32(vtable+16,runL);
  const hooks={run:async (_object:number)=>{}};
  const scheduler:ActiveScheduler=new ActiveScheduler(cpu,async (entry,object)=>{
    if(entry===doCancel){
      cancelled.push(object);
      await scheduler.call(886,object);
    }else{
      assert.equal(entry,runL);
      assert.equal(cpu.u32(object+8)&3,0,'RunL may issue another request');
      calls.push(object);
      await hooks.run(object);
    }
    return 0;
  });
  async function init(object:number,priority=0,kind:'timer'|'active'='active'){
    await scheduler.call(kind==='timer'?887:1091,object,priority);
    cpu.u32(object,vtable);
    if(kind==='timer')await scheduler.call(881,object);
  }
  const add=(object:number)=>scheduler.call(424,object);
  const activate=(object:number)=>scheduler.call(1090,object);
  async function complete(object:number,result=0){
    cpu.u32(ptr,object+4);
    await scheduler.call(617,ptr,result);
    assert.equal(cpu.u32(ptr),0,'User::RequestComplete consumes the status pointer');
  }
  return {scheduler,cpu,calls,cancelled,hooks,init,add,activate,complete};
}

test('deferred work yields once to a completed AO, can be cancelled, and needs no timer tick',async()=>{
  const {scheduler,calls,init,add,activate,complete,hooks}=await setup();
  await init(a);await add(a);
  const rearm=async()=>{await complete(a);await activate(a);};
  hooks.run=rearm;
  const cancel=scheduler.scheduleWork(async()=>assert.fail('cancelled job ran'));
  cancel();
  scheduler.scheduleWork(async()=>{calls.push(b);});
  await rearm();
  await scheduler.runSlice(3,0);
  assert.deepEqual(calls,[a,b,a]);
  assert.equal(scheduler.nowUs,0);
});

test('CTimer HighRes arms RTimer on a microsecond deadline and supports cancellation',async()=>{
  const {scheduler,calls,init,add}=await setup();
  await init(a,0,'timer');await add(a);
  assert.equal(await scheduler.call(2080,a,17),0);
  await scheduler.runSlice(10,16);
  assert.deepEqual(calls,[]);
  await scheduler.runSlice(10,1);
  assert.deepEqual(calls,[a]);
  assert.equal(scheduler.takeRequest(a+4),false,'RunL consumed the timer signal');
  await scheduler.call(2080,a,17);
  await scheduler.call(1088,a);
  await scheduler.runSlice(10,17);
  assert.deepEqual(calls,[a]);
  assert.equal(scheduler.takeRequest(a+4),false,'CActive::Cancel consumed the cancellation signal');
});

test('CActive dispatches by signed priority then registration order and tracks IsAdded',async()=>{
  const {scheduler,cpu,calls,init,add,activate,complete}=await setup();
  await init(a,-100);await init(b,10);await init(c,10);
  assert.equal(cpu.u32(a+12),0);
  for(const object of [c,a,b]){
    await add(object);
    assert.notEqual(cpu.u32(object+12),0);
    await complete(object);
    await activate(object);
  }
  await assert.rejects(add(a),/注册/);
  await assert.rejects(activate(a),/状态/);
  await assert.rejects(scheduler.call(1086,a,20),/优先级/);
  assert.deepEqual(await scheduler.runSlice(),{state:'idle',callbacks:3,nowUs:0});
  assert.deepEqual(calls,[c,b,a]);
  await scheduler.call(1086,a,20);
  assert.equal(cpu.u32(a+20),20);
  await scheduler.call(1087,c);
  assert.equal(cpu.u32(c+12),0);
  await assert.rejects(activate(c),/状态/);
  await add(c);
  for(const object of [b,c,a]){
    await activate(object);
    await complete(object);
  }
  await scheduler.runSlice();
  assert.deepEqual(calls.slice(3),[a,b,c]);
});

test('a worker may adopt a constructed or dequeued CActive but never an active or registered one',async()=>{
  const {cpu,scheduler,calls,init,add,activate}=await setup();
  const workerCalls:number[]=[];
  const worker=new ActiveScheduler(cpu,async(entry,object)=>{
    assert.equal(entry,runL);
    workerCalls.push(object);return 0;
  });
  await init(a,8);
  await init(b,20);
  assert.equal(worker.adopt(c,scheduler),false);
  await add(a);
  assert.equal(worker.adopt(a,scheduler),false);
  await scheduler.call(1087,a);
  cpu.u32(a+8,1);
  assert.equal(worker.adopt(a,scheduler),false);
  cpu.u32(a+8,0);
  cpu.u32(a+4,-18);
  for(const object of [a,b]){
    assert.equal(worker.adopt(object,scheduler),true);
    await worker.call(424,object);
    await worker.call(1090,object);
    await assert.rejects(add(object),/注册/);
    assert.equal(scheduler.adopt(object,worker),false);
  }
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.equal((await worker.runSlice()).callbacks,2);
  assert.deepEqual(workerCalls,[b,a]);
  assert.equal(cpu.u32(a+4)|0,-18);
  await worker.call(1087,a);
  assert.equal(scheduler.adopt(a,worker),true);
  await add(a);
  await activate(a);
  await scheduler.runSlice();
  assert.deepEqual(calls,[a]);
  await worker.call(1094,b);
  assert.equal(scheduler.adopt(b,worker),false);
  assert.equal(cpu.u32(b+12),0);
});

test('pending and external completions survive empty polls and can complete before SetActive',async()=>{
  const {scheduler,cpu,calls,init,add,activate,complete}=await setup();
  await init(a);await add(a);
  cpu.u32(a+4,pending);cpu.u32(a+8,2);
  await activate(a);
  assert.deepEqual(await scheduler.runSlice(1,40),{state:'idle',callbacks:0,nowUs:40});
  await assert.rejects(scheduler.pump(),/等待外部事件/);
  assert.equal(cpu.u32(a+8),3);
  await complete(a,-7);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.equal(cpu.u32(a+4)|0,-7);
  await complete(a,5);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  await activate(a);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.deepEqual(calls,[a,a]);
});

test('RTimer deadlines are relative to the virtual clock and simultaneous completions compete by priority',async()=>{
  const {scheduler,cpu,calls,init,add,complete,activate}=await setup();
  for(const [object,priority] of [[a,1],[b,2],[c,-1]]){
    await init(object,priority,'timer');
    await add(object);
  }
  await scheduler.call(885,a,120);
  await scheduler.call(885,b,120);
  await scheduler.call(885,c,20);
  assert.equal(cpu.u32(b+4),pending);
  assert.deepEqual(await scheduler.runSlice(4,19),{state:'timer',callbacks:0,nowUs:19,nextDueUs:20});
  assert.deepEqual(await scheduler.runSlice(4,1),{state:'timer',callbacks:1,nowUs:20,nextDueUs:120});
  assert.deepEqual(calls,[c]);
  assert.equal(cpu.u32(c+4),0);
  await scheduler.call(885,c,100);
  assert.deepEqual(await scheduler.runSlice(),{state:'idle',callbacks:3,nowUs:120});
  assert.deepEqual(calls,[c,b,a,c]);
  await activate(c);await complete(c);
  await scheduler.call(885,b,0);
  await scheduler.runSlice(4,0);
  assert.deepEqual(calls.slice(-2),[b,c]);
});

test('CActive cancel suppresses RunL, RTimer cancel delivers KErrCancel, destruction releases handles',async()=>{
  const {scheduler,cpu,calls,cancelled,init,add}=await setup();
  await init(a,0,'timer');await add(a);
  await scheduler.call(885,a,100);
  await scheduler.call(1088,a);
  await scheduler.call(1088,a);
  assert.deepEqual(cancelled,[a]);
  assert.equal(cpu.u32(a+4)|0,-3);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  await scheduler.call(885,a,200);
  await scheduler.call(929,a+28);
  assert.equal(cpu.u32(a+4)|0,-3);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  await scheduler.call(885,a,100);
  const handle=cpu.u32(a+28);
  await scheduler.call(890,a);
  assert.equal(cpu.u32(a+12),0);
  assert.equal(cpu.u32(a+28),0);
  assert.equal(scheduler.close(handle),false);
  assert.deepEqual(await scheduler.runSlice(),{state:'idle',callbacks:0,nowUs:0});
  assert.deepEqual(calls,[a]);
});

test('RTimer::Inactivity subtracts existing inactivity and restarts on input, leaving normal timers alone',async()=>{
  const {scheduler,cpu}=await setup();
  const activity={sequence:0,elapsedUs:()=>250000};
  await scheduler.call(925,timer);await scheduler.call(925,timer+4);
  await scheduler.call(924,timer,a,1,activity);
  await scheduler.call(928,timer+4,b,800000);
  assert.equal((await scheduler.runSlice(4,500000)).nextDueUs,750000);
  activity.sequence++;
  activity.elapsedUs=()=>0;
  assert.equal((await scheduler.runSlice(4,300000)).nextDueUs,1500000);
  assert.equal(cpu.u32(a),pending);
  assert.equal(cpu.u32(b),0);
  await scheduler.runSlice(4,700000);
  assert.equal(cpu.u32(a),0);
  assert.equal(cpu.u32(a+4)&2,0);
});

test('missed and zero inactivity deadlines wait for activity, cancel and close disarm pending requests',async()=>{
  const {scheduler,cpu,calls,init,add}=await setup();
  const activity={sequence:0,elapsedUs:()=>2000000};
  await init(a,0,'timer');await add(a);
  await scheduler.call(882,a,1,0,activity);
  await scheduler.call(925,timer);
  await scheduler.call(924,timer,b,0,activity);
  assert.equal((await scheduler.runSlice()).state,'idle');
  assert.equal(cpu.u32(b),pending);
  activity.sequence++;
  activity.elapsedUs=()=>0;
  await scheduler.runSlice(4,0);
  assert.equal(cpu.u32(b),0);
  assert.equal(cpu.u32(a+4),pending);
  await scheduler.runSlice(4,1000000);
  assert.deepEqual(calls,[a]);
  await scheduler.call(882,a,0,0,activity);
  await scheduler.call(1088,a);
  assert.equal(cpu.u32(a+4)|0,-3);
  await scheduler.call(924,timer,b,0,activity);
  assert.equal(scheduler.close(cpu.u32(timer)),true);
  activity.sequence++;
  await scheduler.runSlice();
  assert.equal(cpu.u32(b)|0,-3);
  assert.deepEqual(calls,[a]);
});

test('invalid timer seconds complete with Symbian errors, and a missed deadline cannot double-arm',async()=>{
  const {scheduler,cpu}=await setup();
  await scheduler.call(925,timer);
  for(const [seconds,error] of [[-1,-6],[0x7fffffff,-9]]){
    await scheduler.call(924,timer,a,seconds);
    assert.equal(cpu.u32(a)|0,error);
    assert.equal(cpu.u32(a+4)&2,0);
  }
  await scheduler.call(924,timer,a,0);
  await assert.rejects(scheduler.call(924,timer,b,0),/重复/);
  await scheduler.call(929,timer);
  await scheduler.call(928,timer,a,100);
  await scheduler.runSlice(4,100);
  assert.equal(cpu.u32(a),0);
});

test('timers reject invalid or conflicting requests before mutating guest memory',async()=>{
  const {scheduler,cpu}=await setup();
  await scheduler.call(925,timer);await scheduler.call(925,timer+4);
  await assert.rejects(scheduler.call(928,timer,a,0xffffffff),/延迟/);
  await assert.rejects(scheduler.call(928,timer,RAM_BASE+cpu.size-4,1),/越界/);
  assert.equal(cpu.u32(RAM_BASE+cpu.size-4),0);
  await scheduler.call(928,timer,a,20);
  await assert.rejects(scheduler.call(928,timer,b,0),/重复/);
  await assert.rejects(scheduler.call(928,timer+4,a,0),/重复/);
  assert.equal(cpu.u32(a),pending);
  assert.equal(cpu.u32(b),0);
  assert.equal(scheduler.close(cpu.u32(timer)),true);
  assert.equal(cpu.u32(a)|0,-3);
  await assert.rejects(scheduler.call(929,timer),/句柄/);
  await scheduler.call(930,timer+4,a,10);
  assert.deepEqual(await scheduler.runSlice(),{state:'idle',callbacks:0,nowUs:10});
  assert.equal(cpu.u32(a),0);
});

test('callback budgets count RunL, not timer advancement, and retain a suspended rearm',async()=>{
  const {scheduler,cpu,calls,hooks,init,add}=await setup();
  await init(a,0,'timer');await add(a);
  hooks.run=async object=>{await scheduler.call(885,object,1);};
  await scheduler.call(885,a,1);
  assert.deepEqual(await scheduler.runSlice(3),{state:'budget',callbacks:3,nowUs:3,nextDueUs:4});
  assert.equal(cpu.u32(a+4),pending);
  await assert.rejects(scheduler.pump(),/超过启动预算/);
  assert.equal(calls.length,259);
  hooks.run=async ()=>{await scheduler.call(425);};
  assert.equal(await scheduler.call(426),0);
  assert.equal(calls.length,260);
  assert.deepEqual(await scheduler.runSlice(),{state:'idle',callbacks:0,nowUs:260});
});

test('a slow frame can yield between animation callbacks without losing the next timer or event',async()=>{
  const {scheduler,calls,hooks,init,add}=await setup();
  await init(a,0,'timer');await add(a);
  hooks.run=async()=>{
    if(calls.length<4)await scheduler.call(885,a,10000);
  };
  await scheduler.call(885,a,10000);
  let events=0;
  scheduler.schedule(30000,async()=>{events++;});
  const slice=await scheduler.runSlice(8,100000,()=>calls.length>=2);
  assert.deepEqual(slice,{state:'budget',callbacks:2,nowUs:30000,nextDueUs:30000});
  assert.equal(events,0);
  assert.deepEqual(calls,[a,a]);
  assert.deepEqual(await scheduler.runSlice(8,10000),{state:'idle',callbacks:3,nowUs:40000});
  assert.equal(events,1);
  assert.deepEqual(calls,[a,a,a,a]);
});

test('a continuously ready idle callback cannot starve a timer on the host clock',async()=>{
  const {scheduler,calls,hooks,init,add,activate}=await setup();
  await init(a,-100);await add(a);await activate(a);
  await init(b,20,'timer');await add(b);await scheduler.call(885,b,30);
  hooks.run=async object=>{if(object===a)await activate(a);};
  assert.deepEqual(await scheduler.runSlice(2,20),{state:'budget',callbacks:2,nowUs:20,nextDueUs:30});
  assert.deepEqual(await scheduler.runSlice(2,20),{state:'budget',callbacks:2,nowUs:30});
  await scheduler.runSlice(1,0);
  assert.deepEqual(calls,[a,a,a,a,b]);
});

test('scheduler Stop returns after the current callback and rejects nested pumps even while stopping',async()=>{
  const {scheduler,calls,hooks,init,add,activate,complete}=await setup();
  for(const object of [a,b]){
    await init(object);await add(object);await complete(object);await activate(object);
  }
  hooks.run=async object=>{
    if(object===a){
      await scheduler.call(425);
      await assert.rejects(scheduler.runSlice(),/嵌套/);
    }
  };
  assert.deepEqual(await scheduler.runSlice(),{state:'stopped',callbacks:1,nowUs:0});
  assert.deepEqual(calls,[a]);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.deepEqual(calls,[a,b]);
  for(const budget of [-1,0,257,NaN])await assert.rejects(scheduler.runSlice(budget),/预算/);
  for(const advance of [-1,0.5,Infinity])await assert.rejects(scheduler.runSlice(1,advance),/时间/);
  assert.equal(await scheduler.call(0),undefined);
});

test('a nested CActiveScheduler::Start stops its own loop and resumes the outer RunL',async()=>{
  const {scheduler}=await setup();
  const seen:string[]=[];
  await scheduler.call(508,a);
  scheduler.schedule(0,async()=>{
    seen.push('outer');
    scheduler.schedule(0,async()=>{
      assert.equal(await scheduler.call(507,b),undefined);
      assert.equal(await scheduler.call(507,0),undefined);
      seen.push('inner');
      await scheduler.call(425);
    });
    assert.equal(await scheduler.call(426),0);
    assert.equal(scheduler.stopping,false);
    assert.equal(await scheduler.call(1597,a),1);
    seen.push('resumed');
    await scheduler.call(507,a);
  });
  assert.equal(await scheduler.call(505,a),0);
  assert.deepEqual(seen,['outer','inner','resumed']);
});

test('CActiveSchedulerWait copies AsyncStop callbacks and invokes them after nested loops unwind',async()=>{
  const {scheduler,cpu,hooks,calls}=await setup();
  const order:string[]=[];
  await scheduler.call(508,a);
  hooks.run=async()=>{
    assert.equal(scheduler.stopping,false);
    assert.equal(cpu.u32(a+4),0);
    order.push('callback');
    assert.equal(await scheduler.call(511,a),a);
  };
  scheduler.schedule(0,async()=>{
    scheduler.schedule(0,async()=>{
      cpu.u32(ptr,runL);cpu.u32(ptr+4,b);
      assert.equal(await scheduler.call(506,a,ptr),0);
      assert.equal(cpu.u32(a+4),0);
      assert.equal(await scheduler.call(506,a,ptr),undefined);
      assert.equal(scheduler.stopping,false);
      cpu.fill(ptr,0,8);
      await scheduler.call(425);
    });
    await scheduler.call(426);
    assert.equal(scheduler.stopping,true);
    order.push('inner returned');
  });
  assert.equal(await scheduler.call(505,a),0);
  order.push('outer returned');
  assert.deepEqual(calls,[b]);
  assert.deepEqual(order,['inner returned','callback','outer returned']);
});

test('deleting a running wait stops it without writing into freed storage on return',async()=>{
  const {scheduler,cpu}=await setup();
  await scheduler.call(508,a);
  scheduler.schedule(0,async()=>{
    assert.equal(await scheduler.call(511,a),a);
    assert.equal(cpu.u32(a+4),0);
    cpu.u32(a+4,0xfeed);
  });
  assert.equal(await scheduler.call(505,a),0);
  assert.equal(cpu.u32(a+4),0xfeed);
  assert.equal(await scheduler.call(511,a),undefined);
});

test('anonymous scheduler loops share the sample limit, cap recursion and unwind on failure',async()=>{
  const {scheduler}=await setup();
  const enter=():Promise<number>=>scheduler.startLoop(enter);
  await assert.rejects(enter(),/等待循环/);
  scheduler.schedule(0,async()=>{await scheduler.call(426);});
  let count=0;
  for(let i=0;i<8;i++)scheduler.schedule(i+1,async()=>{count++;});
  await assert.rejects(scheduler.sample(5),/已完成启动采样/);
  assert.equal(count,4);
  assert.equal((await scheduler.runSlice()).callbacks,4);
});

test('CActiveSchedulerWait exposes IsStarted, rejects self-recursion and honors AsyncStop from RunL',async()=>{
  const {scheduler,cpu,hooks,calls,init,add}=await setup();
  assert.equal(await scheduler.call(508,a),a);
  assert.equal(cpu.u32(a+4),0);
  await init(b,0,'timer');await add(b);
  await scheduler.call(885,b,12);
  hooks.run=async()=>{
    assert.notEqual(cpu.u32(a+4),0);
    assert.equal(await scheduler.call(1597,a),1);
    await assert.rejects(scheduler.call(505,a),/等待循环/);
    assert.equal(await scheduler.call(507,a),0);
    assert.equal(cpu.u32(a+4),0,'AsyncStop clears iLoop before RunL returns');
  };
  assert.equal(await scheduler.call(505,a),0);
  assert.deepEqual(calls,[b]);
  assert.equal(cpu.u32(a+4),0);
  assert.equal(scheduler.nowUs,12);
  assert.equal(await scheduler.call(511,a),a);
});

test('launch sampling shares its callback limit with nested scheduler waits',async()=>{
  const {scheduler,cpu}=await setup();
  await scheduler.call(508,a);
  let ticks=0;
  scheduler.schedule(0,async()=>{await scheduler.call(505,a);});
  for(let i=1;i<=30;i++)scheduler.schedule(i,async()=>{ticks++;});
  await assert.rejects(scheduler.sample(24),/已完成启动采样/);
  assert.equal(ticks,23);
  assert.equal(cpu.u32(a+4),0);
  assert.equal((await scheduler.runSlice()).callbacks,7);
});

test('main-thread User::After spends elapsed time once and queues due work without re-entry',async()=>{
  const {scheduler,cpu}=await setup();
  const order:string[]=[];
  let frames=0;
  const frame=async()=>{frames++;return 12000;};
  await scheduler.call(925,timer);
  await scheduler.call(928,timer,ptr,9500);
  scheduler.schedule(1000,async()=>{
    assert.equal(await scheduler.after(5000,frame),0);
    assert.equal(scheduler.nowUs,6000);
    assert.equal(frames,0);
    assert.equal(cpu.u32(ptr),pending);
    assert.equal(await scheduler.after(5000,frame),0);
    assert.equal(scheduler.nowUs,11000);
    assert.equal(frames,1);
    assert.equal(cpu.u32(ptr),0);
    order.push('return');
  });
  scheduler.schedule(2000,async()=>{order.push('due');});
  const slice=await scheduler.runSlice(3,10000);
  assert.deepEqual(order,['return','due']);
  assert.equal(slice.nowUs,22000);
  assert.equal(slice.state,'idle');
  assert.equal(await scheduler.after(-1,frame),undefined);
  assert.equal(await scheduler.after(0,frame),0);
  assert.equal(frames,1);
  await assert.rejects(scheduler.after(100,async()=>0),/未推进/);
});

test('sampled User::After advances virtual time without waiting or resetting the callback budget',async()=>{
  const {scheduler}=await setup();
  scheduler.schedule(0,async()=>{await scheduler.after(5000);});
  scheduler.schedule(1,async()=>{});
  assert.deepEqual(await scheduler.sample(1),{state:'budget',callbacks:1,nowUs:5000,nextDueUs:1});
  assert.equal((await scheduler.runSlice(1,0)).nowUs,5000);
});

test('the launch probe reaches past a timed splash while leaving later callbacks pending',async()=>{
  const {scheduler}=await setup();
  let ticks=0;
  for(let i=1;i<=56;i++)scheduler.schedule(i*100000,async()=>{ticks++;});
  const slice=await scheduler.sample(48);
  assert.equal(slice.state,'budget');
  assert.equal(ticks,48);
  assert.equal(slice.nowUs,4800000);
  assert.equal((await scheduler.runSlice()).callbacks,8);
});

test('a live scheduler wait yields across frames and accepts AsyncStop from input',async()=>{
  const {scheduler,cpu}=await setup();
  await scheduler.call(508,a);
  let dispatched=0;
  scheduler.schedule(200,async()=>{dispatched++;});
  await scheduler.startWait(a,async()=>{
    assert.equal(cpu.u32(a+4),a);
    for(let tick=0;tick<5;tick++)await scheduler.runSlice(8,10);
    assert.equal(dispatched,0);
    assert.equal(await scheduler.call(507,a),0);
    assert.equal(scheduler.stopping,true);
    return 0;
  });
  assert.equal(scheduler.stopping,false);
  assert.equal(cpu.u32(a+4),0);
  await scheduler.runSlice(8,150);
  assert.equal(dispatched,1);
});

test('AsyncStop exits the inner wait and returns control to the still active outer loop',async()=>{
  const {scheduler,cpu}=await setup();
  await scheduler.call(509,a);await scheduler.call(509,b);
  const times:number[]=[];
  scheduler.schedule(2,async()=>{
    scheduler.schedule(3,async()=>{
      assert.equal(await scheduler.call(1597,a),0);
      assert.equal(await scheduler.call(1597,b),1);
      await scheduler.call(507,b);
    });
    assert.equal(await scheduler.call(505,b),0);
    times.push(scheduler.nowUs);
    assert.equal(cpu.u32(b+4),0);
    assert.notEqual(cpu.u32(a+4),0);
    assert.equal(await scheduler.call(1597,a),1);
  });
  scheduler.schedule(7,async()=>{
    times.push(scheduler.nowUs);
    await scheduler.call(507,a);
  });
  assert.equal(await scheduler.call(505,a),0);
  assert.deepEqual(times,[5,7]);
  assert.equal(cpu.u32(a+4),0);
});

test('a nested wait advancing past the outer slice deadline cannot rewind time on budget yield',async()=>{
  const {scheduler}=await setup();
  await scheduler.call(508,a);
  const times:number[]=[];
  scheduler.schedule(1,async()=>{
    scheduler.schedule(99,async()=>{await scheduler.call(507,a);});
    await scheduler.call(505,a);
    times.push(scheduler.nowUs);
    scheduler.schedule(0,async()=>{times.push(scheduler.nowUs);});
  });
  const slice=await scheduler.runSlice(1,5);
  assert.equal(slice.state,'budget');
  assert.equal(slice.nowUs,100);
  assert.deepEqual(await scheduler.runSlice(1,0),{state:'idle',callbacks:1,nowUs:100});
  assert.deepEqual(times,[100,100]);
});
