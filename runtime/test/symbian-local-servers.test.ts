import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {LocalServers} from '../src/core/symbian/local-servers';
import {GuestThread} from '../src/core/symbian/thread';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const first=RAM_BASE+0x100,second=first+128,third=second+128,fourth=third+128;
const name=RAM_BASE+0x400,finder=name+544,result=finder+544,session=result+544;

async function fixture() {
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  function makeThread(id:number) {
    const base=RAM_BASE+id*0x10000;
    const heap=new Heap(cpu,base,base+0x8000);
    return new GuestThread(cpu,id,heap,base+0x8000,base+0x10000,
      async()=>assert.fail('no incoming IPC messages'),n=>heap.alloc(n),()=>0);
  }
  const owner=makeThread(1),worker=makeThread(2);
  des.initBuf16(name,257);
  des.initBuf16(result,256);
  let handle=100;
  const registry=new LocalServers(cpu,des,()=>++handle,"Test[12345678]0001");
  function call(thread:GuestThread,n:number,...args:number[]) {
    for (let i=0;i<4;i++) cpu.reg(i,args[i]??0);
    return registry.call(n,thread);
  }
  function input(text:string) {
    des.write16(name,text);
    return name;
  }
  async function start(ptr:number,text:string,thread=owner) {
    assert.equal(await call(thread,1291,ptr,0,1),ptr);
    assert.equal(await call(thread,1285,ptr,input(text)),0);
  }
  async function next() {
    const status=await call(owner,159,finder,result);
    const value=des.read16(result);
    if (status===-1) {
      assert.equal(value,'');
      return undefined;
    }
    assert.equal(status,0);
    return value;
  }
  return {cpu,des,owner,worker,call,input,start,next,registry};
}

test('CServer2 starts only on its creator thread, leaving an active pending receive',async()=>{
  const {cpu,owner,worker,call,input}=await fixture();
  cpu.u32(first,0x123456);
  assert.equal(await call(owner,1291,first,-5,2),first);
  assert.equal(cpu.u32(first),0x123456);
  assert.equal(cpu.u32(first+20)|0,-5);
  assert.equal(cpu.u32(first+28),2);
  assert.equal(cpu.u32(first+32),0);
  assert.equal(await call(worker,1285,first,input('Data')),undefined);
  assert.equal(cpu.u32(first+12),0);
  assert.equal(await call(owner,1286,first,input('Data')),0);
  assert.equal(cpu.u32(first+32),101);
  assert.notEqual(cpu.u32(first+12),0);
  assert.equal(cpu.u32(first+4),0x80000001);
  assert.equal(cpu.u32(first+8),3);
  assert.equal(await call(owner,1285,first,input('Other')),-11);
  assert.equal(await call(worker,1291,second,0,0),second);
  assert.equal(await call(worker,1286,second,input('dATA')),-11);
  assert.equal(cpu.u32(second+32),0);
  assert.equal(cpu.u32(second+12),0);
  assert.equal(await call(worker,1285,second,input('Different')),0);
  assert.equal(cpu.u32(second+32),102);
  assert.equal((await worker.scheduler.runSlice()).state,'idle');
  assert.equal((await owner.scheduler.runSlice()).state,'idle');
});

test('TFindServer matches case-insensitive wildcards in start order and skips anonymous services',async()=>{
  const {cpu,des,owner,worker,call,input,start,next}=await fixture();
  await call(owner,1291,first,0,0);
  await start(second,'Music.2',worker);
  await call(owner,1286,first,input('Music.1'));
  await start(third,'');
  await start(fourth,'',worker);
  for (const n of [403,405]) {
    assert.equal(await call(owner,n,finder,input('m*s?c.?')),finder);
    input('changed');
    assert.equal(des.read16(finder+16),'m*s?c.?');
    assert.equal(cpu.u32(finder+20),256);
    assert.equal(await next(),'Music.2');
    assert.notEqual(cpu.u32(finder),0);
    assert.equal(cpu.u32(finder+8),cpu.u32(second+32));
    assert.equal(await next(),'Music.1');
    assert.equal(await next(),undefined);
    assert.equal(await next(),undefined);
  }
  for (const n of [404,406]) {
    assert.equal(await call(owner,n,finder),finder);
    assert.equal(des.read16(finder+16),'*');
    assert.equal(await next(),'Music.2');
    assert.equal(await next(),'Music.1');
    assert.equal(await next(),undefined);
  }
  assert.equal(await call(owner,402,finder,input('MUSIC.1')),0);
  assert.deepEqual(cpu.read(finder,16),new Uint8Array(16));
  assert.equal(await next(),'Music.1');
  assert.equal(await next(),undefined);
  assert.equal(await call(owner,402,finder,finder+16),0);
  assert.equal(await next(),'Music.1');
  await call(owner,404,finder);
  assert.equal(await next(),'Music.2');
  worker.exited=true;
  assert.equal(await next(),'Music.1');
  await call(owner,404,finder);
  assert.equal(await next(),'Music.1');
  assert.equal(await next(),undefined);
  await start(second,'Music.2');
  assert.equal(await next(),undefined); // exhausted until the next Find
  await call(owner,402,finder,input('*2'));
  assert.equal(await next(),'Music.2');
});

test('RSessionBase never opens host services or pretends to connect to a local server',async()=>{
  const {cpu,owner,worker,call,input,start}=await fixture();
  await start(first,'Inbox',worker);
  assert.equal(await call(owner,211,session,input('inBOX'),0,-1),undefined);
  assert.equal(cpu.u32(session),0);
  assert.equal(await call(owner,211,session,input(''),0,0),-6);
  assert.equal(await call(owner,211,session,input('bad:name'),0,0),-28);
  for (const slots of [-2,256]) assert.equal(await call(owner,211,session,input('Other'),0,slots),-6);
  for (const slots of [-1,0,255]) {
    cpu.u32(session,1234);
    assert.equal(await call(owner,211,session,input('!ExternalService'),0,slots),-1);
    assert.equal(cpu.u32(session),0);
  }
  assert.equal(await call(owner,1284,first),undefined);
  worker.exited=true;
  assert.equal(await call(owner,211,session,input('Inbox'),0,1),-1);
});

test('server names, search descriptors and service count are bounded separately',async()=>{
  const {cpu,owner,worker,call,input}=await fixture();
  assert.equal(await call(owner,1291,first,0,0),first);
  for (const value of ['*','?','bad:name','\0','\x7f','中文']) {
    assert.equal(await call(owner,1286,first,input(value)),-28);
    assert.equal(cpu.u32(first+32),0);
  }
  assert.equal(await call(owner,1285,first,input('!Protected')),-46);
  assert.equal(await call(owner,1286,first,input('X'.repeat(81))),-6);
  assert.equal(await call(owner,1286,first,input('X'.repeat(80))),0);
  assert.equal(await call(owner,405,finder,input('*'.repeat(256))),finder);
  await assert.rejects(call(owner,405,finder,input('*'.repeat(257))),/过长/);
  assert.equal(await call(worker,1291,second,0,3),second);
  assert.equal(await call(worker,1285,second,input('Mode')),-6);
  const base=RAM_BASE+0x2000;
  for (let i=0;i<30;i++) {
    const ptr=base+i*128;
    assert.equal(await call(owner,1291,ptr,0,0),ptr);
  }
  await assert.rejects(call(owner,1291,third),/过多/);
  worker.exited=true;
  assert.equal(await call(owner,1291,third),third);
});

test('TFindProcess can only enumerate its own guest and restarts on a new query',async()=>{
  const {owner,des,call,input}=await fixture();
  await call(owner,403,finder,input('teSt*'));
  assert.equal(await call(owner,216,finder,result),0);
  assert.equal(des.read16(result),'Test[12345678]0001');
  assert.equal(await call(owner,216,finder,result),-1);
  assert.equal(des.read16(result),'');
  await call(owner,402,finder,input('Chrome*'));
  assert.equal(await call(owner,216,finder,result),-1);
  assert.equal(await call(owner,119,first,finder,0),-1);
});

test('RHandleBase::Open accepts only guest process results and honors thread ownership',async()=>{
  const {cpu,owner,worker,call,registry}=await fixture();
  await call(owner,406,finder);
  assert.equal(await call(owner,119,first,finder,0),-1);
  assert.equal(await call(owner,216,finder,result),0);
  assert.equal(await call(owner,119,first,finder,2),-6);
  assert.equal(await call(owner,119,first,finder,0),0);
  assert.equal(await call(worker,119,second,finder,1),0);
  const shared=cpu.u32(first),local=cpu.u32(second);
  assert.notEqual(shared,local);
  assert.ok(registry.ownsProcess(shared,worker));
  assert.ok(registry.ownsProcess(local,worker));
  assert.ok(!registry.closeProcess(local,owner));
  registry.closeOwnedProcesses(worker);
  assert.ok(!registry.ownsProcess(local,worker));
  assert.ok(registry.closeProcess(shared,owner));
  assert.ok(!registry.ownsProcess(shared,owner));
  cpu.u32(finder+12,1);
  assert.equal(await call(owner,119,first,finder,0),-1);
  assert.equal(await call(owner,216,finder,result),-1);
  assert.equal(await call(owner,119,first,finder,0),-1);
});
