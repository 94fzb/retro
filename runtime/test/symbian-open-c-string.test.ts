import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {estlibString,openCString,stringPrimitive} from '../src/core/symbian/open-c-string';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const a=RAM_BASE+128,b=a+64,dst=b+64;
async function setup(){
  const cpu=await ArmCpu.create(await wasm),des=new Descriptors(cpu);
  const call=(n:number,x:number,y=0,z=0,alloc=(size:number)=>0)=>{
    cpu.reg(0,x);cpu.reg(1,y);cpu.reg(2,z);
    return openCString(cpu,des,n,alloc);
  };
  const put=(ptr:number,text:string)=>cpu.write(ptr,Buffer.from(text+'\0','latin1'));
  return {cpu,des,call,put,end:RAM_BASE+cpu.size};
}

test('Open C classification and conversion preserve EOF and high bytes in the C locale',async()=>{
  const {call}=await setup();
  const checks:[number,RegExp][]=[
    [181,/[a-zA-Z0-9]/],[182,/[a-zA-Z]/],[185,/[0-9]/],[187,/[a-z]/],
    [184,/[\x00-\x1f\x7f]/],[186,/[!-~]/],[188,/[ -~]/],[189,/[!-/:-@\[-`{-~]/],
    [191,/[\t-\r ]/],[193,/[A-Z]/],[207,/[a-fA-F0-9]/],
  ];
  for(let byte=0;byte<256;byte++){
    const ch=String.fromCharCode(byte);
    for(const [n,re] of checks)assert.equal(Boolean(call(n,byte)),re.test(ch));
    assert.equal(call(401,byte),/[A-Z]/.test(ch)?byte+32:byte);
    assert.equal(call(402,byte),/[a-z]/.test(ch)?byte-32:byte);
  }
  for(const [n] of checks)assert.equal(call(n,-1),0);
  for(const n of [401,402])assert.equal(call(n,-1),0xffffffff);
  assert.equal(call(999,0),undefined);
});

test('ESTLIB byte classification skips isatty and isinf, shares the C locale with Open C',async()=>{
  const {call}=await setup();
  assert.equal(estlibString.has(181),false);
  assert.equal(estlibString.has(185),false);
  for(const [n,ch] of [[179,48],[180,90],[182,9],[183,50],[184,126],[186,97],[187,32],
    [188,33],[189,13],[190,65],[191,70]]){
    const ordinal=estlibString.get(n)!;
    assert.equal(call(ordinal,ch),1);
    assert.equal(call(ordinal,-1),0);
    assert.equal(call(ordinal,0xa0),0);
  }
  assert.equal(call(estlibString.get(189)!,60),0);
});

test('Open C atoi and atol read only decimal prefixes and respect signed 32-bit limits',async()=>{
  const {call,put}=await setup();
  for(const [text,value] of [
    [' \t\v\f\r\n-0056.9',-56],['+8e3',8],['--34',0],['-0',0],['\xa010',0],
    ['2147483647',2147483647],['-2147483648',-2147483648],['9'.repeat(40),2147483647],
  ] as const){
    put(a,text);
    for(const n of [36,37])assert.equal(call(n,a),value);
  }
});

test('Open C distinguishes binary searches from NUL-terminated byte strings',async()=>{
  const {call,put}=await setup();
  put(a,'x\xffxy\0z');put(b,'\xffx');
  assert.equal(call(231,a,0x17a,6),a+5);
  assert.equal(call(231,a,122,5),0);
  assert.equal(call(231,0,0,0),0);
  assert.equal(call(349,a,122),0);
  assert.equal(call(349,a,0),a+4);
  assert.equal(call(371,a,120),a+2);
  assert.equal(call(374,a,b),a+1);
  assert.equal(call(361,a),4);
  put(b,'y\xff');
  assert.equal(call(353,a,b),1);
  assert.equal(call(369,a,b),a+1);
  put(b,'');
  assert.equal(call(353,a,b),4);
  assert.equal(call(369,a,b),0);
  assert.equal(call(374,a,b),a);
});

test('ESTLIB and Open C share short-circuiting string scans and byte accounting',async()=>{
  const {cpu,des,call,put,end}=await setup();
  put(a,'RedLight');put(b,'RED');
  assert.equal(call(estlibString.get(255)!,a,b,3),0);
  assert.ok(call(estlibString.get(244)!,a,b)!>0);
  assert.equal(call(estlibString.get(261)!,a,b),1);
  assert.equal(call(estlibString.get(250)!,a,b),0);
  assert.equal(call(estlibString.get(259)!,a,b),a);
  cpu.write(end-1,[97]);
  const left=des.remainingBytes;
  assert.ok(call(estlibString.get(247)!,end-1,a)!>0);
  assert.equal(left-des.remainingBytes,2);
  for(const [n,op] of estlibString){
    assert.equal(stringPrimitive('estlib.dll',n),stringPrimitive('libc.dll',op));
  }
  assert.equal(stringPrimitive('estlib.dll',251),undefined); // strdup allocates
  assert.equal(stringPrimitive('libc.dll',192),undefined); // isthreaded
});

test('Open C bounded comparisons stop at the first difference, count limit or NUL',async()=>{
  const {cpu,call,put,end}=await setup();
  put(a,'ABC');put(b,'abc');
  assert.ok(call(350,a,b)!<0);
  assert.equal(call(362,a,b,3),0);
  assert.ok(call(364,a,b,3)!<0);
  put(a,'\xc0');put(b,'\xe0');
  assert.ok(call(362,a,b,1)!<0);
  put(a,'\xff');put(b,'z');
  assert.ok(call(364,a,b,1)!>0);
  assert.equal(call(364,0,0,0),0);
  put(end-2,'z');
  assert.equal(call(364,end-2,b,0xffffffff),0);
  cpu.write(end-1,[122]);
  assert.equal(call(364,end-1,b,1),0);
  assert.throws(()=>call(362,end-1,b,2),/越界/);
});

test('Open C copies preserve byte strings, exact strncpy padding and strdup ownership',async()=>{
  const {cpu,call,put}=await setup();
  put(a,'Hi');put(b,'!\xff');
  assert.equal(call(352,dst,a),dst);
  assert.equal(call(348,dst,b),dst);
  assert.deepEqual([...cpu.read(dst,5)],[72,105,33,255,0]);
  assert.equal(call(365,dst,a,1),dst);
  assert.equal(cpu.read(dst+1,1)[0],105);
  assert.equal(call(365,dst,a,5),dst);
  assert.deepEqual([...cpu.read(dst,5)],[72,105,0,0,0]);
  assert.equal(call(354,b),0);
  assert.equal(call(354,b,0,0,size=>{assert.equal(size,3);return dst;}),dst);
  put(b,'');
  assert.deepEqual([...cpu.read(dst,3)],[33,255,0]);
});

test('Open C scans never cross guest memory or the shared descriptor budget',async()=>{
  const {cpu,des,call,put,end}=await setup();
  cpu.write(end-1,[97]);put(b,'z');
  assert.equal(call(231,end-1,97,0xffffffff),end-1);
  assert.throws(()=>call(353,end-1,b),/越界/);
  assert.throws(()=>call(369,a,end-1),/越界/);
  assert.throws(()=>call(231,end-1,0,2),/越界/);
  des.charge(des.remainingBytes-1);
  assert.throws(()=>call(364,b,b,1),/预算/);
});
