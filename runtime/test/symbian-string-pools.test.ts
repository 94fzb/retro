import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {StringPools} from '../src/core/symbian/string-pools';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const pool=RAM_BASE+0x100,other=pool+4,a=pool+16,b=a+8,c=b+8,src=c+16;
const first=RAM_BASE+0x300,second=first+0x200;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const strings=new StringPools(cpu,des,n=>heap.alloc(n),p=>heap.free(p,0));
  function table(ptr:number,names:string[],sensitive=false){
    cpu.u32(ptr,names.length);cpu.u32(ptr+4,ptr+12);cpu.u32(ptr+8,Number(sensitive));
    names.forEach((name,i)=>{
      const literal=ptr+64+32*i;
      cpu.u32(ptr+12+4*i,literal);
      cpu.u32(literal,name.length);
      cpu.write(literal+4,Buffer.from(name,'latin1'));
    });
    return ptr;
  }
  des.initBuf8(src,128);
  function value(text:string){des.write8(src,text);return src;}
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return strings.call(n);
  }
  const token=(handle:number)=>cpu.u32(handle+4);
  const read=(handle:number)=>des.read8(call(301,handle)!);
  return {cpu,heap,strings,table,value,call,token,read,end:RAM_BASE+cpu.size};
}

test('BAFL static tables share folded tokens, preserve original bytes and report each table index',async()=>{
  const {cpu,heap,table,value,call,token,read}=await setup();
  assert.equal(call(34,pool,table(first,['One','Two'])),0);
  const id=cpu.u32(pool);
  assert.equal(call(34,pool,first),0);
  assert.equal(call(34,pool,table(second,['TWO','Three'])),0);
  assert.equal(cpu.u32(pool),id);
  assert.equal(call(308,a,pool,1,first),a);
  assert.equal(call(308,b,pool,0,second),b);
  assert.equal(call(304,c,pool,value('tWo')),c);
  assert.equal(cpu.u32(a),id);
  assert.equal(token(a),token(b));
  assert.equal(token(c),token(a));
  assert.equal(read(c),'Two');
  assert.equal(call(302,c,first),1);
  assert.equal(call(302,c,second),0);
  const original=token(a);
  for(const handle of [a,b,c])assert.equal(call(32,handle),0);
  assert.equal(token(a),original);
  assert.equal(call(307,b,pool,original),b);
  assert.equal(read(b),'Two');
  assert.equal(call(33,pool),0);
  assert.equal(cpu.u32(pool),0);
  assert.equal(heap.allocations.size,0);
  assert.equal(call(301,b),undefined);
});

test('case-sensitive keys are separate from folded keys and empty strings have no table index',async()=>{
  const {cpu,call,table,value,token,read}=await setup();
  call(34,pool,table(first,['Name','name'],true));
  call(303,a,pool,value('Name'));
  call(303,b,pool,value('name'));
  call(304,c,pool,value('Name'));
  assert.equal(new Set([token(a),token(b),token(c)]).size,3);
  assert.equal(call(302,a,first),0);
  assert.equal(call(302,b,first),1);
  assert.equal(call(302,c,first),-1);
  call(32,c);
  call(304,c,pool,value(''));
  assert.equal(token(c),0);
  assert.equal(read(c),'');
  assert.equal(call(302,c,first),-1);
  for(const index of [-1,1]){
    call(34,pool,table(second,['test']));
    cpu.fill(a,0xff,8);
    assert.equal(call(308,a,pool,index,second),a);
    assert.deepEqual([cpu.u32(a),token(a)],[0,0]);
    assert.equal(call(31,b,a),b);
    assert.equal(read(b),'');
    assert.equal(call(32,b),0);
  }
});

test('Copy and repeated dynamic opens retain immutable binary strings until the last Close',async()=>{
  const {heap,call,value,table,token,read}=await setup();
  call(34,pool,table(first,[]));
  const text='A\0\x80\xff';
  call(304,a,pool,value(text));
  const ptr=call(301,a)!,saved=token(a);
  assert.equal(call(31,b,a),b);
  call(304,c,pool,value('a\0\x80\xff'));
  assert.equal(token(c),saved);
  value('replaced');
  for(const handle of [a,c]){
    assert.equal(call(32,handle),0);
    assert.equal(token(handle),0);
    assert.equal(call(32,handle),0);
    assert.equal(read(b),text);
  }
  assert.equal(call(307,c,pool,saved),c); // a borrowed token does not add a reference
  assert.equal(read(c),text);
  assert.ok(heap.allocations.has(ptr));
  call(32,b);
  assert.ok(!heap.allocations.has(ptr));
  assert.equal(call(301,c),undefined);
  assert.equal(call(307,a,pool,saved),undefined);
  call(303,a,pool,value('outstanding'));
  call(33,pool);
  assert.equal(heap.allocations.size,0);
});

test('adding a table pins a pre-existing dynamic string until pool Close',async()=>{
  const {cpu,heap,strings,call,table,value,read,token}=await setup();
  call(34,pool,table(first,[]));
  call(304,a,pool,value('Original'));
  const ptr=call(301,a)!,saved=token(a);
  call(34,pool,table(second,['ORIGINAL']));
  assert.equal(call(302,a,second),0);
  const id=cpu.u32(pool);
  assert.equal(strings.tableToken(id,second,0),saved);
  assert.equal(strings.retain(id,saved),true);
  assert.equal(strings.release(id,saved),true);
  assert.equal(strings.release(id,saved),true);
  call(32,a);
  assert.equal(token(a),0);
  assert.ok(heap.allocations.has(ptr));
  assert.equal(call(308,b,pool,0,second),b);
  assert.equal(token(b),saved);
  assert.equal(read(b),'Original');
  call(33,pool);
  assert.equal(heap.allocations.size,0);
});

test('service references and guest copies share a count, while borrowed tokens do not retain',async()=>{
  const {cpu,heap,strings,call,table,value,read,token}=await setup();
  strings.open(pool,table(first,['']));
  strings.open(other,first);
  const id=cpu.u32(pool);
  assert.equal(strings.tableToken(id,first,0),0);
  for(const owner of [0,id]){
    assert.equal(strings.retain(owner,0),true);
    assert.equal(strings.release(owner,0),true);
  }
  call(304,a,pool,value('attribute'));
  const saved=token(a),ptr=call(301,a)!;
  for(const owner of [0,pool,cpu.u32(other)]){
    assert.equal(strings.retain(owner,saved),false);
    assert.equal(strings.release(owner,saved),false);
  }
  assert.equal(strings.retain(id,saved),true);
  assert.equal(call(31,b,a),b);
  assert.equal(call(32,a),0);
  assert.equal(call(307,c,pool,saved),c);
  assert.equal(read(c),'attribute');
  assert.equal(strings.release(id,saved),true);
  assert.ok(heap.allocations.has(ptr));
  assert.equal(read(b),'attribute');
  assert.equal(call(32,b),0);
  assert.ok(!heap.allocations.has(ptr));
  assert.equal(strings.retain(id,saved),false);
  assert.equal(strings.release(id,saved),false);
  assert.equal(call(301,c),undefined);
  // Reopening the same folded key creates a fresh entry with new bytes.
  call(304,a,pool,value('ATTRIBUTE'));
  const current=token(a);
  assert.equal(read(a),'ATTRIBUTE');
  assert.equal(strings.retain(id,current),true);
  assert.equal(call(32,a),0);
  assert.equal(call(307,b,pool,current),b);
  assert.equal(read(b),'ATTRIBUTE');
  assert.equal(strings.release(id,current),true);
  assert.equal(call(301,b),undefined);
  strings.close(pool);
  strings.close(other);
  assert.equal(heap.allocations.size,0);
});

test('HTTP vocabulary keeps aligned descriptors and stable indices in one reusable allocation',async()=>{
  const {cpu,heap,strings,call,value,read,token}=await setup();
  const reserve=heap.alloc(heap.left);
  assert.throws(()=>strings.httpTable(),/内存不足/);
  heap.free(reserve,0);
  const table=strings.httpTable();
  assert.equal(strings.httpTable(),table);
  assert.equal(heap.allocations.size,1);
  assert.equal(cpu.u32(table),211);
  const pointers=cpu.u32(table+4),limit=table+heap.allocations.get(table);
  assert.equal(pointers,table+12);
  let end=pointers+211*4;
  for(let i=0;i<211;i++){
    const ptr=cpu.u32(pointers+4*i);
    assert.equal(ptr%4,0);
    assert.ok(ptr>=end);
    end=ptr+4+cpu.u32(ptr);
    assert.ok(end<=limit);
  }
  assert.equal(strings.open(pool,table),0);
  assert.equal(strings.open(other,table),0);
  const id=cpu.u32(pool),id2=cpu.u32(other);
  assert.equal(strings.tableToken(pool,table,2),undefined);
  assert.equal(strings.tableToken(id,first,2),undefined);
  for(const i of [-1,211])assert.equal(strings.tableToken(id,table,i),undefined);
  for(const [index,text] of [
    [0,'CONNECT'],[2,'GET'],[5,'POST'],[9,'HTTP/1.1'],[18,'Host'],[23,'Authorization'],
    [38,'User-Agent'],[55,'Content-Length'],[59,'Content-Type'],[85,'chunked'],
    [119,'Protocol'],[120,'HTTP'],[121,'HTTPS'],[147,'username'],[152,'*/*'],
    [158,'application/x-www-form-urlencoded'],[198,'NTLM'],[210,'_062'],
  ] as const){
    const saved=strings.tableToken(id,table,index)!;
    assert.equal(call(307,a,pool,saved),a);
    assert.equal(read(a),text);
    assert.equal(call(302,a,table),index);
    assert.equal(strings.tableToken(id2,table,index),saved);
  }
  const get=strings.tableToken(id,table,2)!;
  call(304,b,pool,value('gEt'));
  assert.equal(token(b),get);
  assert.equal(strings.retain(id,get),true);
  assert.equal(strings.release(id,get),true);
  assert.equal(strings.release(id,get),true);
  assert.equal(strings.close(pool),0);
  assert.equal(strings.tableToken(id,table,2),undefined);
  assert.equal(strings.retain(id,get),false);
  assert.equal(strings.release(id,get),false);
  assert.equal(call(307,b,other,get),b);
  assert.equal(read(b),'GET');
  assert.equal(strings.close(other),0);
  assert.equal(strings.httpTable(),table);
  assert.equal(heap.allocations.size,1);
  assert.ok(heap.allocations.has(table));
});

test('foreign tokens and malformed result addresses cannot mutate handles or acquire references',async()=>{
  const {cpu,heap,call,table,value,token,end}=await setup();
  call(34,pool,table(first,[]));
  call(34,other,first);
  call(304,a,pool,value('local'));
  const ptr=call(301,a)!,before=heap.left;
  cpu.fill(b,0xff,8);
  assert.equal(call(307,b,other,token(a)),undefined);
  assert.equal(call(308,b,pool,0,second),undefined);
  assert.equal(call(31,c,b),undefined);
  assert.equal(call(32,b),undefined);
  assert.equal(call(301,b),undefined);
  assert.equal(call(302,b,first),undefined);
  assert.equal(token(b),0xffffffff);
  cpu.u32(end-4,123);
  assert.throws(()=>call(31,end-4,a),/越界/);
  assert.throws(()=>call(303,end-4,pool,value('new')),/越界/);
  assert.equal(cpu.u32(end-4),123);
  assert.equal(heap.left,before);
  call(32,a);
  assert.ok(!heap.allocations.has(ptr));
});

test('failed table registration publishes neither a pool nor partial entries or pins',async()=>{
  const {cpu,heap,call,table,value,end}=await setup();
  table(second,['dynamic','unique','invalid']);
  cpu.u32(second+20,end-1);
  assert.throws(()=>call(34,pool,second),/越界/);
  assert.equal(cpu.u32(pool),0);
  assert.equal(heap.allocations.size,0);
  call(34,pool,table(first,[]));
  call(304,a,pool,value('dynamic'));
  const ptr=call(301,a)!;
  assert.throws(()=>call(34,pool,second),/越界/);
  call(32,a);
  assert.ok(!heap.allocations.has(ptr));
  assert.equal(call(308,b,pool,1,second),undefined);
  call(304,b,pool,value('unique'));
  assert.ok(heap.allocations.has(call(301,b)!));
  cpu.u32(second,4097);
  assert.throws(()=>call(34,pool,second),/过大/);
  cpu.u32(src,65537);
  assert.throws(()=>call(304,c,pool,src),/过长/);
  call(33,pool);
  assert.equal(heap.allocations.size,0);
});

test('service text shares folded guest strings, preserves bytes and owns exactly one reference',async()=>{
  const {cpu,heap,strings,call,table,value,token}=await setup();
  strings.open(pool,table(first,['GET']));
  const id=cpu.u32(pool);
  assert.equal(strings.fromText(id,'get',true),strings.tableToken(id,first,0));
  assert.equal(strings.text(id,strings.tableToken(id,first,0)!),'GET');
  assert.equal(strings.text(id,strings.fromText(id,'',false)),'');
  const saved=strings.fromText(id,'Success\xff',true);
  call(304,a,pool,value('success\xff'));
  assert.equal(token(a),saved);
  strings.release(id,saved);
  assert.equal(strings.text(id,saved),'Success\xff');
  call(32,a);
  assert.throws(()=>strings.text(id,saved),/无效/);
  assert.throws(()=>strings.fromText(id,'超出',false),/8 位/);
  assert.throws(()=>strings.fromText(id,'x'.repeat(65537),false),/过长/);
  const reserve=heap.alloc(heap.left);
  assert.throws(()=>strings.fromText(id,'OK',false),/内存不足/);
  heap.free(reserve,0);
  strings.close(pool);
  assert.equal(heap.allocations.size,0);
});
