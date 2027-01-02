import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Notifiers} from '../src/core/symbian/notifiers';
import {SdpAgent} from '../src/core/symbian/sdp-agent';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const observer=RAM_BASE+128,table=observer+8,address=table+32,uuid=address+32;
const out=uuid+32,session=out+32,database=session+32,range=database+32;
const record=RAM_BASE+1024,attribute=record+8;
const packed=(lo:number,hi:number)=>(lo|hi<<16)>>>0;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const callbacks:number[][]=[],cleanup:number[]=[],traps:[string,number][]=[];
  const invoke=async(fn:number,...args:number[])=>{callbacks.push([fn,...args]);return 0;};
  const scheduler=new ActiveScheduler(cpu,invoke);
  const notifiers=new Notifiers(cpu,new Descriptors(cpu),()=>1,()=>assert.fail('unexpected dialog'));
  const sdp=new SdpAgent(cpu,n=>heap.alloc(n),p=>heap.free(p,0),
    (lib,n)=>TRAP_BASE+4*(traps.push([lib,n])-1),p=>cleanup.push(p),
    (code,name)=>{throw Error(name+' '+code);},task=>scheduler.schedule(0,task),invoke);
  function call(lib:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return sdp.call(lib,n)??notifiers.call(lib,n);
  }
  const agent=(n:number,...args:number[])=>call('sdpagent.dll',n,...args);
  const db=(n:number,...args:number[])=>call('sdpdatabase.dll',n,...args);
  const virtual=(ptr:number,slot:number,...args:number[])=>{
    const fn=cpu.u32(cpu.u32(ptr)+4*slot);
    const [lib,n]=traps[(fn-TRAP_BASE)/4];
    return call(lib,n,ptr,...args);
  };
  const destroy=(ptr:number)=>assert.equal(virtual(ptr,1),ptr);
  cpu.u32(observer,table);
  cpu.u32(table,record);cpu.u32(table+4,record+4);cpu.u32(table+8,attribute);
  cpu.write(address,[1,2,3,4,5,6,0,0]);
  const makeUuid=(id:number)=>call('bluetooth.dll',231,uuid,id)!;
  makeUuid(0x1101);
  return {cpu,heap,callbacks,cleanup,scheduler,agent,db,virtual,destroy,makeUuid};
}

test('SDP UUID patterns are ordered by long form and copied into the agent before asynchronous failure',async()=>{
  const {cpu,heap,callbacks,cleanup,scheduler,agent,db,destroy,makeUuid}=await setup();
  const client=agent(9,observer,address)!;
  assert.deepEqual(cleanup,[client]);
  assert.throws(()=>agent(6,client),/NextRecordRequestL -18$/);
  const filter=db(96)!;
  assert.equal(db(99,filter),1);
  assert.equal(db(95,filter,uuid),0);
  cpu.u32(uuid+16,0xabababab);
  assert.equal(db(95,filter,uuid),-11);
  assert.equal(db(95,filter,makeUuid(0x1002)),0);
  assert.equal(db(153,filter),2);
  assert.equal(db(152,filter,makeUuid(0x1100),out),-1);
  assert.equal(cpu.u32(out),1);
  assert.equal(db(152,filter,makeUuid(0x1101),out),0);
  assert.equal(cpu.u32(out),1);
  assert.equal(db(151,out,filter,1),out);
  assert.deepEqual(cpu.read(out,16),cpu.read(uuid,16));
  assert.equal(cpu.u32(out+16),0);
  assert.equal(db(98,filter,uuid),1);
  assert.equal(db(98,filter,uuid),-1);
  assert.equal(agent(1,client,filter),0);
  assert.equal(db(97,filter),0);
  assert.equal(db(153,filter),0);
  destroy(filter);
  assert.equal(agent(6,client),0);
  assert.throws(()=>agent(6,client),/NextRecordRequestL -14$/);
  assert.equal(agent(5,client,0x11223344,0x100),0);
  assert.deepEqual(callbacks,[]);
  assert.equal((await scheduler.runSlice()).callbacks,2);
  assert.deepEqual(callbacks,[[record,observer,-34,0xffffffff,0],[attribute,observer,0x11223344,-34]]);
  destroy(cleanup.pop()!);
  assert.equal(heap.allocations.size,0);
});

test('SDP cancellation, filter replacement, and destruction do not deliver stale callbacks',async()=>{
  const {callbacks,scheduler,agent,db,destroy,heap}=await setup();
  const client=agent(8,observer,address)!,filter=db(96)!;
  db(95,filter,uuid);
  agent(1,client,filter);
  agent(6,client);agent(5,client,99,0);
  agent(10,client);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  agent(6,client);agent(5,client,101,0);
  agent(1,client,filter);
  agent(3,client,observer,102,0);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.deepEqual(callbacks,[[attribute,observer,102,-34]]);
  agent(6,client);agent(5,client,103,0);
  destroy(client);
  assert.throws(()=>agent(6,client),/-8$/);
  const reused=agent(8,observer,address)!;
  assert.equal(reused,client);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.throws(()=>agent(6,reused),/-18$/);
  destroy(reused);destroy(filter);
  assert.equal(heap.allocations.size,0);
});

test('SDP attribute ranges coalesce, split and survive list copy for both query overloads',async()=>{
  const {cpu,callbacks,agent,db,scheduler,destroy}=await setup();
  const client=agent(8,observer,address)!,list=db(120)!;
  db(2,range,2,6);
  assert.equal(cpu.u32(range),packed(2,6));
  assert.equal(db(148,range,1),0);
  assert.equal(db(147,range,1),1);
  assert.equal(db(146,range,packed(7,9)),1);
  db(118,list,cpu.u32(range));
  db(118,list,packed(8,10));
  assert.equal(db(157,list),2);
  db(1,range,7);db(118,list,cpu.u32(range));
  assert.equal(db(157,list),1);
  const copy=db(119,list)!;
  db(121,list,packed(4,5));
  assert.equal(db(157,list),2);
  assert.equal(db(154,list,4),0);
  assert.equal(db(154,copy,4),1);
  assert.equal(db(155,list,7,out),1);
  assert.equal(cpu.u32(out),2); // historical insertion index
  assert.equal(db(183,list,7,out),1);
  assert.equal(cpu.u32(out),1);
  assert.throws(()=>db(118,list,packed(6,4)),/AddL -6$/);
  assert.throws(()=>db(121,list,packed(6,4)),/RemoveL -6$/);
  assert.equal(agent(4,client,0xfedcba98,copy),0);
  destroy(copy);
  await scheduler.runSlice();
  assert.equal(agent(2,client,observer,42,list),0);
  destroy(list);
  await scheduler.runSlice();
  assert.deepEqual(callbacks,[[attribute,observer,0xfedcba98,-34],[attribute,observer,42,-34]]);
  assert.throws(()=>agent(4,client,0,list),/AttributeRequestL -8$/);
  destroy(client);
});

test('bounded SDP storage preserves previous state on allocation failure and reuses cancelled queue slots',async()=>{
  const {heap,cleanup,agent,db,destroy,makeUuid,scheduler}=await setup();
  const filter=db(96)!;
  for(let i=0;i<256;i++)assert.equal(db(95,filter,makeUuid(i)),i);
  assert.throws(()=>db(95,filter,makeUuid(256)),/AddL -4$/);
  assert.equal(db(153,filter),256);
  for(let i=0;i<128;i++){
    const client=agent(9,observer,address)!;
    agent(1,client,filter);
    agent(6,client);
    agent(5,client,i,0);
  }
  assert.throws(()=>agent(9,observer,address),/NewL -4$/);
  assert.equal(cleanup.length,128);
  assert.equal(agent(5,cleanup[0],500,0),0);
  while(cleanup.length)destroy(cleanup.pop()!);
  destroy(filter);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.equal(heap.allocations.size,0);
});

test('offline SDP registration cannot publish records or change output handles',async()=>{
  const {cpu,agent,db,virtual,cleanup,heap}=await setup();
  assert.equal(db(141,session),session);
  assert.equal(db(140,session),-18);
  cpu.fill(database,0xaa,32);
  assert.equal(db(41,database),database);
  assert.equal(virtual(database,0,session),-18);
  assert.equal(cpu.u32(database+8),0);
  assert.equal(cpu.u32(database+20),0);
  assert.equal(cpu.u32(database+24),0xaaaaaaaa);
  for(let n=31;n<=38;n++){
    cpu.u32(out,0x11223344);
    assert.throws(()=>db(n,database,uuid,out),/RSdpDatabase -8$/);
    assert.equal(cpu.u32(out),0x11223344);
  }
  assert.equal(virtual(database,1),0);
  for(const extension of [()=>agent(14,observer,5,out),()=>db(136,observer,5,out)]){
    cpu.u32(out,0xffffffff);
    assert.equal(extension(),0);
    assert.equal(cpu.u32(out),0);
  }
  assert.throws(()=>agent(9,0,address),/NewL -6$/);
  assert.equal(agent(15),undefined);
  assert.equal(agent(16),undefined);
  assert.equal(db(161),undefined);
  assert.equal(db(164),undefined);
  assert.deepEqual(cleanup,[]);
  assert.equal(heap.allocations.size,0);
});
