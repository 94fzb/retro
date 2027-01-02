import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Etel} from '../src/core/symbian/etel';
import {simulatedPhone} from '../src/core/symbian/telephony';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const server=RAM_BASE+0x80,phone=server+16,line=phone+32,out=line+32;
const name=out+16,info=name+284,details=info+284;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  let handle=1,top=RAM_BASE+4096;
  const service=new Etel(cpu,des,()=>handle++,n=>{const p=top;top+=n;return p;},(_,n)=>n);
  function call(n:number,a:number,b=0,c=0){
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
    return service.call(n);
  }
  cpu.fill(server,0xa5,details+276-server);
  des.initBuf16(name,128);
  const text=(s:string)=>{des.write16(name,s);return name;};
  assert.equal(call(30,server),server);
  assert.equal(call(116,phone),phone);
  assert.equal(call(103,line),line);
  assert.equal(cpu.u32(server+4),0xa5a5a5a5);
  for(const p of [phone,line])assert.equal(cpu.u32(p+20),0xa5a5a5a5);
  assert.equal(call(29,server,32),0);
  return {cpu,des,service,call,text};
}

test('ETel PhoneTsy enumerates one idle Voice1 line and no calls through SDK-sized outputs',async()=>{
  const {cpu,des,service,call,text}=await setup();
  assert.equal(call(167,server,out),0);
  assert.equal(cpu.u32(out),0);
  assert.equal(call(168,server,text('phonetsy.tsy')),0);
  assert.equal(call(167,server,out),0);
  assert.equal(cpu.u32(out),1);
  assert.equal(call(166,server,0,info),0);
  assert.equal(cpu.u32(info),3);
  assert.equal(des.read16(info+4),'DefaultPhone');
  assert.deepEqual([268,272,276].map(i=>cpu.u32(info+i)),[1,0,0xa5a5a5a5]);
  assert.equal(call(113,phone,server,info+4),0);
  cpu.fill(out,0xa5,12);
  for(const ordinal of [108,109])assert.equal(call(ordinal,out),out);
  assert.equal(cpu.u32(out),0xa5a5a5a5);
  assert.equal(call(261,phone,out),0);
  assert.deepEqual([0,4].map(i=>cpu.u32(out+i)),[1,0xa5a5a5a5]);
  assert.equal(call(262,phone,out),0);
  assert.deepEqual([0,4,8].map(i=>cpu.u32(out+i)),[1,1,0xa5a5a5a5]);
  assert.equal(call(257,phone,out),0);
  assert.equal(cpu.u32(out),1);
  assert.equal(call(256,phone,0,details),0);
  assert.deepEqual([0,4,272].map(i=>cpu.u32(details+i)),[simulatedPhone.status,4,0xa5a5a5a5]);
  assert.equal(des.read16(details+8),'Voice1');
  assert.equal(call(98,line,phone,details+8),0);
  for(const [ordinal,value] of [[246,0],[247,1],[253,4],[255,1]]){
    assert.equal(call(ordinal,line,out),0);
    assert.equal(cpu.u32(out),value);
  }
  assert.equal(call(245,line,0,details),-1);
  assert.equal(call(170,server,text('PHONETSY')),-14);
  assert.equal(call(99,line),0);
  assert.equal(call(114,phone),0);
  assert.equal(call(170,server,name),0);
  assert.equal(service.close(cpu.u32(server)),true);
  assert.equal(call(167,server,out),-8);
});

test('ETel errors preserve outputs, stale subsessions cannot survive a close and reopen',async()=>{
  const {cpu,service,call,text}=await setup();
  assert.equal(call(29,server,32),-14);
  assert.equal(call(168,server,text('unknown.tsy')),-1);
  assert.equal(call(113,phone,server,text('DefaultPhone')),-1);
  assert.equal(call(168,server,text('PhoneTsy')),0);
  assert.equal(call(168,server,name),-11);
  assert.equal(call(166,server,1,info),-1);
  assert.equal(cpu.u32(info),0xa5a5a5a5);
  assert.equal(call(113,phone,server,text('Missing')),-1);
  assert.equal(call(113,phone,server,text('DefaultPhone')),0);
  assert.equal(call(256,phone,-1,details),-1);
  assert.equal(cpu.u32(details),0xa5a5a5a5);
  assert.equal(call(98,line,phone,text('Fax')),-1);
  assert.equal(call(98,line,phone,text('Voice1')),0);
  assert.equal(call(98,line,phone,name),-14);
  const id=cpu.u32(server);
  assert.equal(service.close(id),true);
  assert.equal(service.close(id),false);
  assert.equal(call(29,server,32),0);
  assert.notEqual(cpu.u32(server),id);
  assert.equal(call(246,line,out),-8);
  assert.equal(call(257,phone,out),-8);
  assert.equal(call(261,phone,out),-8);
  assert.equal(call(262,phone,out),-8);
  assert.equal(cpu.u32(out),0xa5a5a5a5);
  assert.equal(call(99,line),0);
  assert.equal(call(114,phone),0);
  assert.equal(call(168,server,text('phonetsy')),0);
  assert.equal(call(97,line,server,text('DefaultPhone::Voice1')),0);
  assert.equal(call(95,line),undefined); // No incoming-call notifications.
});
