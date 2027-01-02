import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {HttpFields} from '../src/core/symbian/http-fields';
import {StringPools} from '../src/core/symbian/string-pools';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const handle=RAM_BASE+256,ref=handle+4,stack=ref+4,table=stack+32;
const key=table+16,value=key+8,hdr=value+8,out=hdr+16,source=out+16,separator=source+96;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  cpu.reg(13,stack);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const alloc=(n:number)=>heap.alloc(n),free=(p:number)=>heap.free(p,0);
  const strings=new StringPools(cpu,des,alloc,free);
  const fields=new HttpFields(cpu,des,strings,(code,name)=>{throw Error(name+' '+code);},alloc,free);
  strings.open(handle,table);
  const pool=cpu.u32(handle);
  cpu.u32(ref,handle);
  fields.create(handle);
  des.initBuf8(source,80);
  des.initBuf8(separator,8);
  function args(...values:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,values[i]??0);
    values.slice(4).forEach((v,i)=>cpu.u32(stack+i*4,v));
  }
  function call(n:number,...values:number[]){args(...values);return fields.call(n);}
  function string(n:number,...values:number[]){args(...values);return strings.call(n);}
  function intern(ptr:number,text:string,folded=true){
    des.write8(source,text);
    assert.equal(string(folded?304:303,ptr,handle,source),ptr);
    return cpu.u32(ptr+4);
  }
  function words(ptr:number){return [cpu.u32(ptr),cpu.u32(ptr+4),cpu.u32(ptr+8)];}
  function finish(){
    fields.destroy(handle);
    assert.equal(heap.allocations.size,1,'only the pool handle remains');
    assert.equal(strings.close(handle),0);
    assert.equal(heap.allocations.size,0);
  }
  return {call,cpu,des,fields,heap,intern,pool,string,words,finish};
}

test('THTTPHdrVal uses three words, with borrowed Str/StrF and a separately retained Copy',async()=>{
  const {call,cpu,heap,intern,pool,string,words,finish}=await setup();
  for(const op of [11,16]){
    assert.equal(call(op,hdr),hdr);
    assert.deepEqual(words(hdr),[4,0,0]);
  }
  for(const op of [4,10,15]){
    call(op,hdr,1234);
    assert.equal(call(187,hdr),0);
    assert.equal(call(183,hdr),1234);
    assert.deepEqual(words(hdr),[0,1234,0]);
  }
  for(const op of [5,7,12,6,8,13]){
    const folded=[6,8,13].includes(op);
    const token=intern(value,'Value',folded);
    const address=string(301,value)!;
    call(op,hdr,pool,token);
    assert.deepEqual(words(hdr),[folded?3:1,pool,token]);
    assert.equal(call(189,hdr,...words(hdr)),1);
    assert.equal(call(190,hdr,0,0,0),1);
    assert.equal(call(folded?186:184,out,hdr),out);
    assert.equal(string(301,out),address);
    assert.throws(()=>call(185,RAM_BASE+cpu.size-8,hdr),/越界/);
    assert.equal(call(185,out,hdr),out);
    assert.deepEqual(words(out),words(hdr));
    string(32,value);
    assert.ok(heap.allocations.has(address));
    string(32,out+4);
    assert(!heap.allocations.has(address));
  }
  finish();
});

test('RHTTPPropertySet retains both name and value, replaces atomically and preserves outputs on a miss',async()=>{
  const {call,cpu,fields,heap,intern,pool,string,words,finish}=await setup();
  const name=intern(key,'Proxy'),token=intern(value,'Example');
  const old=string(301,value)!;
  call(8,hdr,pool,token);
  assert.equal(call(119,ref,pool,name,...words(hdr)),0);
  string(32,key);string(32,value);
  assert.equal(call(217,ref,pool,name,out),1);
  assert.deepEqual(words(out),[3,pool,token]);
  assert.equal(call(299,ref,pool,name,...words(out)),0);
  assert.equal(call(119,ref,pool,name,1,pool,0x12345678),undefined);
  assert.equal(call(119,ref,pool+4,name,0,9,0),undefined);
  assert.equal(call(217,ref,pool,name,out),1);
  assert.deepEqual(words(out),[3,pool,token]);
  assert.ok(heap.allocations.has(old));
  assert.equal(call(299,ref,pool,name,0,7,0),0);
  assert(!heap.allocations.has(old));
  assert.equal(call(217,ref,pool,name,out),1);
  assert.deepEqual(words(out),[0,7,0]);
  assert.equal(call(120,ref,pool,name),0);
  assert.equal(call(217,ref,pool,name,out),0);
  assert.deepEqual(words(out),[0,7,0]);
  assert.equal(call(119,ref,pool,intern(key,'Other'),0,5,0),0);
  string(32,key);
  assert.equal(call(121,ref),0);
  fields.destroy(handle);
  assert.equal(call(121,ref),undefined);
  for(const op of [122,123]){
    cpu.u32(out,handle);
    assert.equal(call(op,out),out);
    assert.equal(cpu.u32(out),0);
  }
  finish();
});

test('RHTTPHeaders::Fields iterates borrowed name tokens and detects removal of the current field',async()=>{
  const {call,cpu,intern,pool,string,finish}=await setup();
  assert.equal(call(195,out,ref),out);
  assert.equal(call(225,out),1);
  const names=['Host','Accept'].map(name=>{
    const token=intern(key,name);
    call(37,ref,pool,token,0,1,0);
    string(32,key);
    return token;
  });
  assert.equal(call(143,out),0);
  call(140,out);
  assert.equal(cpu.u32(out),handle);
  assert.equal(call(225,out),0);
  assert.equal(call(143,out),names[0]);
  call(144,out);
  assert.equal(call(143,out),names[1]);
  call(33,ref,pool,names[1]);
  assert.equal(call(143,out),0);
  assert.equal(call(225,out),1);
  call(144,out);
  assert.equal(cpu.u32(out+4)|0,-1);
  assert.equal(call(141,out),out);
  finish();
});

test('RHTTPHeaders appends typed parts and releases each retained string on removal or close',async()=>{
  const {call,heap,intern,pool,string,words,finish}=await setup();
  const name=intern(key,'Accept'),token=intern(value,'text/plain',false);
  const text=string(301,value)!;
  assert.equal(call(37,ref,pool,name,1,pool,token),0);
  assert.equal(call(304,ref,pool,name,0,42,0),0);
  string(32,value);string(32,key);
  assert.equal(call(193,ref,pool,name),2);
  assert.equal(call(196,ref,pool,name,0,out),0);
  assert.deepEqual(words(out),[1,pool,token]);
  assert.ok(heap.allocations.has(text));
  assert.equal(call(36,ref,pool,name,0),0);
  assert(!heap.allocations.has(text));
  assert.equal(call(196,ref,pool,name,0,out),0);
  assert.deepEqual(words(out),[0,42,0]);
  assert.equal(call(196,ref,pool,name,1,out),-1);
  assert.equal(call(33,ref,pool,name),0);
  assert.equal(call(33,ref,pool,name),-1);
  assert.equal(call(37,ref,pool,intern(key,'User-Agent'),1,pool,intern(value,'Test',false)),0);
  string(32,key);string(32,value);
  finish();
});

test('raw fields copy binary values, append separators and expose borrowed TPtrC8 data',async()=>{
  const {call,cpu,des,heap,intern,pool,string,finish}=await setup();
  const name=intern(key,'X-Demo');
  const binary='A\0\xff';
  des.write8(source,binary);
  des.write8(separator,', ');
  assert.equal(call(34,ref,pool,name,source,separator),0);
  string(32,key);
  des.write8(source,'new');
  assert.equal(call(194,ref,pool,name,out),0);
  assert.equal(des.read8(out),binary);
  const old=cpu.u32(out+4);
  assert.equal(call(303,ref,pool,name,source,separator),0);
  assert(!heap.allocations.has(old));
  assert.equal(call(301,ref,pool,name,out),0);
  assert.equal(des.read8(out),binary+', new');
  assert.equal(cpu.u32(out),0x10000008);
  assert.throws(()=>call(34,ref,pool,name,source,RAM_BASE+cpu.size),/越界/);
  assert.equal(des.read8(out),binary+', new');
  assert.equal(call(35,ref),0);
  assert.equal(call(194,ref,pool,name,out),-1);
  assert.throws(()=>call(301,ref,pool,name,out),/GetRawFieldL -1/);
  finish();
});

test('request headers preserve raw bytes and serialize signed TInt, RString and RStringF parts',async()=>{
  const {fields,call,des,intern,pool,string,finish}=await setup();
  const accept=intern(key,'Accept');
  call(37,ref,pool,accept,1,pool,intern(value,'text/html',false));
  string(32,value);
  call(37,ref,pool,accept,3,pool,intern(value,'text/plain'));
  string(32,value);string(32,key);
  call(37,ref,pool,intern(key,'X-Offset'),0,-7,0);
  string(32,key);
  const raw=intern(key,'X-Bytes');
  des.write8(source,'\tA\xff ');
  call(34,ref,pool,raw,source,separator);
  string(32,key);
  assert.deepEqual({...fields.requestHeaders(handle)},{accept:'text/html, text/plain','x-offset':'-7','x-bytes':'A\xff'});
  finish();
});

test('invalid, unsupported and oversized request headers never cross the transport boundary',async()=>{
  const {fields,call,des,intern,pool,string,finish}=await setup();
  for(const [name,text] of [['Bad Name','x'],['X-Value','a\r\nb'],['X-Value','x\0'],['Transfer-Encoding','chunked'],['Expect','100-continue'],['Upgrade','h2c'],['Content-Length','-2']]){
    const token=intern(key,name);
    des.write8(source,text);
    call(34,ref,pool,token,source,separator);
    string(32,key);
    assert.throws(()=>fields.requestHeaders(handle),/HTTP/);
    call(35,ref);
  }
  call(37,ref,pool,intern(key,'Date'),2,0,0);
  string(32,key);
  assert.throws(()=>fields.requestHeaders(handle),/类型/);
  call(35,ref);
  const token=intern(key,'X-Long');
  des.write8(source,'a'.repeat(80));
  for(let i=0;i<205;i++)call(34,ref,pool,token,source,separator);
  string(32,key);
  assert.throws(()=>fields.requestHeaders(handle),/16 KiB/);
  finish();
});

test('response headers expose borrowed raw and typed values, release on replacement, clear and close',async()=>{
  const {fields,call,des,heap,intern,pool,string,words,finish}=await setup();
  fields.responseHeaders(handle,[['Content-Type','image/test; charset=utf-8'],['Content-Length','42'],['X-Byte','\xff'],['x-byte','second']]);
  const type=intern(key,'content-type');
  string(32,key);
  assert.equal(call(194,ref,pool,type,out),0);
  assert.equal(des.read8(out),'image/test; charset=utf-8');
  assert.equal(call(193,ref,pool,type),1);
  assert.equal(call(196,ref,pool,type,0,out),0);
  assert.deepEqual(words(out).slice(0,2),[3,pool]);
  assert.equal(des.read8(string(301,out+4)!),'image/test');
  call(185,hdr,out);
  const length=intern(key,'CONTENT-LENGTH');
  string(32,key);
  assert.equal(call(196,ref,pool,length,0,out),0);
  assert.deepEqual(words(out),[0,42,0]);
  assert.equal(call(196,ref,pool,length,1,out),-1);
  const extra=intern(key,'X-Byte');
  string(32,key);
  assert.equal(call(194,ref,pool,extra,out),0);
  assert.equal(des.read8(out),'\xff, second');
  assert.equal(call(196,ref,pool,extra,0,out),-5);
  const before=heap.left;
  assert.throws(()=>fields.responseHeaders(handle,[['X-A','ok'],['X-B','bad\n']]),/无效/);
  const reserve=heap.alloc(heap.left-64);
  assert.throws(()=>fields.responseHeaders(handle,[['X-A','ok'],['X-B','z'.repeat(512)]]),/内存/);
  heap.free(reserve,0);
  assert.equal(heap.left,before);
  assert.equal(call(194,ref,pool,type,out),0);
  fields.responseHeaders(handle,[['Content-Length','0']]);
  assert.equal(call(194,ref,pool,type,out),-1);
  assert.equal(call(196,ref,pool,length,0,out),0);
  assert.deepEqual(words(out),[0,0,0]);
  fields.responseHeaders(handle,[]);
  assert.equal(call(194,ref,pool,length,out),-1);
  assert.equal(des.read8(string(301,hdr+4)!),'image/test');
  string(32,hdr+4);
  fields.responseHeaders(handle,[['Content-Type','text/plain']]);
  finish();
});

test('GetParam borrows Content-Type parameters, respecting the EABI stack and field lifetime',async()=>{
  const {fields,call,des,heap,intern,pool,string,words,finish}=await setup();
  const type=intern(key,'Content-Type'),charset=intern(value,'CHARSET');
  const get=(param:number,index=0,owner=pool)=>call(197,ref,pool,type,owner,param,out,index);
  call(4,out,123);
  fields.responseHeaders(handle,[['Content-Type','text/plain']]);
  assert.equal(get(charset),-1);
  assert.deepEqual(words(out),[0,123,0]);
  const raw='text/html; name="a; charset=wrong"; CharSet = "UTF-8"; charset=second';
  fields.responseHeaders(handle,[['Content-Type',raw]]);
  assert.equal(get(charset,1),-1);
  assert.equal(get(charset,-1),-1);
  assert.equal(get(charset,0,pool+4),-1);
  assert.equal(get(0),-1);
  assert.deepEqual(words(out),[0,123,0]);
  assert.equal(get(charset),0);
  assert.deepEqual(words(out).slice(0,2),[3,pool]);
  const borrowed=string(301,out+4)!;
  assert.equal(des.read8(borrowed),'UTF-8');
  assert.equal(get(charset),0);
  assert.equal(call(185,hdr,out),hdr);
  assert.equal(call(194,ref,pool,type,out),0);
  assert.equal(des.read8(out),raw);
  fields.responseHeaders(handle,[['content-type','text/plain; charset=GBK']]);
  assert.equal(get(charset),0);
  const current=string(301,out+4)!;
  assert.equal(des.read8(current),'GBK');
  assert.equal(des.read8(string(301,hdr+4)!),'UTF-8');
  string(32,hdr+4);
  assert(!heap.allocations.has(borrowed));
  assert.equal(call(33,ref,pool,type),0);
  assert(!heap.allocations.has(current));
  assert.equal(get(charset),-1);
  string(32,key);string(32,value);
  fields.responseHeaders(handle,[['Content-Type','text/plain; charset=utf-8']]);
  finish();
});
