import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Descriptors} from '../src/core/symbian/descriptors';
import {InetProtUtil} from '../src/core/symbian/inetprotutil';
import {OfflineHttp} from '../src/core/symbian/offline-http';
import {StringPools} from '../src/core/symbian/string-pools';
import type {SocketNetwork} from '../src/core/symbian/http-sockets';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const session=RAM_BASE+0x100,other=session+8,tx=other+8,request=tx+8,method=request+8;
const callback=method+8,uri=callback+16,src=uri+64,sp=src+256;
const url='https://example.invalid/help?test=1';

const sender=sp+48,part=sender+32,reply=part+64;
async function setup(http?:SocketNetwork['http']){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const allocate=(size:number)=>heap.alloc(size),free=(p:number)=>heap.free(p,0);
  const leave=(reason:number)=>{throw Error('Leave '+reason);};
  const inet=new InetProtUtil(cpu,des,allocate,free,()=>1,()=>assert.fail(),leave);
  const strings=new StringPools(cpu,des,allocate,free);
  const events:number[]=[];
  const reads:number[]=[];
  let action:undefined|(()=>void);
  const invoke=async(address:number,self:number,handle:number,event:number)=>{
    if(self===sender){
      reads.push(address);
      if(address===50){
        cpu.u32(handle,0x10000003);
        cpu.u32(handle+4,part);
        return 1;
      }
      if(address===51){cpu.fill(part,0,3);return 0;}
      if(address===52)return 3;
      assert.fail('unexpected upload slot');
    }
    assert.equal(address,42);
    assert.equal(self,callback);
    assert.equal(handle,cpu.u32(tx));
    assert.equal(cpu.u32(event+4),0x1000a441);
    assert.equal(cpu.u32(event+8),0);
    events.push(cpu.u32(event)|0);
    action?.();
    return 0;
  };
  const api=new OfflineHttp(cpu,des,strings,inet,allocate,free,invoke,leave,http,(_,slot)=>100+slot);
  const scheduler=new ActiveScheduler(cpu,invoke);
  const call=(n:number,...args:number[])=>{
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.u32(sp,args[4]??0);
    return api.call(n,scheduler);
  };
  cpu.reg(13,sp);
  cpu.u32(callback,callback+4);cpu.u32(callback+4,42);
  des.initBuf8(src,200);
  const open=(address=url,methodIndex?:number)=>{
    call(57,session);
    des.write8(src,address);
    cpu.reg(0,uri);cpu.reg(1,src);
    assert.equal(inet.call('inetprotutil.dll',22),0);
    const pool=call(202,session)!;
    cpu.u32(tx,methodIndex===undefined?call(48,session,uri,callback)!:
      call(48,session,uri,callback,pool,strings.tableToken(pool,strings.httpTable(),methodIndex)!)!);
    assert.ok(cpu.u32(tx));
  };
  async function drain(){
    await scheduler.runSlice();
    await new Promise(resolve=>setImmediate(resolve));
    await scheduler.runSlice();
  }
  return {cpu,api,des,strings,heap,call,scheduler,events,open,reads,drain,onEvent:(fn:()=>void)=>{action=fn;}};
}

const target='http://example.test/a?q=1';
const body=Uint8Array.of(0,128,255);
test('the HTTP ECom filter is bound to one live session and leaves challenges unanswered',async()=>{
  let attempts=0;
  const {open,call,api,cpu,heap,scheduler,events,drain}=await setup(async req=>{
    attempts++;
    assert.ok(!Object.keys(req.headers).some(name=>/authorization/i.test(name)));
    return {status:401,bytes:new Uint8Array(),headers:[['WWW-Authenticate','Basic realm="offline"']]};
  });
  cpu.u32(part,session);cpu.u32(part+4,callback);
  assert.throws(()=>api.installAuthentication(4,part,scheduler),/Leave -8/);
  open(target);
  assert.throws(()=>api.installAuthentication(8,part,scheduler),/Leave -6/);
  assert.throws(()=>api.installAuthentication(4,part,new ActiveScheduler(cpu,async()=>0)),/Leave -8/);
  const filter=api.installAuthentication(4,part,scheduler);
  assert.equal(cpu.u32(filter+4),filter);
  assert.throws(()=>api.installAuthentication(4,part,scheduler),/Leave -11/);
  cpu.fill(part,0,8);
  call(131,tx);
  await drain();
  assert.equal(attempts,1);
  assert.deepEqual(events,[4,6,9]);
  cpu.u32(reply,call(222,tx)!);
  assert.equal(call(205,reply),401);
  call(54,session);
  assert.equal(heap.allocations.size,1);
});

test('HTTP/TCP keeps the origin status, a borrowed response body and callback order until release',async()=>{
  for(const status of [200,403]){
    const calls:Parameters<SocketNetwork['http']>[0][]=[];
    const {open,call,api,cpu,heap,scheduler,events,drain}=await setup(async req=>{
      calls.push(req);return {status,bytes:body,headers:[['Content-Type','text/plain']]};
    });
    open(target);
    call(131,tx);
    await drain();
    assert.equal(calls.length,1);
    assert.equal(calls[0].url,target);
    assert.equal(calls[0].method,'GET');
    assert.deepEqual(events,[4,5]);
    cpu.u32(reply,call(222,tx)!);
    assert.equal(call(205,reply),status);
    assert.equal(call(199,reply),1);
    const data=call(198,reply)!;
    assert.equal(cpu.u32(cpu.u32(data)),100);
    const invoke=(slot:number)=>{
      cpu.reg(0,data);cpu.reg(1,part);
      return api.supplier(slot,scheduler);
    };
    assert.equal(invoke(2),body.length);
    for(let i=0;i<2;i++){
      assert.equal(invoke(0),1);
      assert.equal(cpu.u32(part),0x10000003);
      assert.deepEqual([...cpu.read(cpu.u32(part+4),3)],[0,128,255]);
    }
    assert.equal(invoke(3),-5);
    invoke(1);invoke(1);
    await scheduler.runSlice();
    assert.deepEqual(events,[4,5,6,status===200?8:9]);
    call(54,session);
    assert.equal(heap.allocations.size,1);
  }
});

test('HTTP/TCP snapshots the guest POST supplier before ReleaseData, HEAD and 204 skip body events',async()=>{
  for(const methodIndex of [5,3]){
    const calls:Parameters<SocketNetwork['http']>[0][]=[];
    const {open,call,cpu,heap,events,drain,reads}=await setup(async req=>{
      calls.push(req);return {status:methodIndex===5?204:200,bytes:body};
    });
    open(target,methodIndex);
    if(methodIndex===5){
      cpu.u32(request,call(220,tx)!);
      cpu.u32(sender,sender+4);
      for(let slot=0;slot<3;slot++)cpu.u32(sender+4+4*slot,50+slot);
      cpu.write(part,body);
      call(42,request,sender);
    }
    call(306,tx);
    await drain();
    assert.equal(calls.length,1);
    assert.equal(calls[0].method,methodIndex===5?'POST':'HEAD');
    assert.deepEqual(calls[0].body,methodIndex===5?body:new Uint8Array());
    assert.deepEqual(reads,methodIndex===5?[50,51]:[]);
    assert.deepEqual(events,[4,6,8]);
    cpu.u32(reply,call(222,tx)!);
    assert.equal(call(199,reply),0);
    call(54,session);
    assert.equal(heap.allocations.size,1);
  }
});

test('HTTP/TCP aborts pending transports on cancel, close, replacement and process shutdown',async()=>{
  for(const end of ['cancel','close','retry','dispose']){
    const result=Promise.withResolvers<{status:number;bytes:Uint8Array<ArrayBuffer>}>();
    const signals:AbortSignal[]=[];
    const {open,call,api,events,drain,heap}=await setup(async req=>{
      signals.push(req.signal);
      return signals.length===1?result.promise:{status:204,bytes:new Uint8Array()};
    });
    open(target);
    call(131,tx);
    await drain();
    if(end==='dispose')api.dispose();
    else call(end==='close'?129:end==='retry'?131:130,tx);
    assert.equal(signals[0].aborted,true);
    result.resolve({status:200,bytes:body});
    await drain();
    assert.deepEqual(events,end==='retry'?[4,6,8]:[]);
    call(54,session);
    assert.equal(heap.allocations.size,1);
  }
});

test('a full scheduler can still accept the pending HTTP result and re-enter the correct guest',async()=>{
  const result=Promise.withResolvers<{status:number;bytes:Uint8Array<ArrayBuffer>}>();
  const {open,call,events,drain,scheduler,heap}=await setup(()=>result.promise);
  open(target);
  call(131,tx);
  await drain();
  for(let n=0;n<255;n++)scheduler.schedule(10000,async()=>{});
  assert.throws(()=>scheduler.schedule(0,async()=>{}));
  result.resolve({status:204,bytes:new Uint8Array()});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events,[]);
  await scheduler.runSlice(20,0);
  assert.deepEqual(events,[4,6,8]);
  call(54,session);
  assert.equal(heap.allocations.size,1);
});

test('HTTP/TCP never treats a proxy rejection, unsupported method or URL as an origin response',async()=>{
  for(const [address,methodIndex] of [[url,2],[target,4],['http://user:pw@host/a',2],[target,2]] as const){
    let calls=0;
    const {open,call,events,drain,heap}=await setup(async()=>{calls++;throw Error('proxy rejected');});
    open(address,methodIndex);
    call(131,tx);
    await drain();
    assert.equal(calls,Number(methodIndex===2&&address===target));
    assert.deepEqual(events,[-34,9]);
    call(54,session);
    assert.equal(heap.allocations.size,1);
  }
});

test('HTTP/TCP sessions share the thread vocabulary but keep independent properties',async()=>{
  const {call,des,heap,strings,api,scheduler}=await setup();
  des.write8(src,'WSP');
  assert.throws(()=>call(55,session,src),/Leave -5/);
  des.write8(src,'HTTP/TCP');
  assert.equal(call(55,session,src),0);
  assert.throws(()=>call(57,session),/Leave -14/);
  assert.throws(()=>call(58,session),/Leave -18/);
  assert.equal(call(57,other),0);
  const pool=call(202,session)!;
  assert.ok(pool);
  assert.equal(pool,call(202,other));
  assert.notEqual(call(203,session),call(203,other));
  assert.equal(call(59),call(297));
  assert.equal(call(54,other),0);
  assert.ok(strings.tableToken(pool,call(59)!,2));
  api.closeThread(scheduler);
  assert.equal(strings.tableToken(pool,call(59)!,2),undefined);
  assert.equal(heap.allocations.size,1); // static table
});

test('HTTP request owns a URI snapshot, defaults to GET and reports asynchronous failure without a response',async()=>{
  const {open,des,call,cpu,strings,scheduler,events,heap}=await setup();
  open();
  des.write8(src,'cleared');
  cpu.u32(request,call(220,tx)!);
  assert.equal(des.read8(call(200,request)!+56),url);
  assert.equal(call(201,method,request),method);
  assert.equal(cpu.u32(method+4),strings.tableToken(call(202,session)!,call(59)!,2));
  assert.equal(call(221,tx),cpu.u32(session));
  assert.equal(call(131,tx),0);
  assert.deepEqual(events,[]);
  await scheduler.runSlice();
  assert.deepEqual(events,[-34,9]);
  assert.equal(call(129,tx),0);
  assert.equal(call(129,tx),0);
  assert.equal(call(54,session),0);
  assert.equal(heap.allocations.size,1);
});

test('closing or cancelling inside a failure callback suppresses the stale terminal notification',async()=>{
  for(const operation of [129,130,54]){
    const {open,call,scheduler,events,onEvent,heap}=await setup();
    open();
    onEvent(()=>call(operation,operation===54?session:tx));
    call(131,tx);
    await scheduler.runSlice();
    assert.deepEqual(events,[-34]);
    call(54,session);
    assert.equal(heap.allocations.size,1);
  }
});

test('cancel before dispatch permits a retry and closing a session discards all pending work',async()=>{
  const {open,call,scheduler,events,heap}=await setup();
  open();
  call(131,tx);
  call(130,tx);
  await scheduler.runSlice();
  assert.deepEqual(events,[]);
  call(306,tx);
  await scheduler.runSlice();
  assert.deepEqual(events,[-34,9]);
  call(306,tx);
  call(54,session);
  await scheduler.runSlice();
  assert.deepEqual(events,[-34,9]);
  assert.equal(heap.allocations.size,1);
});
