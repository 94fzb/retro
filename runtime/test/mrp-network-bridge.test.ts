// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {MrpVM} from '../src/core/mrp/vm';
import {wapPageText} from '../src/core/mrp/wap';
import type {DatagramRequest} from '../src/core/handset/datagram';
import {app} from './mrp-fixture';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const settle=()=>new Promise<void>(resolve=>setImmediate(resolve));
const encode=(s:string)=>new TextEncoder().encode(s);
async function setup(host:Record<string,unknown>,platform=1) {
  const texts:string[]=[],logs:string[]=[];
  const vm=await MrpVM.create(await wasm,{
    text(text:string){texts.push(text);return {width:0,height:0,rgba:new Uint8Array()};},
    log(message:string){logs.push(message);},...host,
  });
  await vm.load(app(240,320,platform));
  const c=vm.cpu;
  const api=(code:number,...args:number[])=>{
    const sp=RAM_BASE+c.size-64;c.reg(13,sp);
    args.forEach((value,index)=>index<4?c.reg(index,value):c.u32(sp+(index-4)*4,value));
    return vm.api(code);
  };
  const press=async(key:number)=>{await vm.key(key,true);await vm.key(key,false);};
  return {vm,c,api,press,texts,logs};
}

for(const platform of [1,2])test('datagrams use the guest byte order, slot '+platform,async()=>{
  const reply=Promise.withResolvers<Uint8Array<ArrayBuffer>>();
  const calls:DatagramRequest[]=[];
  const {vm,c,api}=await setup({
    datagram:(request:DatagramRequest)=>{calls.push(request);return reply.promise;},
    http:async()=>{throw new Error('wrong transport');},
  },platform);
  assert.equal(await api(0x144,0,0),0);
  const ip=await api(0x14c,vm.putString('service.example'),0);
  assert(ip>0);
  const udp=await api(0x150,1,1),tcp=await api(0x150,0,0);
  assert(udp>0&&tcp>0&&udp!==tcp);
  assert.equal(await api(0x150,1,0),-1);
  assert.equal(await api(0x154,udp,ip,6009,1),-1);
  const p=vm.allocate(32),addr=p+16,port=p+20;
  c.fill(p,0x55,32);
  c.write(p,Uint8Array.of(0,128,255));
  const send=(fd=udp,length=3)=>api(0x168,fd,p,length,ip,6009);
  const receive=(fd=udp,length=2)=>api(0x160,fd,p,length,addr,port);
  assert.equal(await send(tcp),-1);
  assert.equal(await receive(tcp),-1);
  assert.equal(await api(0x164,udp,p,3),-1);
  assert.equal(await api(0x15c,udp,p,3),-1);
  assert.equal(await send(udp,4097),-1);
  assert.equal(await api(0x168,udp,p,3,ip,0),-1);
  assert.equal(await send(),3);
  c.fill(p,0x55,3);
  assert.equal(await send(),0);
  assert.equal(await receive(),0);
  await settle();
  assert.equal(calls.length,1);
  assert.equal(calls[0].host,'service.example');
  assert.equal(calls[0].port,6009);
  assert.deepEqual([...calls[0].bytes],[0,128,255]);
  reply.resolve(Uint8Array.of(254,0,255));await settle();
  assert.equal(await send(),0);
  assert.equal(await receive(udp,0),0);
  assert.equal(await api(0x160,udp,p,3,addr,addr+3),-1);
  assert.equal(await api(0x160,udp,p,3,p+1,port),-1);
  assert.equal(await api(0x160,udp,p,3,addr,p+2),-1);
  assert.equal(await api(0x160,udp,p,3,0,port),-1);
  await assert.rejects(api(0x160,udp,p,3,addr,RAM_BASE+c.size-1),/越界/);
  await assert.rejects(api(0x160,udp,0,3,addr,port),/越界/);
  assert(c.read(p,32).every(v=>v===0x55));
  assert.equal(await receive(),2);
  assert.deepEqual([...c.read(p,3)],[254,0,0x55]);
  assert.equal(c.u32(addr),ip);assert.equal(c.u16(port),6009);
  assert.deepEqual([...c.read(port,2)],platform===1?[121,23]:[23,121]);
  assert.equal(await receive(),0);
  assert.equal(await api(0x158,udp),0);
  assert.equal(await receive(),-1);
  vm.stop();
});

test('datagram support is opt-in and late packets cannot outlive a closed session',async()=>{
  const off=await setup({http:()=>{}});
  assert.equal(await off.api(0x144,0,0),0);
  assert.equal(await off.api(0x150,1,1),-1);
  off.vm.stop();
  const pending=Promise.withResolvers<Uint8Array<ArrayBuffer>>();
  let last:DatagramRequest|undefined;
  const {vm,api,logs}=await setup({datagram:(req:DatagramRequest)=>{last=req;return pending.promise;}});
  const open=async()=>{assert.equal(await api(0x144,0,0),0);return api(0x150,1,1);};
  const first=await open();
  assert.equal(await api(0x150,0,0),-1);
  assert.equal(await api(0x168,first,vm.putString('a'),1,0xc0000201,12345),1);
  await settle();assert.equal(last?.host,'192.0.2.1');
  assert.equal(await api(0x148),0);
  assert(last?.signal.aborted);
  const next=await open();assert.notEqual(first,next);
  pending.resolve(Uint8Array.of(42));await settle();
  assert.equal(vm.network.receiveFrom(first,1),null);
  assert.equal(vm.network.receiveFrom(next,1),undefined);
  assert(!logs.some(l=>l.includes('UDP')));
  vm.stop();
});

test('an invalid datagram fails once without poisoning a later request',async()=>{
  let round=0;
  const {vm,logs}=await setup({datagram:async()=>{
    round++;
    if(round===1)throw new Error('offline');
    return new Uint8Array(round===2?4097:round===3?0:4096);
  }});
  const n=vm.network;n.init(null);
  const fd=n.socket(1,1);
  for(let i=0;i<4;i++){
    assert.equal(n.sendTo(fd,Uint8Array.of(1),0xc0000201,12345),1);
    await settle();
    const reply=n.receiveFrom(fd,4096);
    if(i<3)assert.equal(reply,null);
    else assert.equal(reply?.bytes.length,4096);
  }
  assert.equal(logs.filter(l=>l.includes('UDP 请求失败')).length,3);
  vm.stop();
});

const page=(body:string|Uint8Array<ArrayBuffer>,type='text/html',status=200)=>({
  status,headers:[['Content-Type',type]] as [string,string][],
  bytes:typeof body==='string'?encode(body):body,
});
test('WAP preview is text-only, decodes Chinese and bounds display data',()=>{
  assert.equal(wapPageText(page('before<br>after &amp; &lt;ok&gt;<script>ignored()</script><style>body{}</style>')),'before\nafter & <ok>');
  assert.equal(wapPageText(page(Uint8Array.of(0xd6,0xd0,0xce,0xc4),'text/vnd.wap.wml; charset="GB2312"')),'中文');
  assert.equal(wapPageText(page('plain<br>text','text/plain')),'plain<br>text');
  assert.equal(wapPageText(page('ignored','image/png')),'不支持此网页格式');
  assert.equal(wapPageText(page('secret','text/html',302)),'HTTP 302');
  const long=wapPageText(page('x'.repeat(65536)+'hidden'));
  assert(!long.includes('hidden'));assert.match(long,/64 KiB/);
  assert.equal(wapPageText(page('<script '.repeat(8192))).length<=65536,true);
});
test('WAP requires a new confirmation and delivers the result on a foreground tick only',async()=>{
  const pending=Promise.withResolvers<ReturnType<typeof page>>();
  const calls:{url:string;method:string;signal:AbortSignal}[]=[];
  const {vm,c,api,texts,press}=await setup({http:(r:typeof calls[number])=>{calls.push(r);return pending.promise;}});
  vm.rectangle(0,0,240,320,0x07e0);
  const before=c.read(vm.framebuffer,240*320*2).slice();
  const path=vm.putString('https://test.example/read?v=hidden#part');
  assert.equal(await api(0xf8,path),0);
  assert.equal(await api(0xf8,path),-1);
  assert(texts.includes('访问网页？'));assert(!texts.join('').includes('hidden'));
  await vm.key(20,false);
  await vm.event(2,10,310);await vm.event(12,150,310);await vm.event(3,10,310);
  await vm.key(20,true);await vm.pause();await vm.resume();await vm.key(20,false);
  await settle();assert.equal(calls.length,0);
  await press(18);await settle();assert.equal(calls.length,0);
  assert.equal(await api(0xf8,path),0);
  await vm.event(2,10,310);await vm.event(3,10,310);
  await settle();assert.equal(calls.length,1);
  assert.equal(calls[0].url,'https://test.example/read?v=hidden');
  assert.equal(calls[0].method,'GET');
  await vm.pause();
  pending.resolve(page('<p>你好</p>'));await settle();await vm.tick(1);
  assert(!texts.includes('网页预览'));
  await vm.resume();await vm.tick(2);
  assert(texts.includes('网页预览'));assert(texts.includes('你好'));
  await press(20);
  assert.deepEqual(c.read(vm.framebuffer,240*320*2),before);
  assert(calls[0].signal.aborted);
  assert.equal(await api(0xf8,path),0);
  await press(17);await settle();await vm.tick(3);assert.equal(calls.length,2);
  vm.stop();assert(calls[1].signal.aborted);
});
test('WAP rejects invalid requests, closes pending loads and restores underlying dialogs',async()=>{
  const off=await setup({});
  assert.equal(await off.api(0xf8,off.vm.putString('https://test.example/')),-1);
  off.vm.stop();
  const pending=Promise.withResolvers<ReturnType<typeof page>>();
  let signal:AbortSignal|undefined;
  const {vm,api,press,texts}=await setup({http:(req:{signal:AbortSignal})=>{signal=req.signal;return pending.promise;}});
  for(const url of ['file:///a','data:text/plain,hello','sms:123','https://a:b@test.example/','https://test.example/\r','http://test.example/'+'x'.repeat(256)])
    assert.equal(await api(0xf8,vm.putString(url)),-1);
  const id=vm.openDialog('dialog','原窗口','原内容',1);
  const path=vm.putString('https://test.example/');
  assert.equal(await api(0xf8,path),0);
  await press(17);await settle();
  texts.length=0;
  await press(18);
  assert(signal?.aborted);assert(texts.includes('原窗口'));
  pending.resolve(page('late result'));await settle();await vm.tick(10);
  assert(!texts.includes('late result'));
  assert.equal(vm.closeDialog('dialog',id),0);
  vm.stop();
});
