import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test,{type TestContext} from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Descriptors} from '../src/core/symbian/descriptors';
import {OfflineSockets,type SocketNetwork} from '../src/core/symbian/offline-sockets';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const server=RAM_BASE+512,connection=server+32,resolver=server+64,socket=server+96;
const address=server+128,name=server+192,entry=server+768,status=server+1408,second=status+8;
const sent=second+8,received=sent+16,option=received+16,write=server+1600,read=server+3200;
const pending=0x80000001,inet=0x800;
const response={status:200,statusText:'OK',bytes:Uint8Array.of(0,255,42)};
const get='GET /test HTTP/1.1\r\nHost: example.test\r\n\r\n';

async function fixture(t:TestContext,http:SocketNetwork['http']|null=async()=>response){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const scheduler=new ActiveScheduler(cpu,async()=>assert.fail('unexpected guest invocation'));
  let handle=0;
  const calls:Parameters<SocketNetwork['http']>[0][]=[];
  const api=new OfflineSockets(cpu,des,()=>RAM_BASE+128,()=>{},()=>0xf0000000,()=>++handle,
    http?{scheduler:()=>scheduler,http:req=>{calls.push(req);return http(req);}}:undefined);
  t.after(()=>api.dispose());
  cpu.reg(13,RAM_BASE+256);
  function call(lib:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    for(let i=4;i<args.length;i++)cpu.u32(cpu.reg(13)+4*(i-4),args[i]);
    return api.call(lib,n);
  }
  const es=(n:number,...args:number[])=>call('esock.dll',n,...args);
  const ip=(n:number,...args:number[])=>call('insock.dll',n,...args);
  const result=(p=status)=>cpu.u32(p)|0;
  async function wait(code=0,p=status){
    assert.equal(cpu.u32(p),pending);
    assert.ok(cpu.u32(p+4)&2);
    assert.equal(await api.wait(p),true);
    assert.equal(result(p),code);
    assert.equal(cpu.u32(p+4)&2,0);
  }
  des.initBuf16(name,256);des.write16(name,'EXAMPLE.TEST');
  des.initBuf8(entry,564);
  des.initBuf8(write,1200);des.initBuf8(read,256);
  des.initBuf8(sent,4);des.initBuf8(received,4);
  es(82,server);es(59,connection);es(242,socket);
  assert.equal(es(81,server),0);
  assert.equal(es(41,connection,server,inet),0);
  async function connect(){
    assert.equal(es(120,resolver,server,inet,17),0);
    assert.equal(es(126,resolver,name,entry),0);
    ip(14,address,entry+528);es(259,address,80);
    assert.equal(es(211,socket,server,inet,1,6),0);
    assert.equal(es(232,socket,address,status),0);
    await wait();
  }
  return {api,cpu,des,scheduler,calls,es,ip,result,wait,connect};
}

test('ESock RConnection and DNS expose one virtual bearer and a local TNameEntry',async t=>{
  const {api,es,ip,cpu,des,scheduler,result,wait,calls}=await fixture(t);
  assert.equal(es(9,connection,option),0);
  assert.equal(cpu.u32(option),0);
  assert.equal(es(121,resolver,server,inet,17,connection),-18);
  cpu.u32(status+4,1);
  assert.equal(es(51,connection,0,status),0);
  assert.equal(cpu.u32(status+4),3);
  await wait();
  assert.equal(cpu.u32(status+4),1);
  assert.equal(es(6,connection,1,read),-6); // pre-start enumeration snapshot
  assert.equal(es(9,connection,option),0);
  assert.equal(cpu.u32(option),1);
  assert.equal(es(6,connection,1,read),0);
  assert.deepEqual([8,12,16].map(off=>cpu.u32(read+off)),[1,1,1]);
  des.write16(name,'IAP\\Id');
  cpu.u32(option,0);
  assert.equal(es(4,connection,name,option),0);
  assert.equal(cpu.u32(option),1);
  des.write16(name,'EXAMPLE.TEST');
  assert.equal(es(121,resolver,server,inet,17,connection),0);
  assert.equal(es(212,socket,server,inet,1,6,connection),0);
  assert.equal(es(127,resolver,name,entry,status),0);
  assert.equal(cpu.u32(status),pending);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.equal(result(),0);
  assert.equal(cpu.u32(entry),0x30000000+564);
  assert.equal(des.read16(entry+8),'example.test');
  assert.equal(cpu.u32(entry+568),0);
  const ipAddress=ip(16,entry+528)!;
  assert.equal(ipAddress,0x64400001);
  ip(1,address,ipAddress,80);
  assert.equal(es(115,resolver,address,entry,status),0);
  await wait();
  assert.equal(des.read16(entry+8),'example.test');
  assert.equal(es(118,resolver,entry),-25);
  ip(9,address,name);
  assert.equal(des.read16(name),'100.64.0.1');
  des.write16(name,'10.0.0.172');
  assert.equal(ip(3,address,name),0);
  assert.equal(ip(16,address),0x0a0000ac);
  assert.equal(es(279,address),80);
  des.write16(name,'bad host');
  assert.equal(ip(3,address,name),-6);
  assert.equal(es(126,resolver,name,entry),-1);
  assert.equal(es(45,connection),0);
  assert.equal(cpu.u32(resolver+4),0);
  assert.equal(cpu.u32(socket+4),0);
  assert.equal(await api.wait(status),false);
  assert.deepEqual(calls,[]);
});

test('RConnection progress reports one transition per subscription and keeps Progress synchronous',async t=>{
  const {es,cpu,des,scheduler,result,calls}=await fixture(t);
  des.initBuf8(read,8);
  cpu.fill(option,0xff,12);
  cpu.u32(status+4,1);
  assert.equal(es(12,connection,read,status,0),0);
  assert.equal(cpu.u32(status),pending);
  assert.equal(cpu.u32(status+4),3);
  assert.equal(es(57,connection,option),0);
  assert.deepEqual([0,4,8].map(i=>cpu.u32(option+i)),[0,0,0xffffffff]);
  assert.equal(es(51,connection,0,second),0);
  assert.equal((await scheduler.runSlice()).callbacks,2);
  assert.equal(result(second),0);
  assert.equal(result(),0);
  assert.equal(cpu.u32(status+4),1);
  assert.deepEqual([0,4,8,12].map(i=>cpu.u32(read+i)),[0x30000008,8,7000,0]);
  assert.equal(es(57,connection,option),0);
  assert.deepEqual([0,4].map(i=>cpu.u32(option+i)),[7000,0]);

  es(12,connection,read,status,0);
  assert.equal(es(52,connection,0),-14);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.equal(cpu.u32(status),pending);
  assert.equal(es(45,connection),0);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.equal(result(),0);
  assert.equal(cpu.u32(read+8),8000);
  assert.equal(es(57,connection,option),0);
  assert.equal(cpu.u32(option),8000);
  assert.deepEqual(calls,[]);
});

test('RConnection progress filters stages, rejects duplicates and can wait before Start completion',async t=>{
  const {es,cpu,des,result,scheduler,wait}=await fixture(t);
  des.initBuf8(read,8);
  es(12,connection,read,status,8000);
  es(12,connection,write,second,7000);
  assert.equal(result(second),-14);
  assert.equal(es(50,connection),0);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.equal(cpu.u32(status),pending);
  assert.equal(es(42,connection),0);
  assert.equal(es(50,connection),0);
  await wait();
  assert.equal(cpu.u32(read+8),8000,'first matching stage survives a restart before dispatch');
  es(12,connection,read,status,7000);
  es(45,connection);
  es(49,connection,second);
  await wait();
  assert.equal(result(second),0);
  assert.equal(cpu.u32(read+8),7000);
  assert.equal((await scheduler.runSlice()).callbacks,0);
});

test('RConnection cancel, close and server shutdown suppress queued notifications',async t=>{
  const {api,es,cpu,des,scheduler,result,wait}=await fixture(t);
  des.initBuf8(read,8);
  es(12,connection,read,status,0);
  es(51,connection,0,second);
  assert.equal(es(24,connection),0);
  assert.equal(result(),-3);
  await wait(0,second);
  for(const action of [24,46,0]){
    es(12,connection,read,status,0);
    es(45,connection);
    if(action)assert.equal(es(action,connection),0);
    else assert.equal(api.close(cpu.u32(server)),true);
    assert.equal(result(),-3);
    assert.equal((await scheduler.runSlice()).callbacks,0);
    assert.equal(cpu.u32(read),0x30000000);
    if(action===46){
      assert.equal(es(57,connection,option),-8);
      es(12,connection,read,status,0);
      assert.equal(result(),-8);
      assert.equal(es(41,connection,server,inet),0);
    }
    if(action)assert.equal(es(50,connection),0);
  }
});

test('offline RConnection reports no bearer and never queues progress',async t=>{
  const {es,cpu,result,scheduler}=await fixture(t,null);
  cpu.u32(status+4,3);
  assert.equal(es(12,connection,read,status,0),0);
  assert.equal(result(),-18);
  assert.equal(cpu.u32(status+4),1);
  assert.equal(es(24,connection),0);
  assert.equal(es(57,connection,option),0);
  assert.deepEqual([0,4].map(i=>cpu.u32(option+i)),[0,0]);
  assert.equal(es(51,connection,0,second),0);
  assert.equal(result(second),-18);
  assert.equal((await scheduler.runSlice()).callbacks,0);
});

test('RConnection reports wire bytes for its sockets, cancels a pending count and resets on restart',async t=>{
  const {es,cpu,des,ip,wait,result}=await fixture(t);
  const stats=async(expected:number[])=>{
    assert.equal(es(16,connection,sent,received,status),0);
    await wait();
    assert.deepEqual([cpu.u32(sent+8),cpu.u32(received+8)],expected);
  };
  es(16,connection,sent,received,status);
  await wait(-18);
  assert.equal(es(50,connection),0);
  await stats([0,0]);
  es(16,connection,sent,received,status);
  es(15,connection);
  assert.equal(result(),-3);
  assert.equal(es(121,resolver,server,inet,17,connection),0);
  assert.equal(es(126,resolver,name,entry),0);
  ip(14,address,entry+528);es(259,address,80);
  assert.equal(es(212,socket,server,inet,1,6,connection),0);
  es(232,socket,address,status);
  await wait();
  des.write8(write,get);
  es(221,socket,write,status);
  await wait();
  es(225,socket,7,1,option);
  const bytes=cpu.u32(option);
  assert(bytes>3);
  await stats([get.length,bytes]);
  es(214,socket,read,status);
  await wait();
  await stats([get.length,bytes]);
  es(45,connection);es(50,connection);
  await stats([0,0]);
});

test('fragmented POST, binary data, pending read, short transfers, peek and EOF use guest descriptors',async t=>{
  const {api,es,cpu,des,wait,calls,connect}=await fixture(t);
  await connect();
  des.write8(write,'POST /test HTTP/1.1\r\nHost: example.test\r\nContent-Length: 3\r\n\r\nA');
  assert.equal(es(218,socket,write,0,status,sent),0);
  await wait();
  assert.equal(cpu.u32(sent+8),des.read8(write).length);
  assert.equal(calls.length,0);
  des.initBuf8(read,7);
  assert.equal(es(204,socket,read,0,status,received),0);
  des.write8(write,'\0\xff');
  es(221,socket,write,second);
  await wait(0,second);
  assert.equal(cpu.u32(status),pending,'HTTP completion must not directly write to the guest');
  assert.equal(calls.length,1);
  assert.equal(calls[0].url,'http://example.test/test');
  assert.deepEqual([...calls[0].body],[65,0,255]);
  await wait();
  assert.equal(cpu.u32(received+8),7);
  let wire=des.read8(read);
  assert.equal(wire,'HTTP/1.');
  assert.equal(es(225,socket,7,1,option),0);
  const remaining=cpu.u32(option);
  es(216,socket,read,1,status,received);
  await wait();
  assert.equal(des.read8(read),'1 200 O');
  es(225,socket,7,1,option);
  assert.equal(cpu.u32(option),remaining);
  des.initBuf8(read,256);
  es(214,socket,read,status);
  await wait();
  wire+=des.read8(read);
  assert.equal(wire,'HTTP/1.1 200 OK\r\nContent-Length: 3\r\nConnection: close\r\n\r\n\0\xff*');
  es(204,socket,read,0,status,received);
  await wait(-25);
  assert.equal(cpu.u32(received+8),0);
  assert.equal(des.read8(read),'');
  assert.equal(await api.wait(status),false);
  es(217,socket,write,0,status);
  await wait(-36);
  assert.equal(calls.length,1);
});

test('cancel before dispatch suppresses resolution, connect, write and read without reviving old events',async t=>{
  const {es,ip,cpu,des,result,scheduler,wait,calls}=await fixture(t);
  es(120,resolver,server,inet,6);
  es(127,resolver,name,entry,status);
  es(125,resolver);
  assert.equal(result(),-3);
  assert.equal(cpu.u32(entry),0x30000000);
  es(126,resolver,name,entry);
  ip(14,address,entry+528);es(259,address,80);
  des.write16(name,'tcp');
  assert.equal(es(210,socket,server,name),0);
  es(232,socket,address,status);es(203,socket);
  assert.equal(result(),-3);
  es(232,socket,address,status);await wait();
  des.write8(write,get);
  es(221,socket,write,status);es(200,socket);
  assert.equal(result(),-3);
  es(214,socket,read,status);es(195,socket);
  assert.equal(result(),-3);
  assert.equal((await scheduler.runSlice()).callbacks,0);
  assert.deepEqual(calls,[]);
  assert.equal(es(231,socket,4,1,0),0);
  es(214,socket,read,status);
  await wait(-1000);
  assert.equal(es(231,socket,5,1,0),0);
  es(221,socket,write,status);
  es(214,socket,read,second);
  await wait(0,second);
  assert.equal(result(),0);
  assert.equal(calls.length,1);
});

test('closing or aborting requests rejects late replies even after handle reuse',async t=>{
  let resolve!:(value:typeof response)=>void;
  const {api,es,des,cpu,scheduler,result,wait,calls,connect}=await fixture(t,()=>new Promise(done=>{resolve=done;}));
  await connect();
  for(const action of [239,219,0]){
    des.write8(write,get);des.write8(read,'unchanged');
    es(221,socket,write,status);await wait();
    es(214,socket,read,status);
    const request=calls.at(-1)!;
    assert.equal(request.signal.aborted,false);
    if(action)es(action,socket);
    else api.close(cpu.u32(server));
    assert.equal(request.signal.aborted,true);
    assert.equal(result(),-3);
    if(action){
      es(219,socket);es(122,resolver);
      await connect();
    }
    resolve(response);
    await Promise.resolve();
    await scheduler.runSlice();
    assert.equal(des.read8(read),'unchanged');
  }
});

test('HTTP-only bridge rejects mismatched, raw, tunneled or pipelined requests and unsupported transports',async t=>{
  const {es,des,calls,connect,wait}=await fixture(t);
  assert.equal(es(211,socket,server,inet,2,17),-5);
  assert.equal(es(211,socket,server,inet,1,17),-5);
  for(const raw of ['GET / HTTP/1.1\r\nHost: wrong.test\r\n\r\n','\x16\x03\x01',
      'CONNECT example.test:443 HTTP/1.1\r\n\r\n',get+get]){
    await connect();
    des.write8(write,raw);
    es(221,socket,write,status);await wait(-5);
    es(214,socket,read,status);await wait(-5);
    es(219,socket);es(122,resolver);
  }
  assert.deepEqual(calls,[]);
});

test('HTTP callback failure is reported to an active read in the scheduler',async t=>{
  const {es,des,cpu,scheduler,wait,result,connect}=await fixture(t,async()=>{throw Error('disabled');});
  await connect();
  des.write8(write,get);
  es(204,socket,read,0,status,received);
  es(217,socket,write,0,second);
  await wait(0,second);
  assert.equal(cpu.u32(status),pending);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.equal(result(),-34);
  assert.equal(cpu.u32(received+8),0);
});
