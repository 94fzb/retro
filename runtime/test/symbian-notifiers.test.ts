import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {ActiveScheduler} from '../src/core/symbian/active';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Notifiers} from '../src/core/symbian/notifiers';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const notifier=RAM_BASE+256,stack=notifier+32,active=stack+16,status=active+4,table=active+32;
const uuid=table+32,params=uuid+32,response=params+64,socket=response+560;
const selection=0x100069d1;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  cpu.reg(13,stack);
  const des=new Descriptors(cpu);
  const messages:string[]=[];
  let handle=100;
  const api=new Notifiers(cpu,des,()=>++handle,message=>messages.push(message));
  function call(library:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    args.slice(4).forEach((v,i)=>cpu.u32(stack+4*i,v));
    return api.call(library,n);
  }
  const bt=(n:number,...args:number[])=>call('bluetooth.dll',n,...args);
  const ext=(n:number,...args:number[])=>call('btextnotifiers.dll',n,...args);
  const notify=(n:number,...args:number[])=>call('euser.dll',n,notifier,...args);
  return {api,cpu,des,messages,bt,ext,notify,call};
}

test('RSdp is unavailable offline and probing the server does not prompt for a device',async()=>{
  const {cpu,call,messages}=await setup();
  for(const constructor of [141,142]){
    cpu.fill(socket,0xaa,8);
    assert.equal(call('sdpdatabase.dll',constructor,socket),socket);
    assert.equal(call('sdpdatabase.dll',140,socket),-18);
    assert.equal(cpu.u32(socket),0);
    assert.equal(cpu.u32(socket+4),0xaaaaaaaa);
  }
  assert.deepEqual(messages,[]);
});

test('Bluetooth values use the EABI padded UUID and empty device selection/response layouts',async()=>{
  const {cpu,des,bt,ext,messages}=await setup();
  cpu.fill(uuid,0xaa,32);
  assert.equal(bt(231,uuid,0x1105),uuid);
  assert.equal(Buffer.from(cpu.read(uuid,16)).toString('hex'),'0000110500001000800000805f9b34fb');
  assert.equal(cpu.u32(uuid+16),0xaaaaaaaa);
  cpu.fill(params,0xaa,64);
  assert.equal(ext(22,params),params);
  assert.equal(ext(17,params),0);
  assert.equal(ext(21,params,uuid),0);
  assert.equal(ext(17,params),1);
  assert.equal(ext(19,params),0);
  assert.equal(ext(20,params),params+12);
  cpu.u32(uuid+16,42); // Padding must not affect comparisons.
  assert.equal(bt(289,uuid,params+12),0);
  bt(231,uuid,0x1106);
  assert.equal(bt(289,uuid,params+12),1);
  assert.equal(cpu.u32(params+52),0xaaaaaaaa);
  cpu.fill(response,0xaa,560);
  assert.equal(ext(14,response),response);
  assert.equal(ext(27,response),response);
  assert.equal(ext(25,response),0);
  assert.equal(ext(26,response),0);
  assert.equal(ext(13,response),0);
  assert.equal(des.read16(ext(24,response)!), '');
  assert.equal(cpu.u32(response+12),248);
  assert.equal(cpu.u32(response+544),0xaaaaaaaa);
  assert.equal(bt(44,socket),socket);
  assert.equal(cpu.u32(socket+8),0x101);
  assert.equal(des.read8(socket).length,28);
  cpu.write(uuid,[1,2,3,4,5,6]);
  assert.equal(bt(13,socket,uuid),0);
  assert.deepEqual([...cpu.read(socket+16,6)],[1,2,3,4,5,6]);
  assert.deepEqual(messages,[]);
});

test('RNotifier device selection dispatches one cancelled RunL and never produces a device',async()=>{
  const {api,cpu,ext,notify,messages}=await setup();
  const results:number[]=[];
  const scheduler=new ActiveScheduler(cpu,async (fn,self)=>{
    assert.deepEqual([fn,self],[0x1234,active]);
    results.push(cpu.u32(self+4)|0);
    return 0;
  });
  await scheduler.call(1091,active,0);
  cpu.u32(active,table);
  cpu.u32(table+16,0x1234);
  await scheduler.call(424,active);
  assert.equal(notify(1434),notifier);
  assert.equal(notify(1432),0);
  const handle=cpu.u32(notifier);
  assert.ok(handle);
  assert.equal(notify(1432),-14);
  ext(22,params);
  ext(14,response);
  const original=cpu.read(response,544).slice();
  assert.deepEqual(messages,[]);
  cpu.u32(status,0x80000001);
  cpu.u32(status+4,2);
  assert.equal(notify(1428,status,selection,params,response),0);
  assert.equal(cpu.u32(status+4),0);
  await scheduler.call(1090,active);
  assert.equal((await scheduler.runSlice()).callbacks,1);
  assert.deepEqual(results,[-3]);
  assert.equal(ext(25,response),0);
  assert.deepEqual(cpu.read(response,544),original);
  assert.equal(notify(1425,selection),0);
  assert.equal(notify(1430),0);
  assert.equal(cpu.u32(notifier),0);
  assert.equal(api.close(handle),false);
  assert.deepEqual(messages,['蓝牙不可用，未发送。']);
});

test('RNotifier rejects unrelated and closed sessions without showing guest strings or clearing EActive',async()=>{
  const {cpu,api,notify,messages}=await setup();
  notify(1435);
  assert.equal(notify(1432),0);
  assert.equal(notify(1424,selection,1,params,response),-5);
  cpu.u32(status+4,3);
  assert.equal(notify(1429,status,selection,1,params,response),0);
  assert.equal(cpu.u32(status)|0,-5);
  assert.equal(cpu.u32(status+4),1);
  assert.equal(notify(1431,0,0,0,0,0,status),0);
  assert.equal(cpu.u32(status)|0,-3);
  assert.equal(notify(2064,status,selection,params,response),0);
  assert.equal(cpu.u32(status)|0,-5);
  assert.deepEqual(messages,[]);
  assert.equal(notify(1429,status,1,selection,params,response),0);
  assert.equal(cpu.u32(status)|0,-3);
  assert.equal(api.close(cpu.u32(notifier)),true);
  assert.equal(notify(1428,status,selection,params,response),0);
  assert.equal(cpu.u32(status)|0,-8);
  assert.deepEqual(messages,['蓝牙不可用，未发送。']);
});
