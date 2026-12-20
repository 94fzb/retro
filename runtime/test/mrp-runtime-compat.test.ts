// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {MrpFiles} from '../src/core/mrp/files';
import {createMrScript} from '../src/core/mrp/script-host';
import {MrpVM} from '../src/core/mrp/vm';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

test('legacy script file and byte string operations',async()=>{
  const vm=await MrpVM.create(await wasm);
  vm.files=new MrpFiles({});
  const script=createMrScript(vm);
  const call=(table:string,key:string,...args:unknown[]) =>
    script.call(script.globals.get(table).get(key),args,{left:10000,depth:0});
  assert.deepEqual(await call('sys','getfileinfo','data'),[8]);
  assert.deepEqual(await call('sys','mkdir','data'),[0]);
  assert.deepEqual(await call('sys','getFileInfo','data'),[2]);
  await assert.rejects(call('sys','mkdir','../escape'),/越界/);
  assert.deepEqual(await call('string','lower','A\xc1.BMP'),['a\xc1.bmp']);
  assert.deepEqual(await call('string','find','pic.bmp','.bmp'),[4,7]);
  assert.deepEqual(await call('string','find','abcXbmp','.bmp',-4),[4,7]);
  assert.deepEqual(await call('string','find','abcXbmp','.bmp',1,true),[null]);
  assert.deepEqual(await call('string','find','bmp','.bmp'),[null]);
  await assert.rejects(call('string','find','abc','.*'),/模式/);
  await script.event('BitmapLoad',[0,'*']);
  await assert.rejects(script.event('BitmapLoad',[256,'*']),/编号/);
});

test('byte string searches handle MR reader tags, short repetitions and scan limits',async()=>{
  const vm=await MrpVM.create(await wasm);
  const script=createMrScript(vm);
  const find=(...args:unknown[])=>script.call(script.globals.get('string').get('find'),args,{left:10000,depth:0});
  assert.deepEqual(await find('abc[/win]','[/win'),[4,8]);
  assert.deepEqual(await find('aa <\xb0\xd7 3.21-4.19>','<\xb0\xd7 3.21-4.19>'),[4,17]);
  assert.deepEqual(await find('a\0zaz','a.-z'),[1,3]);
  assert.deepEqual(await find('a\0zaz','a.-z',-2),[4,5]);
  assert.deepEqual(await find('xy','xq-y'),[1,2]);
  assert.deepEqual(await find('xqqqy','xq-y'),[1,5]);
  assert.deepEqual(await find('xqqqy','xq-y',1,true),[null]);
  assert.deepEqual(await find('xx','x.-z'),[null]);
  assert.deepEqual(await find('xy','',3),[3,2]);
  assert.deepEqual(await find('xy','',4),[null]);
  await assert.rejects(find('a'.repeat(10000),'a-'.repeat(500)+'b'),/预算/);
  await assert.rejects(find('xyz','[ab]'),/模式/);
});

test('virtual file reads check handles and never dereference an empty buffer',async()=>{
  const vm=await MrpVM.create(await wasm);
  vm.files=new MrpFiles({});
  vm.files.mount('file',Uint8Array.of(42));
  const fd=await vm.files.open('file',1);
  const read=async(handle:number,p:number,n:number)=>{
    vm.cpu.reg(0,handle);vm.cpu.reg(1,p);vm.cpu.reg(2,n);
    return vm.api(0xb0);
  };
  assert.equal(await read(0,0,0xffffffff),-1);
  assert.equal(await read(fd,0,0),0);
  await assert.rejects(read(fd,0,1),/越界/);
  assert.equal(await read(fd,RAM_BASE,1),1);
  assert.equal(vm.cpu.read(RAM_BASE,1)[0],42);
});

test('native time progresses inside a callback and stale ticks never rewind it',async()=>{
  const vm=await MrpVM.create(await wasm);
  vm.clock=100;
  vm.cpu.call=async()=>{
    const first=await vm.api(0x84);
    await new Promise(resolve=>setTimeout(resolve,12));
    const next=await vm.api(0x84);
    assert.ok(next>first);
    return next;
  };
  const result=await vm.invoke(RAM_BASE,[]);
  await vm.tick(101);
  assert.ok(vm.clock>=result);
});

test('a fade can draw two frames while a runaway point loop stays bounded',async()=>{
  const vm=await MrpVM.create(await wasm);
  const cpu=vm.cpu;
  // Save link, invoke the supplied SDK routine, count down and return.
  const words=[0xe1a0400e,0xe1a0e00f,0xe12fff11,0xe2522001,0x1afffffb,0xe12fff14];
  words.forEach((word,i)=>cpu.u32(RAM_BASE+i*4,word));
  let calls=0;
  const run=(offset:number,count:number,budget=40_000_000)=>
    cpu.call(RAM_BASE,[0,0xf0000000+offset,count],()=>{calls++;return 0;},{budget});
  await run(0x1dc,240*320*2);
  assert.equal(calls,240*320*2);
  await assert.rejects(run(0x1dc,240*320*2,500),/预算/);
  await assert.rejects(run(0xa0,100001),/预算/);
});

test('repeated GetTime polling gives worker timers a turn before the callback returns',async()=>{
  const cpu=(await MrpVM.create(await wasm)).cpu;
  const words=[0xe1a0400e,0xe1a0e00f,0xe12fff11,0xe2522001,0x1afffffb,0xe12fff14];
  words.forEach((word,i)=>cpu.u32(RAM_BASE+i*4,word));
  let timerRan=false;
  const timer=setTimeout(()=>{timerRan=true;},0);
  try{
    await cpu.call(RAM_BASE,[0,0xf0000084,256],()=>0);
    assert.equal(timerRan,true);
  }finally{clearTimeout(timer);}
});

test('sustained clock polls back off without extending the instruction budget',async t=>{
  const cpu=(await MrpVM.create(await wasm)).cpu;
  const words=[0xe1a0400e,0xe1a0e00f,0xe12fff11,0xe2522001,0x1afffffb,0xe12fff14];
  words.forEach((word,i)=>cpu.u32(RAM_BASE+i*4,word));
  const delays:number[]=[];
  t.mock.method(globalThis,'setTimeout',(callback:()=>void,delay:number)=>{
    if(delay)delays.push(delay);
    queueMicrotask(callback);
  });
  const poll=0xf0000084;
  let count=0;
  await cpu.call(RAM_BASE,[0,poll,1280],()=>{
    // Interleave a timer stop to end the long sequence of GetTime calls.
    count++;
    cpu.reg(1,count===1024?0xf0000080:poll);
    return 0;
  });
  assert.equal(count,1280);
  assert.deepEqual(delays,[1,1,1,1,1,1,1,4,1]);
  await assert.rejects(cpu.call(RAM_BASE,[0,poll,2000],()=>0,{budget:5000}),/预算/);
});
