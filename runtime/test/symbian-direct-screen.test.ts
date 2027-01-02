import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {DirectScreen} from '../src/core/symbian/direct-screen';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const ws=RAM_BASE+256, screen=ws+32, win=screen+32, observer=win+32, out=observer+32;
async function setup() {
  const cpu=await ArmCpu.create(await wasm);
  const slots=new Map<number,[string,number]>();
  let next=RAM_BASE+4096;
  const direct=new DirectScreen(cpu,n=>{
    const address=next;
    next+=n;
    cpu.fill(address,0xff,n);
    return address;
  },(type,slot)=>{
    const address=0xf0000000+4*slots.size;
    slots.set(address,[type,slot]);
    return address;
  });
  function call(library:string,n:number,...args:number[]) {
    for (let i=0;i<4;i++) cpu.reg(i,args[i]??0);
    return direct.call(library,n);
  }
  const create=()=>call('ws32.dll',233,ws,screen,win,observer)!;
  const start=(address:number)=>call('ws32.dll',234,address);
  const vcall=(object:number,slot:number,...args:number[])=>{
    const trap=cpu.u32(cpu.u32(object)+4*slot);
    return call(...slots.get(trap)!,...args);
  };
  const words=(address:number,n:number)=>Array.from({length:n},(_,i)=>cpu.u32(address+4*i));
  return {cpu,call,direct,create,start,vcall,words,slots};
}

test('WS32 NewL stores references and StartL publishes CActive and full-screen region layout',async()=>{
  const {cpu,call,direct,create,start,words}=await setup();
  cpu.u32(ws+4,0x12345678);
  const dsa=create();
  assert.equal(cpu.u32(dsa+20),2000);
  assert.deepEqual(words(dsa+28,6),[0,0,0,win,screen,observer]);
  assert.deepEqual(words(dsa+56,2),[0x12345678,ws]);
  assert.equal(direct.getSession(dsa)?.active,false);
  assert.equal(start(dsa),0);
  const [gc,device,region]=words(dsa+28,3);
  const session=direct.getSession(dsa)!;
  assert.equal(session.active,true);
  assert.deepEqual([session.gc,session.device,session.region],[gc,device,region]);
  for (const ptr of [gc,device,region]) assert.equal(direct.getSession(ptr),session);
  assert.deepEqual(words(dsa+4,2),[0x80000001,3]);
  assert.deepEqual(words(dsa+84,2),[240,320]);
  assert.deepEqual(words(region,4),[1,0,1,5]);
  assert.equal(call('euser.dll',1831,region),0);
  const rect=call('euser.dll',1179,region)!;
  assert.equal(rect,cpu.u32(region+16));
  assert.deepEqual(words(rect,4),[0,0,240,320]);
  assert.equal(call('euser.dll',1829,out,region),out);
  assert.deepEqual(words(out,4),[0,0,240,320]);
  assert.equal(call('ws32.dll',69,ws),0);
  assert.equal(call('ws32.dll',82,win),7);
  assert.equal(call('ws32.dll',392,screen),7);
});

test('direct access dispatches virtual queries, can be cancelled and restarted without new tables',async()=>{
  const {cpu,call,create,start,vcall,direct,words,slots}=await setup();
  const dsa=create();
  start(dsa);
  const [gc,device,region]=words(dsa+28,3);
  const count=slots.size;
  assert.equal(vcall(gc,3,gc),device);
  assert.equal(vcall(device,3,device),7);
  assert.equal(vcall(device,4,out,device),out);
  assert.deepEqual(words(out,2),[240,320]);
  assert.equal(vcall(gc,57,gc),undefined);
  assert.throws(()=>start(dsa),/已启动/);
  assert.equal(vcall(dsa,3,dsa),0);
  assert.equal(direct.getSession(gc)?.active,false);
  assert.deepEqual(words(dsa+4,2),[0xfffffffd,0]);
  cpu.u32(region,0);
  assert.equal(start(dsa),0);
  assert.equal(cpu.u32(region),1);
  assert.equal(slots.size,count);
  assert.deepEqual(words(dsa+28,3),[gc,device,region]);
  assert.equal(call('euser.dll',1088,dsa),0);
  assert.equal(direct.getSession(device)?.active,false);
  assert.equal(vcall(dsa,1,dsa),0);
  assert.equal(direct.getSession(gc),undefined);
  assert.equal(start(dsa),undefined);
});

test('WS32 isolates sessions, bounds allocations and declines unrecognized objects',async()=>{
  const {create,start,direct,call}=await setup();
  assert.equal(start(win),undefined);
  assert.equal(call('ws32.dll',69,ws),undefined);
  assert.equal(call('ws32.dll',636,ws,screen,win,observer),undefined);
  assert.equal(call('euser.dll',1088,win),undefined);
  assert.equal(call('CFbsBitGc',3,0),undefined);
  assert.throws(()=>call('ws32.dll',233,ws,screen,win,0),/越界/);
  const a=create(), b=create();
  start(a);
  start(b);
  assert.notEqual(direct.getSession(a)!.gc,direct.getSession(b)!.gc);
  assert.equal(call('ws32.dll',236,a+52),0);
  assert.equal(direct.getSession(a)?.active,false);
  assert.equal(direct.getSession(b)?.active,true);
  for (let i=2;i<32;i++) create();
  assert.throws(create,/预算/);
});
