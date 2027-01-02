import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {GuestMutex,GuestThread,ThreadHandles} from '../src/core/symbian/thread';
import {bindRequests,pending,setRequestStatus} from '../src/core/symbian/request-status';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const entry=RAM_BASE+0x201,argument=RAM_BASE+0x300;
const timeout={timeout:2000};

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  cpu.reg(16,0x60000030);
  function thread(id:number,invoke:(address:number,...args:number[])=>Promise<number>){
    const base=RAM_BASE+id*0x10000;
    const heap=new Heap(cpu,base,base+0x8000);
    return new GuestThread(cpu,id,heap,base+0x8000,base+0x10000,invoke,n=>heap.alloc(n),()=>0,entry,argument);
  }
  const parent=thread(1,async()=>0);
  function registers(){
    return Array.from({length:17},(_,i)=>cpu.reg(i));
  }
  async function transfer(child:GuestThread){
    parent.save();
    child.restore();
    try{await child.run();}
    finally{child.save();parent.restore();}
  }
  return {cpu,parent,thread,registers,transfer};
}

test('RThread::Open creates independently owned references and resolves only valid thread IDs',async()=>{
  const {parent,thread}=await setup();
  const pseudo=0xffff8001,child=thread(2,async()=>0);
  let active=parent,next=1;
  const handles=new ThreadHandles(parent,()=>active,()=>next++);
  handles.add(next++,child,0);
  assert.equal(handles.get(pseudo),parent);
  assert.equal(handles.get(pseudo).exitType,3);
  assert.equal(handles.open(pseudo,0,0,0),-1);
  assert.equal(handles.open(pseudo,1,1,0),-1);
  assert.equal(handles.open(pseudo,3,0,0),-1);
  assert.equal(handles.open(pseudo,2,0,2),-6);
  const first=handles.open(pseudo,1,0,0),second=handles.open(pseudo,1,0,0);
  assert.notEqual(first,second);
  assert.equal(handles.open(first,2,0,0),-14);
  assert.equal(handles.close(first),true);
  assert.equal(handles.close(first),false);
  assert.throws(()=>handles.get(first),/句柄无效/);
  assert.equal(handles.get(second),parent);
  const local=handles.open(0,2,0,1);
  assert.equal(handles.get(local),child);
  active=child;
  assert.equal(handles.get(pseudo),child);
  assert.equal(handles.get(second),parent);
  assert.throws(()=>handles.get(local),/句柄无效/);
  assert.throws(()=>handles.close(local),/句柄无效/);
  const temporary=handles.open(pseudo,1,0,1);
  await child.run();
  handles.closeOwned();
  active=parent;
  assert.throws(()=>handles.get(temporary),/句柄无效/);
  assert.equal(handles.open(pseudo,2,0,0),-1);
  assert.equal(handles.get(local).exited,true);
  assert.equal(handles.get(local).exitType,0);
  assert.equal(handles.close(local),true);
  assert.equal(handles.close(pseudo),true);
  assert.equal(handles.get(pseudo),parent);
});

test('a worker woken by RequestComplete cannot enter a recursively held mutex before the final signal',timeout,async()=>{
  const {parent,thread,transfer}=await setup(),mutex=new GuestMutex();
  let acquired=false;
  const child:GuestThread=thread(2,async()=>{
    await mutex.wait(child);
    mutex.acquire(child);
    acquired=true;
    assert.equal(mutex.owner,child.id);
    mutex.release(child);
    return 0;
  });
  mutex.acquire(parent);mutex.acquire(parent);
  await transfer(child);
  assert.equal(acquired,false);
  assert.throws(()=>mutex.release(child),/未持有/);
  assert.equal(mutex.release(parent),undefined);
  await transfer(child); // unrelated wake does not release Wait
  assert.equal(acquired,false);
  const next=mutex.release(parent);
  assert.equal(next,child);
  await transfer(next!);
  assert.equal(acquired,true);
  assert.equal(mutex.owner,0);
  assert.equal(mutex.depth,0);
});

test('worker waits preserve the blocked service until a matching status is completed',timeout,async()=>{
  const {cpu,parent,thread,transfer}=await setup();
  const one=argument,two=one+8,other=two+8,pointer=other+8;
  for(const request of [one,two,other]){
    cpu.u32(request,0x80000001);cpu.u32(request+4,3);
  }
  assert.equal(await parent.waitForRequest(one),false);
  let calls=0;
  const child:GuestThread=thread(2,async()=>{
    assert.equal(await child.waitForRequest(one,two),true);
    calls++;
    assert.equal(cpu.u32(two),7);
    assert.equal(await child.waitForRequest(one),true);
    calls++;
    return 0;
  });
  await transfer(child);
  await transfer(child);
  assert.equal(calls,0);
  for(const [status,expected] of [[other,0],[two,1],[one,2]]){
    cpu.u32(pointer,status);
    await child.scheduler.call(617,pointer,7);
    await transfer(child);
    assert.equal(calls,expected);
    assert.equal(cpu.u32(status+4),1);
  }
  assert.equal(child.exited,true);
  assert.equal(child.scheduler.takeRequest(other),true,'unrelated completion was reposted');
  assert.equal(child.scheduler.takeRequest(other),false);
});

test('a zero-initialised TRequestStatus is not a signal, even after Resume or a different thread completing',timeout,async()=>{
  const {cpu,parent,thread,transfer}=await setup();
  const status=argument,pointer=status+16;
  cpu.fill(status,0,16);
  let done=false;
  const child:GuestThread=thread(2,async()=>{
    assert.equal(await child.waitForRequest(status),true);
    done=true;
    return 0;
  });
  await transfer(child);
  assert.equal(done,false);
  cpu.u32(pointer,status+8);
  await parent.scheduler.call(617,pointer,0);
  await transfer(child);
  assert.equal(done,false);
  cpu.u32(pointer,status);
  await child.scheduler.call(617,pointer,0);
  await transfer(child);
  assert.equal(done,true);
  assert.equal(parent.scheduler.takeRequest(status+8),true);
  assert.equal(child.scheduler.takeRequest(status),false);
});

test('request providers signal only the issuing thread, including pre-completion and logon',async()=>{
  const {cpu,parent,thread}=await setup();
  const child=thread(2,async()=>0),status=argument;
  let current=parent;
  bindRequests(cpu,()=>current.scheduler.signals);
  cpu.u32(status+4,1);
  setRequestStatus(cpu,status,pending);
  assert.equal(cpu.u32(status+4),3);
  child.logon(status+8);
  current=child;
  setRequestStatus(cpu,status,-3);
  child.completeExit(7);
  assert.equal(cpu.u32(status+4),1);
  assert.equal(cpu.u32(status+8),7);
  assert.equal(child.scheduler.takeRequest(status),false);
  assert.equal(parent.scheduler.takeRequest(status),true);
  assert.equal(parent.scheduler.takeRequest(status+8),true);
  assert.equal(parent.scheduler.takeRequest(status),false);
  current=parent;
  setRequestStatus(cpu,status,0);
  assert.equal(parent.scheduler.takeRequest(status),true);
});

test('a pre-completed request cannot implicitly launch a suspended thread',timeout,async()=>{
  const {cpu,parent,thread,transfer}=await setup();
  let called=false;
  const child:GuestThread=thread(2,async()=>{
    assert.equal(await child.waitForRequest(argument),true);
    called=true;
    return 0;
  });
  const handles=new ThreadHandles(parent,()=>parent,()=>1);
  cpu.u32(argument+8,argument);
  await child.scheduler.call(617,argument+8,7);
  await handles.wake(child,async()=>assert.fail('implicit launch'));
  assert.equal(called,false);
  await transfer(child);
  assert.equal(called,true);
});

test('a synchronous two-request timer wait advances only to the first selected deadline',timeout,async()=>{
  const {cpu,parent}=await setup();
  const handles=new ThreadHandles(parent,()=>parent,()=>1);
  const {scheduler}=parent;
  let unrelated=false;
  scheduler.schedule(1,async()=>{unrelated=true;});
  const a=argument,b=a+8,c=b+8;
  for(const [status,delay] of [[a,30],[b,20],[c,10]]){
    await scheduler.call(925,status+100);
    await scheduler.call(928,status+100,status,delay);
  }
  assert.equal(await handles.waitForRequest(a,b,async()=>0),true);
  assert.equal(unrelated,false,'must not re-enter guest callbacks');
  assert.equal(scheduler.nowUs,20);
  assert.equal(cpu.u32(a),pending);
  assert.equal(cpu.u32(b),0);
  assert.equal(scheduler.takeRequest(c),true);
  assert.equal(scheduler.takeRequest(b),false);
  assert.equal(await handles.waitForRequest(a,undefined,async()=>0),true);
  assert.equal(scheduler.nowUs,30);
  assert.equal(await handles.waitForRequest(a,undefined,async()=>0),false);
});

test('worker timer waits are woken by the main clock, not by bare Resume',timeout,async()=>{
  const {cpu,parent,thread,transfer}=await setup();
  let done=false;
  const resume=async()=>{await transfer(child);return 0;};
  const child:GuestThread=thread(2,async()=>{
    await child.scheduler.call(925,argument);
    await child.scheduler.call(928,argument,argument+4,25);
    assert.equal(await child.waitForRequest(argument+4,undefined,parent.scheduler,resume),true);
    done=true;return 0;
  });
  await transfer(child);
  await parent.scheduler.runSlice(4,12);
  await transfer(child);
  assert.equal(cpu.u32(argument+4),pending);
  await parent.scheduler.runSlice(4,12);
  assert.equal(done,false);
  await parent.scheduler.runSlice(4,1);
  assert.equal(done,true);
  assert.equal(child.scheduler.nowUs,25);
  assert.equal(parent.scheduler.takeRequest(argument+4),false);
});

test('Logon waits let only the observed worker finish without re-entering the main scheduler',timeout,async()=>{
  const {cpu,parent,thread,transfer}=await setup();
  let current=parent;
  const handles=new ThreadHandles(parent,()=>current,()=>1);
  bindRequests(cpu,()=>current.scheduler.signals);
  async function resume(worker:GuestThread){
    current=worker;
    try{await transfer(worker);}finally{current=parent;}
    return 0;
  }
  const target=thread(2,async()=>{
    await handles.after(10000,resume);
    return 7;
  });
  const other=thread(3,async()=>{
    await handles.after(2000,resume);
    return 0;
  });
  let callback=false;
  parent.scheduler.schedule(1000,async()=>{callback=true;});
  parent.scheduler.schedule(0,async()=>{
    await resume(target);
    await resume(other);
    await parent.scheduler.after(5000);
    target.logon(argument);
    assert.equal(await handles.waitForRequest(argument,undefined,resume),true);
    assert.equal(cpu.u32(argument),7);
    assert.equal(parent.scheduler.nowUs,10000);
    assert.equal(callback,false);
    assert.equal(other.exited,false);
    assert.equal(parent.scheduler.takeRequest(argument),false);
  });
  await parent.scheduler.runSlice(8,20000);
  assert.equal(callback,true);
  assert.equal(other.exited,true);
});

test('a synchronous worker join shares the launch probe budget',timeout,async()=>{
  const {parent,thread}=await setup();
  const child=thread(2,async()=>0);
  child.logon(argument);
  const clock=parent.scheduler;
  let count=0;
  const spin=async()=>{count++;clock.schedule(0,spin,child.watchedBy);};
  clock.schedule(0,async()=>{
    clock.schedule(0,spin,child.watchedBy);
    await clock.waitForRequest(argument);
  });
  await assert.rejects(clock.sample(4),/等待回调超过预算/);
  assert.equal(count,3);
});

test('RThread aliases are bounded independently from the child thread limit',async()=>{
  const {parent}=await setup();
  let next=1;
  const handles=new ThreadHandles(parent,()=>parent,()=>next++);
  for(let i=1;i<=64;i++)assert.equal(handles.open(0,1,0,0),i);
  assert.equal(handles.open(0,1,0,0),-4);
  assert.equal(handles.close(42),true);
  assert.equal(handles.canCreate,true);
  assert.equal(handles.open(0,1,0,0),65);
});

test('RThread resumes one invocation twice, preserving ARM registers, flags and separate stacks',timeout,async()=>{
  const {cpu,parent,thread,registers,transfer}=await setup();
  let launches=0;
  const child:GuestThread=thread(2,async(address,...args)=>{
    launches++;
    assert.equal(address,entry);
    assert.deepEqual(args,[argument]);
    assert.deepEqual(registers(),[...Array(13).fill(0),child.stackTop,0,0,0x60000010]);
    for(let turn=1;turn<=2;turn++){
      for(let i=0;i<=12;i++)cpu.reg(i,0x80000000+turn*16+i);
      cpu.reg(13,child.stackTop-turn*8);
      cpu.reg(14,entry+0x20);
      cpu.reg(16,0x90000010);
      cpu.branch(turn===1?entry:entry+3);
      cpu.u32(cpu.reg(13),turn);
      const saved=registers();
      cpu.u32(argument,turn);
      await child.suspend();
      assert.deepEqual(registers(),saved);
      assert.equal(cpu.u32(cpu.reg(13)),turn);
      assert.equal(cpu.u32(argument),turn+10,'shared guest memory survives the switch');
    }
    return 0;
  });
  for(let turn=1;turn<=3;turn++){
    for(let i=0;i<=12;i++)cpu.reg(i,turn*16+i);
    cpu.reg(13,parent.stackTop-8);
    cpu.reg(14,entry+0x40);
    cpu.reg(15,entry+7);
    cpu.reg(16,0x20000030);
    cpu.u32(cpu.reg(13),0xaabbccdd);
    const saved=registers();
    await transfer(child);
    assert.deepEqual(registers(),saved);
    assert.equal(cpu.u32(cpu.reg(13)),0xaabbccdd);
    assert.equal(launches,1);
    assert.equal(child.exited,turn===3);
    if(turn<3){
      assert.equal(cpu.u32(argument),turn);
      cpu.u32(argument,turn+10);
    }
  }
  await assert.rejects(child.run(),/状态无效/);
  assert.throws(()=>child.suspend(),/无法挂起/);
});

test('RThread keeps thread-local data, cleanup and active-object queues independent',timeout,async()=>{
  const {parent,thread,transfer}=await setup();
  parent.tls.set(7,123);
  const child:GuestThread=thread(2,async()=>{
    assert.equal(child.tls.has(7),false);
    child.tls.set(7,456);
    child.cleanup.push({ptr:child.heap.alloc(8)});
    child.marks.push({depth:1,handler:entry});
    child.completions.push(async()=>-1);
    await child.suspend();
    assert.equal(child.tls.get(7),456);
    assert.equal(child.cleanup.length,1);
    assert.equal(child.marks[0].handler,entry);
    return child.completions.shift()!();
  });
  await transfer(child);
  assert.notEqual(child.scheduler,parent.scheduler);
  assert.notEqual(child.callbacks,parent.callbacks);
  assert.equal(parent.heap.allocations.size,0);
  assert.equal(parent.tls.get(7),123);
  assert.deepEqual(parent.cleanup,[]);
  assert.deepEqual(parent.marks,[]);
  assert.deepEqual(parent.completions,[]);
  await transfer(child);
  assert.equal(child.exited,true);
});

const status=RAM_BASE+0x400,second=status+8;

test('last close reclaims only unstarted stacks and detached live workers still count',timeout,async()=>{
  const {parent,thread}=await setup();
  let current=parent,next=100;
  const released:number[]=[];
  const handles=new ThreadHandles(parent,()=>current,()=>next++,child=>released.push(child.id));
  const worker=thread(2,async()=>{await worker.suspend();return 0;});
  handles.add(2,worker,0);
  current=worker;
  await worker.run();
  for(let id=3;id<=9;id++)handles.add(id,thread(id,async()=>0),1);
  const alias=handles.open(0,3,0,0);
  handles.close(3);
  assert.deepEqual(released,[]);
  handles.close(2);
  assert.equal(handles.canCreate,false);
  const reopened=handles.open(0,2,0,0);
  assert.equal(handles.get(reopened),worker);
  handles.close(alias);
  assert.deepEqual(released,[3]);
  assert.equal(handles.open(0,3,0,0),-1);
  assert.equal(handles.canCreate,true);
  await worker.run();
  handles.closeOwned();
  current=parent;
  handles.close(reopened);
  assert.deepEqual(released,[3,4,5,6,7,8,9]);
});

test('an asynchronous helper exit wakes a joined worker even while main waits on that worker',timeout,async()=>{
  const {cpu,parent,thread}=await setup();
  let current=parent;
  const handles=new ThreadHandles(parent,()=>current,()=>100,undefined,resume);
  bindRequests(cpu,()=>current.scheduler.signals);
  async function resume(child:GuestThread){
    const previous=current;
    current=child;
    try{await child.run();if(child.exited)handles.closeOwned();}
    finally{current=previous;}
    return 0;
  }
  const helper=thread(3,async()=>{
    await handles.after(25,resume);
    return 13;
  });
  const worker=thread(2,async()=>{
    handles.add(3,helper,1);
    helper.logon(second);
    await resume(helper);
    assert.equal(await handles.waitForRequest(second,undefined,resume),true);
    return cpu.u32(second)+1;
  });
  handles.add(2,worker,0);
  worker.logon(status);
  await resume(worker);
  assert.equal(cpu.u32(status),pending);
  assert.equal(await handles.waitForRequest(status,undefined,resume),true);
  assert.equal(cpu.u32(status),14);
  assert.equal(parent.scheduler.nowUs,25);
  assert.equal(worker.exited,true);
  assert.equal(helper.exited,true);
});

test('leaving a worker removes its logon and rendezvous pointers before stack reuse',async()=>{
  const {cpu,parent,thread}=await setup();
  let current=parent;
  const handles=new ThreadHandles(parent,()=>current,()=>100);
  const helper=thread(3,async()=>0);
  const worker=thread(2,async()=>{helper.logon(status);helper.rendezvous(second);return 0;});
  handles.add(2,worker,0);handles.add(3,helper,0);
  current=worker;
  await worker.run();
  handles.closeOwned();
  current=parent;
  cpu.u32(status,11);cpu.u32(second,12);
  assert.equal(helper.watchedBy(status,second),false);
  helper.completeRendezvous(4);
  await helper.run();
  assert.equal(cpu.u32(status),11);
  assert.equal(cpu.u32(second),12);
});

test('timed audio callbacks use the main clock and resume only the owning thread',timeout,async()=>{
  const {parent,thread,transfer,cpu}=await setup();
  let current=parent;
  const handles=new ThreadHandles(parent,()=>current,()=>1);
  async function resume(owner:GuestThread){
    current=owner;
    try{await transfer(owner);}finally{current=parent;}
    return 0;
  }
  const events:number[]=[];
  const child:GuestThread=thread(2,async()=>{
    cpu.reg(5,1234);
    const schedule=handles.scheduleDevice(resume);
    const cancel=schedule(10,async()=>assert.fail('cancelled callback'));
    schedule(100,async()=>{
      assert.equal(current,child);
      events.push(cpu.reg(5));
    });
    cancel();
    await child.suspend();
    await child.scheduler.runSlice(10,0);
    return 0;
  });
  await resume(child);
  await parent.scheduler.runSlice(10,99);
  assert.deepEqual(events,[]);
  assert.equal(child.exited,false);
  await parent.scheduler.runSlice(10,1);
  assert.deepEqual(events,[1234]);
  assert.equal(child.exited,true);
  assert.equal(current,parent);
});

test('worker scheduler re-arms the earliest timer after device wake and drops stale deadlines',timeout,async()=>{
  const {parent,thread,transfer,cpu}=await setup();
  let current=parent;
  const handles=new ThreadHandles(parent,()=>current,()=>1);
  const wakes:number[]=[];
  async function resume(worker:GuestThread){
    wakes.push(parent.scheduler.nowUs);
    current=worker;
    try{await transfer(worker);}finally{current=parent;}
    return 0;
  }
  const child:GuestThread=thread(2,async()=>{
    const clock=child.scheduler;
    cpu.reg(5,42);
    const cancel=clock.schedule(200,async()=>assert.fail('replaced deadline'));
    handles.scheduleDevice(resume)(40,async()=>{
      assert.equal(cpu.reg(5),42);
      cancel();
      clock.schedule(80,async()=>{
        assert.equal(current,child);
        assert.equal(clock.nowUs,120);
        await clock.call(425);
      });
    });
    return handles.runScheduler(resume);
  });
  await resume(child);
  await parent.scheduler.runSlice(10,119);
  assert.deepEqual(wakes,[0,40]);
  await parent.scheduler.runSlice(10,200);
  assert.equal(child.exited,true);
  assert.deepEqual(wakes,[0,40,120]);
});

test('User::After waits on the main clock despite Resume or RequestComplete',timeout,async()=>{
  const {parent,thread,transfer,cpu}=await setup();
  let current=parent;
  const handles=new ThreadHandles(parent,()=>current,()=>1);
  async function resume(worker:GuestThread){
    current=worker;
    try{await transfer(worker);}
    finally{current=parent;}
    return 0;
  }
  assert.equal(handles.after(1,resume),undefined);
  const wakes:number[]=[];
  const child=thread(2,async()=>{
    assert.equal(handles.after(-1,resume),undefined);
    assert.equal(handles.after(0x80000000,resume),undefined);
    cpu.reg(4,argument);
    assert.equal(await handles.after(1000000,resume),0);
    wakes.push(parent.scheduler.nowUs);
    assert.equal(cpu.reg(4),argument);
    assert.equal(cpu.u32(status),42);
    assert.equal(await handles.after(50,resume),0);
    wakes.push(parent.scheduler.nowUs);
    return 0;
  });
  await parent.scheduler.runSlice(1,100);
  await resume(child);
  await resume(child);
  cpu.u32(status,pending);
  cpu.u32(second,status);
  await child.scheduler.call(617,second,42);
  await resume(child);
  assert.equal((await parent.scheduler.runSlice(1,999999)).nextDueUs,1000100);
  assert.deepEqual(wakes,[]);
  await parent.scheduler.runSlice(1,1);
  assert.deepEqual(wakes,[1000100]);
  assert.equal(child.exited,false);
  assert.equal((await parent.scheduler.runSlice(1,50)).state,'idle');
  assert.deepEqual(wakes,[1000100,1000150]);
  assert.equal(child.exited,true);
});

test('a polling worker using ordinary User::After(1) cannot starve a 50ms UI timer',timeout,async()=>{
  const {parent,thread,transfer}=await setup();
  const events:number[]=[];
  const child=thread(2,async()=>{
    for(let i=0;i<4;i++)await handles.afterTicks(1,resume);
    return 0;
  });
  const handles=new ThreadHandles(parent,()=>child,()=>1);
  const resume=async(worker:GuestThread)=>{await transfer(worker);return 0;};
  parent.scheduler.schedule(50000,async()=>{events.push(parent.scheduler.nowUs);});
  await transfer(child);
  await parent.scheduler.runSlice(8,50000);
  assert.deepEqual(events,[50000]);
  assert.equal(child.exited,false);
  await parent.scheduler.runSlice(8,12500);
  assert.equal(child.exited,true);
});

test('zero-duration User::After yields and shares the scheduler callback budget',timeout,async()=>{
  const {parent,thread,transfer}=await setup();
  let resumed=0;
  const child=thread(2,async()=>{
    for(let i=0;i<3;i++){
      assert.equal(await handles.after(0,resume),0);
      resumed++;
    }
    return 0;
  });
  const handles=new ThreadHandles(parent,()=>child,()=>1);
  const resume=async(worker:GuestThread)=>{await transfer(worker);return 0;};
  assert.equal(handles.after(0,resume),undefined);
  await transfer(child);
  assert.equal(resumed,0);
  assert.equal((await parent.scheduler.runSlice(2,0)).state,'budget');
  assert.equal(resumed,2);
  assert.equal((await parent.scheduler.runSlice(1,0)).state,'idle');
  assert.equal(resumed,3);
  assert.equal(child.exited,true);
});

test('RThread rendezvous completes every waiter once, independently of other threads',timeout,async()=>{
  const {cpu,thread,parent}=await setup();
  const child=thread(2,async()=>0);
  child.rendezvous(status);
  child.rendezvous(second);
  parent.rendezvous(second+8);
  assert.deepEqual([cpu.u32(status),cpu.u32(second)],[pending,pending]);
  child.completeRendezvous(-18);
  child.completeRendezvous(0);
  assert.deepEqual([cpu.u32(status)|0,cpu.u32(second)|0],[-18,-18]);
  assert.equal(cpu.u32(second+8),pending);
  assert.equal(child.cancelRendezvous(status),-1);
});

test('RThread RendezvousCancel cancels only the specified request and permits reuse',timeout,async()=>{
  const {cpu,thread}=await setup();
  const child=thread(2,async()=>0);
  cpu.u32(status+4,1); // The owning active object's EActive flag survives completion.
  child.rendezvous(status);
  child.rendezvous(second);
  assert.equal(cpu.u32(status+4),3);
  assert.equal(child.cancelRendezvous(status),0);
  assert.equal(child.cancelRendezvous(status),-1);
  assert.equal(cpu.u32(status)|0,-3);
  assert.equal(cpu.u32(status+4),1);
  assert.equal(cpu.u32(second),pending);
  child.completeRendezvous(7);
  assert.equal(cpu.u32(status)|0,-3);
  assert.equal(cpu.u32(second),7);
  child.rendezvous(status);
  assert.equal(cpu.u32(status),pending);
  child.completeRendezvous(0);
  assert.equal(cpu.u32(status),0);
  assert.equal(cpu.u32(status+4),1);
});

test('RThread logon waits for exit even after rendezvous, with separate cancellation',timeout,async()=>{
  const {cpu,thread,transfer}=await setup();
  const child:GuestThread=thread(2,async()=>{
    child.completeRendezvous(0);
    await child.suspend();
    return -42;
  });
  child.rendezvous(status);
  child.logon(second);
  assert.equal(child.cancelRendezvous(second),-1);
  assert.equal(child.cancelLogon(status),-1);
  assert.equal(child.cancelLogon(second),0);
  assert.equal(cpu.u32(second)|0,-3);
  assert.equal(child.cancelLogon(second),-1);
  child.logon(second);
  await transfer(child);
  assert.equal(cpu.u32(status),0);
  assert.equal(cpu.u32(second),pending);
  await transfer(child);
  assert.equal(cpu.u32(second)|0,-42);
  assert.equal(cpu.u32(second+4),0);
  child.logon(status);
  assert.equal(cpu.u32(status)|0,-42);
});

test('normal thread exit completes only outstanding rendezvous requests with the entry result',timeout,async()=>{
  const {cpu,thread,transfer}=await setup();
  const child:GuestThread=thread(2,async()=>{
    child.completeRendezvous(0);
    await child.suspend();
    return -42;
  });
  child.rendezvous(status);
  await transfer(child);
  assert.equal(cpu.u32(status),0);
  child.rendezvous(second);
  assert.equal(cpu.u32(second),pending);
  await transfer(child);
  assert.equal(child.exited,true);
  assert.equal(cpu.u32(second)|0,-42);
  assert.equal(cpu.u32(second+4),0);
  assert.equal(cpu.u32(status),0);
  assert.equal(child.cancelRendezvous(second),-1);
});

test('RThread refuses reentry and suspension without an active invocation',timeout,async()=>{
  const {thread}=await setup();
  const child:GuestThread=thread(2,async()=>{
    await assert.rejects(child.run(),/状态无效/);
    await child.suspend();
    return 0;
  });
  assert.throws(()=>child.suspend(),/无法挂起/);
  await child.run();
  assert.equal(child.exited,false);
  assert.throws(()=>child.suspend(),/无法挂起/);
  await child.run();
  assert.equal(child.exited,true);
});

test('RThread exits and propagates the original failure on launch and after resume',timeout,async()=>{
  const {thread,transfer,cpu,registers}=await setup();
  const error=Error('guest left');
  const child:GuestThread=thread(2,async()=>{
    await child.suspend();
    cpu.reg(0,0xffffffff);
    throw error;
  });
  await transfer(child);
  assert.equal(child.exited,false);
  const saved=registers();
  await assert.rejects(transfer(child),e=>e===error);
  assert.deepEqual(registers(),saved);
  assert.equal(child.exited,true);
  await assert.rejects(child.run(),/状态无效/);
  const sync=thread(3,()=>{throw error;});
  await assert.rejects(transfer(sync),e=>e===error);
  assert.equal(sync.exited,true);
  for(const reason of [error,0,undefined]){
    const failed=thread(4,()=>Promise.reject(reason));
    const result=await transfer(failed).then(()=>({ok:true}),e=>({ok:false,error:e}));
    assert.deepEqual(result,{ok:false,error:reason});
    assert.equal(failed.exited,true);
    await assert.rejects(failed.run(),/状态无效/);
  }
});
