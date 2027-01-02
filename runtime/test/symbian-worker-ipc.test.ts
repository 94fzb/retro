import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {LocalServers} from '../src/core/symbian/local-servers';
import {GuestThread} from '../src/core/symbian/thread';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const server=RAM_BASE+128,serverTable=server+112,session=server+192,sessionTable=session+48;
const name=session+128,client=name+256,version=client+4,args=client+12,message=server+36;

async function fixture(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu),calls:number[]=[];
  let handle=100;
  const hooks={reject:false};
  function call(thread:GuestThread,n:number,...args:number[]):Promise<number|undefined>{
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return registry.call(n,thread);
  }
  async function invoke(address:number,...values:number[]):Promise<number>{
    calls.push(address);
    if(address===100){ // NewSessionL
      assert.equal(values[0],server);
      assert.equal(cpu.u32(values[1]),0x10203);
      assert.equal(values[2],message);
      assert.equal(cpu.u32(message+4)|0,-1);
      assert.equal(cpu.u32(message+28),0);
      assert.equal(await call(worker,1540,message,client+40,1),0);
      assert.equal(cpu.u32(client+40),999);
      await call(worker,1393,session);
      cpu.u32(session,sessionTable);
      return session;
    }
    if(address===101){ // ServiceL
      assert.deepEqual(values,[session,message]);
      assert.equal(cpu.u32(message+4),9);
      assert.equal(cpu.u32(message+28),session);
      assert.equal(cpu.u32(message+8),77);
      assert.equal(cpu.u32(message+20),42);
      assert.equal(await call(main,1544,message,1),undefined);
      assert.equal(await call(worker,1544,message,-18),0);
      assert.equal(await call(worker,1544,message,1),undefined);
      return 0;
    }
    if(hooks.reject&&address===1290){
      return (await call(worker,1544,message,-5))!;
    }
    const result=await call(worker,address,...values);
    assert.notEqual(result,undefined);
    return result!;
  }
  function make(id:number){
    const base=RAM_BASE+id*0x10000,heap=new Heap(cpu,base,base+0x8000);
    return new GuestThread(cpu,id,heap,base+0x8000,base+0x10000,invoke,n=>heap.alloc(n),()=>0);
  }
  const main=make(1),worker=make(2);
  const registry=new LocalServers(cpu,des,()=>++handle,undefined,{
    invoke,
    resume:async thread=>{
      assert.equal(thread,worker);
      assert.equal((await thread.scheduler.runSlice(4,0)).callbacks,1);
      return 0;
    },
    openThread(id,owner){assert.deepEqual([id,owner],[1,1]);return 999;},
    free(ptr){assert.equal(ptr,session);},
  });
  des.initBuf16(name,80);des.write16(name,'WorkerServer');
  cpu.u32(version,0x10203);
  cpu.u32(server,serverTable);
  [1293,1292,2130,1288,1284,1289,1290,100].forEach((v,i)=>cpu.u32(serverTable+i*4,v));
  [1395,1394,2131,1392,1389,101,1388,1387].forEach((v,i)=>cpu.u32(sessionTable+i*4,v));
  await call(worker,1291,server,5,0);
  await call(worker,1286,server,name);
  des.write16(name,'workerserver');
  return {cpu,calls,call,main,worker,registry,hooks};
}

test('RSessionBase sends a version, opens a session on the worker and returns the actual reply',async()=>{
  const {cpu,calls,call,main,worker,registry}=await fixture();
  assert.equal(await call(main,211,client,name,version,4),0);
  const handle=cpu.u32(client);
  assert.equal(registry.owns(handle),true);
  assert.equal(cpu.u32(session+16),server);
  assert.equal(cpu.u32(server+80),session+8);
  assert.equal(cpu.u32(server+84),session+8);
  assert.deepEqual(calls,[1284,1290,100,1392]);
  cpu.u32(args,77);cpu.u32(args+12,42);
  assert.equal(await call(worker,1547,client,9,args),undefined);
  assert.equal(await call(main,1547,client,-1,args),-6);
  assert.equal(await call(main,1547,client,9,args),-18);
  assert.equal(cpu.u32(message),0);
  assert.equal(cpu.u32(server+4),0x80000001);
  assert.equal(await registry.close(handle,worker),undefined);
  assert.equal(await registry.close(handle,main),0);
  assert.equal(registry.owns(handle),false);
  assert.equal(cpu.u32(server+80),server+80);
  assert.equal(cpu.u32(server+84),server+80);
  assert.deepEqual(calls.slice(4),[1284,101,1284,1387,1394]);
});

test('A rejected local session creates no handle, and destroying a server invalidates live sessions',async()=>{
  const {cpu,calls,call,main,worker,registry,hooks}=await fixture();
  hooks.reject=true;
  assert.equal(await call(main,211,client,name,version,4),-5);
  assert.equal(cpu.u32(client),0);
  assert.deepEqual(calls,[1284,1290]);
  hooks.reject=false;
  assert.equal(await call(main,211,client,name,version,4),0);
  assert.equal(await call(main,1294,server),undefined);
  assert.equal(await call(worker,1294,server),server);
  assert.equal(calls.at(-1),1394);
  assert.equal(cpu.u32(server+12),0);
  assert.equal(await call(main,1547,client,9,args),-15);
  assert.equal(await registry.close(cpu.u32(client),main),0);
  assert.equal(await call(main,211,client,name,version,4),-1);
});
