import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {InetProtUtil} from '../src/core/symbian/inetprotutil';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const one=RAM_BASE+0x100,two=one+64,out=two+64,src=out+8,other=src+0x300;

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+0x2000);
  const des=new Descriptors(cpu);
  const pushed:number[]=[];
  const inet=new InetProtUtil(cpu,des,n=>heap.alloc(n),p=>heap.free(p,0),
    (type,slot)=>{assert.equal(type,'CUri8');return 0xf0000000+4*slot;},
    ptr=>pushed.push(ptr),reason=>{throw Error('Leave '+reason);});
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return inet.call('inetprotutil.dll',n);
  }
  function value(text:string,addr=src){
    des.initBuf8(addr,512);des.write8(addr,text);return addr;
  }
  const extract=(uri:number,index:number)=>des.read8(call(285,uri,index)!);
  const uriText=(uri:number)=>des.read8(call(283,uri)!);
  return {cpu,heap,des,pushed,inet,call,value,extract,uriText};
}

test('UriUtils::CreateUriL owns escaped UTF-8 while preserving fragments and valid escapes',async()=>{
  const {des,call,heap,extract,uriText,pushed}=await setup();
  des.initBuf16(src,128);
  des.write16(src,'https://example.test/中 a?q=%2b%z#页');
  const self=call(360,src)!,uri=call(279,self)!;
  des.write16(src,'');
  assert.equal(uriText(uri),'https://example.test/%E4%B8%AD%20a?q=%2b%25z#%E9%A1%B5');
  assert.equal(extract(uri,5),'q=%2b%25z');
  assert.equal(extract(uri,6),'%E9%A1%B5');
  assert.equal(call(225,self),0);
  des.write16(src,'http://[bad');
  assert.throws(()=>call(360,src),/Leave -5011/);
  des.write16(src,'\ud800');
  assert.throws(()=>call(360,src),/Leave -20/);
  assert.equal(heap.allocations.size,0);
  assert.deepEqual(pushed,[]);
});

test('EscapeUtils encodes descriptor bytes by mode into a caller-owned HBufC8',async()=>{
  const {des,call,value,heap,pushed}=await setup();
  const input="a +%,;/:?@[]*'~\x00\x7f\xe4\xb8\xad";
  const modes=[
    "a%20+%25,;/:?@[]*'~",
    "a%20%2B%25%2C%3B%2F%3A%3F%40%5B%5D*'~",
    "a%20+%25,%3B%2F:%3F@%5B%5D*'~",
    "a%20+%25,%3B%2F%3A%3F%40%5B%5D*'~",
    'a%20%2B%25,%3B%2F%3A%3F%40%5B%5D%2A%27%7E',
  ];
  for(const [mode,expected] of modes.entries()){
    const result=call(13,value(input),mode)!;
    assert.equal(des.read8(src),input);
    assert.equal(des.read8(result),expected+'%00%7F%E4%B8%AD');
    heap.free(result);
  }
  assert.equal(call(13,value('unknown'),5),0);
  const empty=call(13,value(''),1)!;
  assert.equal(des.read8(empty),'');
  heap.free(empty);
  assert.deepEqual(pushed,[]);
  assert.equal(heap.allocations.size,0);
  const block=heap.alloc(heap.left);
  assert.throws(()=>call(13,value('hello'),1),/Leave -4/);
  heap.free(block);
});

test('TUriParser8 uses eight in-place TPtrC views and preserves the source bytes',async()=>{
  const {cpu,heap,des,call,value,extract,uriText}=await setup();
  cpu.fill(one,0xff,68);
  assert.equal(call(23,one),one);
  for(let i=0;i<8;i++){
    assert.equal(cpu.u32(one+8*i),0x10000000);
    assert.equal(cpu.u32(one+8*i+4),0);
  }
  assert.equal(cpu.u32(two),0xffffffff);
  const text='HTtp://Me;id:X@[2001:db8::8]:0080/a/../%2B?x=?\xff#frag#2';
  assert.equal(call(22,one,value(text)),0);
  const expected=['HTtp','Me;id:X','2001:db8::8','0080','/a/../%2B','x=?\xff','frag#2'];
  expected.forEach((part,i)=>{
    assert.equal(call(285,one,i),one+8*i);
    assert.equal(call(286,one,i),1);
    assert.equal(extract(one,i),part);
  });
  assert.equal(call(283,one),one+56);
  assert.equal(uriText(one),text);
  assert.equal(call(282,one,out),0);
  assert.equal(des.read8(out),text.slice(0,text.indexOf('#')));
  assert.equal(cpu.u32(out+4),src+8);
  cpu.write(src+8,Uint8Array.of(0x68));
  assert.equal(extract(one,0),'hTtp');
  assert.equal(heap.allocations.size,0);
  assert.throws(()=>call(285,one,7),/-5000/);
  assert.throws(()=>call(286,one,-1),/-5000/);
  assert.equal(call(999,one),undefined);
});

test('reparsing resets stale fields and distinguishes absent components from empty ones',async()=>{
  const {call,value,extract,uriText}=await setup();
  assert.equal(call(22,one,value('https://name@host:8080/path;param?x#y')),0);
  assert.equal(call(22,one,value('file://?#')),0);
  for(const i of [1,3])assert.equal(call(286,one,i),0);
  for(const i of [2,4,5,6]){
    assert.equal(call(286,one,i),1);
    assert.equal(extract(one,i),'');
  }
  assert.equal(call(22,one,value('path/with:colon')),0);
  assert.equal(call(286,one,0),0);
  assert.equal(extract(one,4),'path/with:colon');
  assert.equal(call(22,one,value(':bad')),-5011);
  assert.equal(uriText(one),':bad');
  assert.equal(call(286,one,4),0);
  assert.equal(call(22,one,value('https://[::1')),-5011);
  assert.equal(call(22,one,value('sip:us?er@Example.com;param?key=value')),0);
  assert.equal(extract(one,1),'us?er');
  assert.equal(extract(one,2),'Example.com');
  assert.equal(extract(one,4),';param');
  assert.equal(extract(one,5),'key=value');
});

test('URI comparison folds scheme and host only and reports KErrNotFound for absent fields',async()=>{
  const {call,value}=await setup();
  call(22,one,value('HTTPS://EXAMPLE.com/A?'));
  call(22,two,value('https://example.COM/a?',other));
  for(const i of [0,2,5])assert.equal(call(284,one,two,i),0);
  assert.notEqual(call(284,one,two,4),0);
  assert.equal(call(284,one,two,3),-1);
  assert.equal(call(281,one),1);
  call(22,one,value('42:abc'));
  assert.equal(call(281,one),0);
});

test('TUriParser16 uses UTF-16 code unit offsets and returns descriptor references',async()=>{
  const {cpu,des,call}=await setup();
  const text='https://主机/📱?词=值#标题';
  des.initBuf16(src,128);des.write16(src,text);
  assert.equal(call(38,one),one);
  assert.equal(call(37,one,src),0);
  assert.equal(call(291,one,4),one+32);
  assert.equal(cpu.u32(one+36),src+8+2*text.indexOf('/📱'));
  assert.equal(des.read16(call(291,one,4)!),'/📱');
  assert.equal(des.read16(call(291,one,5)!),'词=值');
  assert.equal(des.read16(call(289,one)!),text);
  assert.equal(call(292,one,3),0);
  assert.equal(call(287,one),1);
  assert.equal(call(290,one,one,2),0);
  assert.equal(call(288,one,out),0);
  assert.equal(des.read16(out),'https://主机/📱?词=值');
});

test('CUri8 NewLC owns its copy, rebases component views and supports a deleting destructor',async()=>{
  const {cpu,des,heap,pushed,inet,call,value,extract,uriText}=await setup();
  const text='https://me@[::1]:82/a?old#end';
  call(22,one,value(text));
  const obj=call(222,one)!,uri=call(279,obj)!;
  assert.deepEqual(pushed,[obj]);
  assert.equal(uri,obj+8);
  assert.equal(cpu.u32(cpu.u32(obj)+4),0xf0000004);
  assert.equal(des.read8(cpu.u32(obj+4)),text);
  value('overwritten');
  assert.equal(uriText(uri),text);
  assert.equal(call(218,obj,value('a?b#raw'),5),0);
  assert.equal(extract(uri,5),'a?b#raw');
  assert.equal(uriText(uri),'https://me@[::1]:82/a?a?b#raw#end');
  assert.equal(call(218,obj,call(285,uri,5)!,4),0);
  assert.equal(extract(uri,4),'a?b#raw');
  assert.equal(call(219,obj,2),0);
  for(const i of [1,2,3])assert.equal(call(286,uri,i),0);
  assert.throws(()=>call(218,obj,src,7),/Leave -6/);
  assert.equal(heap.allocations.size,2);
  cpu.reg(0,obj);
  assert.equal(inet.call('CUri8',1),0);
  assert.equal(heap.allocations.size,0);
  assert.equal(call(279,obj),undefined);
  assert.equal(call(225,obj),undefined);
});

test('CUri8 leaves cleanly on allocation failure and keeps the existing URI intact',async()=>{
  const {heap,call,value,pushed,uriText}=await setup();
  assert.throws(()=>call(222,0),/越界/);
  const obj=call(221)!,uri=call(279,obj)!;
  assert.equal(call(218,obj,value('abc'),4),0);
  const filler=heap.alloc(heap.left-80);
  assert.throws(()=>call(222,uri),/Leave -4/);
  assert.deepEqual(pushed,[]);
  assert.equal(heap.left,80);
  assert.throws(()=>call(218,obj,value('x'.repeat(100)),4),/Leave -4/);
  assert.equal(uriText(uri),'abc');
  assert.equal(call(225,obj),0);
  heap.free(filler,0);
  assert.equal(heap.allocations.size,0);
});

test('CUri8 omits userinfo and port without a host and retains present but empty fields',async()=>{
  const {heap,call,value,pushed,uriText}=await setup();
  const obj=call(223)!,uri=call(279,obj)!;
  assert.deepEqual(pushed,[obj]);
  call(218,obj,value('foo'),1);
  call(218,obj,value('80'),3);
  assert.equal(uriText(uri),'');
  assert.equal(call(286,uri,1),0);
  assert.equal(call(286,uri,3),0);
  call(218,obj,value('file'),0);
  call(218,obj,value(''),2);
  call(218,obj,value('/local'),4);
  call(218,obj,value(''),5);
  assert.equal(uriText(uri),'file:///local?');
  const copy=call(220,uri)!;
  assert.equal(call(225,obj),0);
  assert.equal(uriText(call(279,copy)!),'file:///local?');
  assert.equal(call(226,copy),0);
  assert.equal(heap.allocations.size,1);
  heap.free(copy,0);
});

test('TInternetDate parses three historic date formats and stores GMT with zero-based month and day',async()=>{
  const {cpu,des,heap,call,value}=await setup();
  for(const text of ['Sun, 06 Nov 1994 08:49:37 GMT','Sunday, 06-Nov-94 08:49:37 GMT',
    ' Sun Nov  6 08:49:37 1994 ','Sun, 06 Nov 1994 10:59:37 +0210','Sun, 06 Nov 1994 00:49:37 PST']){
    assert.equal(call(44,one,value(text)),0);
    assert.equal(call(43,one),one);
    assert.deepEqual(Array.from({length:7},(_,i)=>cpu.u32(one+4*i)),[1994,10,5,8,49,37,0]);
    const buf=call(42,one,0)!;
    assert.equal(des.read8(buf),'Sun, 06 Nov 1994 08:49:37 GMT');
    heap.free(buf,0);
  }
  for(const text of ['invalid','Fri, 31 Feb 2001 01:02:03 GMT','Sun, 06 Nov 1994 08:49:37'])
    assert.throws(()=>call(44,one,value(text)),/Leave -20/);
});
