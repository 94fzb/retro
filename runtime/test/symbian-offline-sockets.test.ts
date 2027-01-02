import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {OfflineSockets} from '../src/core/symbian/offline-sockets';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const server=RAM_BASE+256,connection=server+16,other=connection+16,count=other+16;
const socket=count+16,address=socket+16,copy=address+48;

async function fixture() {
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const des=new Descriptors(cpu);
  const allocated:number[]=[],freed:number[]=[];
  const traps=new Map<number,[string,number]>();
  let handle=100;
  const api=new OfflineSockets(cpu,des,n=>{
    const ptr=RAM_BASE+4096+allocated.length*32;
    allocated.push(ptr);
    assert.equal(n,8);
    return ptr;
  },ptr=>freed.push(ptr),(name,slot)=>{
    const ptr=0xf0000000+traps.size*4;
    traps.set(ptr,[name,slot]);
    return ptr;
  },()=>++handle);
  function call(lib:string,n:number,...args:number[]) {
    for (let i=0;i<4;i++) cpu.reg(i,args[i]??0);
    return api.call(lib,n);
  }
  return {cpu,des,api,allocated,freed,traps,call,
    es:(n:number,...args:number[])=>call('esock.dll',n,...args),
    ip:(n:number,...args:number[])=>call('insock.dll',n,...args)};
}

test('TSockAddr / TInetAddr initialize bounded TBuf8 values with family, port and address',async()=>{
  const {cpu,des,es,ip}=await fixture();
  cpu.fill(address,0xaa,48);
  assert.equal(es(261,address,0x1234),address);
  assert.equal(cpu.u32(address+4),32);
  assert.equal(des.read8(address).length,32);
  assert.equal(es(280,address),0x1234);
  assert.equal(es(279,address),0);
  assert.equal(es(257,address),24);
  assert.equal(es(258,address,25),-6);
  assert.equal(es(258,address,4),0);
  assert.equal(es(257,address),4);
  assert.equal(es(259,address,1234),0);
  assert.equal(es(260,address,0x0800),0);
  assert.equal(ip(14,copy,address),copy);
  assert.equal(es(281,address,copy),1);
  assert.equal(ip(13,address),address);
  assert.equal(es(281,address,copy),0);
  assert.equal(es(279,address),0);
  assert.equal(es(280,address),0);
  assert.equal(ip(15,address,5678),address);
  assert.equal(ip(10,address,0xc0000201),0);
  assert.equal(es(279,address),5678);
  assert.equal(es(280,address),0x0800);
  assert.equal(ip(16,address),0xc0000201);
  assert.equal(des.read8(address).length,12);
  assert.equal(ip(94,address,0x7f000001,9000),address);
  assert.equal(ip(16,address),0x7f000001);
  assert.equal(es(279,address),9000);
  assert.equal(ip(84,address,0),0);
  assert.equal(des.read8(address).length,8);
  assert.equal(es(279,address),9000);
  assert.equal(ip(16,address),0);
  cpu.fill(copy,0,16);
  cpu.write(copy+10,[255,255,192,0,2,3]);
  assert.equal(ip(48,address,copy,1000),address);
  assert.equal(es(280,address),0x0806);
  assert.equal(ip(16,address),0xc0000203);
  assert.equal(des.read8(address).length,32);
  assert.equal(cpu.u32(address+32),0);
  assert.equal(cpu.u32(address+36),0);
  assert.equal(cpu.u32(address+40),0xaaaaaaaa);
});

test('session and connection handles enumerate zero networks and cannot reach any protocol',async()=>{
  const {api,cpu,es,call}=await fixture();
  assert.equal(es(82,server),server);
  assert.equal(es(59,connection),connection);
  assert.equal(es(41,connection,server),-8);
  assert.equal(es(81,server),0);
  const first=cpu.u32(server);
  assert.equal(es(81,server),-14);
  assert.equal(es(41,connection,server),0);
  assert.equal(es(41,connection,server),-14);
  assert.equal(cpu.u32(connection+4),first);
  assert.notEqual(cpu.u32(connection+8),first);
  for (const [ordinal,ptr] of [[9,connection],[18,connection],[65,server]]) {
    cpu.u32(count,0xdeadbeef);
    assert.equal(es(ordinal,ptr,count),0);
    assert.equal(cpu.u32(count),0);
  }
  for (const ordinal of [45,50,52,53]) assert.equal(es(ordinal,connection),-18);
  for (const ordinal of [49,51]) {
    cpu.u32(count,0x80000001);
    cpu.u32(count+4,3);
    assert.equal(es(ordinal,connection,ordinal===49 ? count : 0,count),0);
    assert.equal(cpu.u32(count)|0,-18);
    assert.equal(cpu.u32(count+4),1);
  }
  for (const [ctor,close] of [[138,135],[242,219]]) {
    cpu.fill(socket,0x55,8);
    assert.equal(es(ctor,socket),socket);
    assert.equal(cpu.u32(socket),0);
    assert.equal(cpu.u32(socket+4),0);
    assert.equal(es(close,socket),0);
  }
  for (const n of [120,121,134,209,210,211,212,213]) assert.equal(es(n,socket,server),-5);
  // No fallback to host APIs for name resolution, send or connect.
  for (const n of [126,127,217,218,228,232]) assert.equal(es(n,socket),undefined);
  assert.equal(call('other.dll',81,server),undefined);
  assert.equal(api.close(first),true);
  assert.equal(api.close(first),false);
  assert.equal(es(65,server,count),-8);
  assert.equal(es(9,connection,count),-8);
  assert.equal(es(83,server),server);
  assert.equal(es(298,server),0);
  assert.equal(es(9,connection,count),-8);
  assert.equal(es(41,connection,server),0);
  assert.equal(es(46,connection),0);
  assert.equal(es(9,connection,count),-8);
  assert.equal(es(41,connection,server),0);
});

test('connection destructors only release registered objects and never trust guest vptrs',async()=>{
  const {cpu,allocated,freed,traps,call,es}=await fixture();
  assert.equal(es(59,connection),connection);
  assert.equal(es(60,other),other);
  assert.equal(allocated.length,1);
  const [table]=allocated;
  assert.equal(cpu.u32(connection),table);
  assert.equal(cpu.u32(other),table);
  assert.deepEqual(traps.get(cpu.u32(table)),['RConnection',0]);
  assert.deepEqual(traps.get(cpu.u32(table+4)),['RConnection',1]);
  assert.throws(()=>es(60,table),/重叠/);
  assert.equal(call('RConnection',2,connection),undefined);
  cpu.u32(other,address);
  assert.equal(es(61,other),0);
  assert.deepEqual(freed,[]);
  cpu.u32(other,table);
  assert.equal(es(61,other),undefined);
  assert.equal(call('RConnection',1,connection),0);
  assert.equal(call('RConnection',1,connection),undefined);
  assert.deepEqual(freed,[connection]);
  assert.equal(es(59,other),other);
  assert.equal(call('RConnection',0,other),other);
  assert.deepEqual(freed,[connection]);
  assert.deepEqual(allocated,[table]);
});

test('session budget can be released without allowing stale or forged connection handles',async()=>{
  const {api,cpu,es}=await fixture();
  const start=RAM_BASE+8192;
  for (let i=0;i<32;i++) assert.equal(es(81,start+i*4),0);
  assert.equal(es(81,server),-4);
  assert.equal(api.close(cpu.u32(start)),true);
  assert.equal(es(81,server),0);
  assert.equal(es(59,connection),connection);
  assert.equal(es(41,connection,server),0);
  cpu.write(other,cpu.read(connection,12));
  assert.equal(es(9,other,count),-8);
  cpu.u32(connection+8,0);
  assert.equal(es(9,connection,count),-8);
});
