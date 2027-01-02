import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {ConnMon} from '../src/core/symbian/connmon';
import {Descriptors} from '../src/core/symbian/descriptors';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const monitor=RAM_BASE+256,second=monitor+48,stack=second+48,status=stack+16;
const count=status+8,id=count+4,sub=id+4,buffer=sub+4;

async function fixture(online=true){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const network={active:false};
  let handle=100;
  const api=new ConnMon(cpu,des,()=>++handle,online,()=>network.active,0xa0123456);
  cpu.reg(13,stack);
  function call(n:number,...args:number[]){
    args.forEach((arg,i)=>i<4?cpu.reg(i,arg):cpu.u32(stack+(i-4)*4,arg));
    return api.call(n);
  }
  function request(n:number,...args:number[]){
    cpu.u32(status,0x80000001);cpu.u32(status+4,3);
    assert.equal(call(n,monitor,...args,status),0);
    assert.equal(cpu.u32(status+4),1);
    return cpu.u32(status)|0;
  }
  des.initBuf8(buffer,444);
  assert.equal(call(10,monitor),0);
  return {cpu,des,network,call,request};
}

test('ConnMon separates IAP availability from live ESock connections and snapshots each monitor',async()=>{
  const {cpu,des,network,call,request}=await fixture();
  const handle=cpu.u32(monitor);
  assert.equal(call(10,monitor),0);
  assert.equal(cpu.u32(monitor),handle);
  assert.equal(request(14,0,0,403,buffer),0);
  assert.deepEqual([cpu.u32(buffer+8),cpu.u32(buffer+12)],[1,1]);
  assert.equal(request(7,count),0);
  assert.equal(cpu.u32(count),0);
  network.active=true;
  assert.equal(call(18,monitor,1,id,sub),-6);
  assert.equal(request(7,count),0);
  assert.equal(cpu.u32(count),1);
  assert.equal(call(10,second),0);
  assert.equal(call(18,second,1,id,sub),-6);
  assert.equal(call(18,monitor,0,id,sub),-6);
  assert.equal(call(18,monitor,1,id,sub),0);
  assert.deepEqual([cpu.u32(id),cpu.u32(sub)],[1,0]);
  for(const attribute of [102,103]){
    assert.equal(request(5,1,0,attribute,buffer),0);
    assert.equal(cpu.u32(buffer),1);
  }
  assert.equal(request(5,1,0,599,buffer),-5);
  assert.equal(request(5,1,1,102,buffer),-1);
  des.initBuf8(buffer,44);
  assert.equal(request(14,1,0,401,buffer),0);
  assert.deepEqual([cpu.u32(buffer+8),cpu.u32(buffer+12)],[1,0xa0123456]);
  network.active=false;
  assert.equal(call(18,monitor,1,id,sub),-1);
  assert.equal(request(5,1,0,102,buffer),-1);
  assert.equal(call(9,monitor),0);
  assert.equal(cpu.u32(monitor),0);
  assert.equal(request(7,count),-8);
  assert.equal(call(18,monitor,1,id,sub),-8);
  assert.equal(call(10,monitor),0);
  assert.notEqual(cpu.u32(monitor),handle);
});

test('ConnMon reports no WLAN SSIDs or offline IAPs and respects the package capacity',async()=>{
  for(const online of [false,true]){
    const {cpu,des,request}=await fixture(online);
    const wlan=2000004,lan=2000005;
    assert.equal(request(14,wlan,0,402,buffer),0);
    assert.equal(des.read8(buffer).length,444);
    assert.equal(cpu.u32(buffer+8),0);
    for(let i=0;i<10;i++)assert.equal(des.read8(buffer+12+i*44),'');
    for(const bearer of [wlan,lan,0]){
      assert.equal(request(14,bearer,0,403,buffer),0);
      assert.equal(des.read8(buffer).length,104);
      assert.equal(cpu.u32(buffer+8),Number(online&&bearer!==wlan));
    }
    des.initBuf8(buffer,103);
    des.write8(buffer,'unchanged');
    assert.equal(request(14,0,0,403,buffer),-9);
    assert.equal(request(14,0,0,999,buffer),-5);
    assert.equal(des.read8(buffer),'unchanged');
    cpu.u32(buffer,0);
    assert.equal(request(14,0,0,403,buffer),-6);
  }
});
