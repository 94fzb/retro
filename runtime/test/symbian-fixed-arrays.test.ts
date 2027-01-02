import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';
import {Descriptors} from '../src/core/symbian/descriptors';
import {ColumnLists} from '../src/core/symbian/column-list';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const source=RAM_BASE+0x100,constructor=RAM_BASE+0x200;
const key=RAM_BASE+0x300,out=key+32;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const self=heap.alloc(24);
  const allocator={fail:false};
  const arrays=new FixedArrays(cpu,size=>allocator.fail?0:heap.alloc(size),address=>{
    // Make stale reads from a moved array visible even before its next reuse.
    cpu.fill(address,0xa5,heap.allocationLength(address,0));
    heap.free(address,0);
  },reason=>{throw Error('leave '+reason);},(lib,n)=>{assert.equal(lib,'euser.dll');return n;});
  function call(n:number,a:number,b=0,c=0,d=0){
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    return arrays.call(n);
  }
  const count=()=>cpu.u32(self+4);
  const at=(index:number)=>call(1553,self,index)!;
  function insert(index:number,value:number){
    cpu.u32(source,value);cpu.u32(source+4,~value);
    assert.equal(call(250,self,index,source),0);
  }
  function check(expected:number[]){
    assert.equal(count(),expected.length);
    for(const [i,value] of expected.entries()){
      const address=at(i);
      assert.equal(address,at(0)+8*i);
      assert.equal(cpu.u32(address),value);
      assert.equal(cpu.u32(address+4),~value>>>0);
    }
  }
  return {cpu,heap,self,allocator,arrays,call,count,at,insert,check};
}

test('column list data preserves sparse column settings and owns only the current icon array',async()=>{
  const {cpu,heap,self,arrays,call}=await setup();
  const deleted:number[]=[];
  const columns=new ColumnLists(cpu,arrays,n=>heap.alloc(n),p=>heap.free(p,0),(_,n)=>n,
    reason=>{throw Error('Leave '+reason);},async(n,ptr)=>{
      deleted.push(ptr);
      if(n===266)return call(n,ptr)!;
      assert.equal(n,100);
      assert.equal(cpu.u32(self+4),0);
      heap.free(ptr,0);return 0;
    });
  const service=(n:number,a=0,b=0,c=0)=>{
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
    return columns.call(n);
  };
  const list=service(216) as number;
  assert.equal(service(458,list),-1);
  assert.equal(service(469,list,3),0);
  assert.equal(service(203,list,5,1),0);
  assert.equal(service(209,list,2,48),0);
  assert.equal(service(206,list,2,2),0);
  assert.equal(service(458,list),5);
  assert.equal(service(467,list,5),1);
  assert.equal(service(467,list,2),0);
  assert.equal(service(469,list,2),48);
  assert.equal(service(466,list,2),2);
  assert.throws(()=>service(203,list,-1,1),/Leave -6/);
  const previous=heap.alloc(24),icon=heap.alloc(12);
  call(259,previous,2);call(259,self,2);
  cpu.u32(icon,icon+4);cpu.u32(icon+8,100);cpu.u32(source,icon);
  call(250,self,0,source);
  service(192,list,previous);service(192,list,self);
  assert.equal(service(482,list),self);
  assert.equal(await service(cpu.u32(cpu.u32(list)+4),list),0);
  assert.deepEqual(deleted,[icon,self]);
  assert.equal(service(458,list),undefined);
  assert.equal(heap.allocations.has(previous),true);
  for(const ptr of [self,list,icon])assert.equal(heap.allocations.has(ptr),false);
});

test('CArrayFixBase moves complete records on growth, insertion and deletion and updates inline Count',async()=>{
  const {cpu,heap,self,call,at,insert,check}=await setup();
  assert.equal(call(254,self,constructor,8,2),self);
  check([]);
  insert(0,1);insert(1,3);
  const old=at(0);
  insert(1,2);
  assert.notEqual(at(0),old);
  assert.equal(heap.allocations.has(old),false);
  insert(0,0xffffffff);
  cpu.fill(source,0,8);
  check([0xffffffff,1,2,3]);
  assert.equal(call(247,self,1),0);
  check([0xffffffff,2,3]);
  assert.equal(call(247,self,2),0);
  assert.equal(call(247,self,0),0);
  check([2]);
  assert.equal(call(245,self),0);
  check([]);
  assert.throws(()=>at(0));
  insert(0,0x80000000);
  check([0x80000000]);
});

test('CArrayFixFlat handles run insertion, contiguous input, compression and deleting cleanup',async()=>{
  for(const ordinal of [259,260,264,265]){
    const {cpu,self,call,at,heap}=await setup();
    assert.equal(call(ordinal,self,2),self);
    cpu.u32(source,7);cpu.u32(source+4,8);
    call(251,self,0,source,2);
    call(240,self,1,at(1),4);
    assert.deepEqual(Array.from({length:call(246,self)!},(_,i)=>cpu.u32(at(i))),[7,8,8,8,8,8]);
    const old=at(0);
    assert.throws(()=>call(248,self,1,6),/越界/);
    call(248,self,1,4);
    call(253,self);
    assert.equal(heap.allocations.has(old),false);
    assert.equal(cpu.u32(call(243,self,1)!),8);
    const records=at(0);
    call(cpu.u32(cpu.u32(self)+4),self);
    assert.equal(heap.allocations.has(records)||heap.allocations.has(self),false);
  }
});

test('InsertL snapshots an element of the same array before reallocating or shifting records',async()=>{
  const {self,call,at,insert,check}=await setup();
  call(254,self,constructor,8,2);
  insert(0,10);insert(1,20);
  assert.equal(call(250,self,0,at(1)),0);
  check([20,10,20]);
  assert.equal(call(250,self,0,at(1)),0);
  check([10,20,10,20]);
});

test('At exposes packed odd-sized guest records and modifications survive Delete',async()=>{
  const {cpu,self,call,at,count}=await setup();
  call(254,self,constructor,3,4);
  for(const value of [7,8,9]){
    cpu.write(source,[value,0,255,128]);
    call(250,self,count(),source);
  }
  assert.equal(at(1),at(0)+3);
  assert.equal(at(2),at(0)+6);
  cpu.write(at(2),[0x80,0,1]);
  call(247,self,0);
  assert.equal(count(),2);
  assert.deepEqual([...cpu.read(at(0),6)],[8,0,255,128,0,1]);
});

test('non-deleting D1 releases only array storage and permits reuse of its object address',async()=>{
  const {cpu,heap,self,call,at,insert}=await setup();
  const unrelated=heap.alloc(16),freeBefore=heap.left;
  cpu.u32(unrelated,0x12345678);
  call(254,self,constructor,8,1);
  for(let i=0;i<20;i++)insert(i,i);
  cpu.u32(at(0),unrelated);
  assert.equal(call(257,self),self);
  assert.equal(heap.left,freeBefore);
  assert.equal(heap.allocations.has(self),true);
  assert.equal(heap.allocations.has(unrelated),true);
  assert.equal(cpu.u32(unrelated),0x12345678);
  assert.equal(call(257,self),undefined);
  assert.equal(call(1553,self,0),undefined);
  assert.equal(call(254,self,constructor,8,1),self);
  insert(0,5);
  call(245,self);
  assert.equal(heap.left,freeBefore);
  call(257,self);
  assert.equal(heap.left,freeBefore);
});

test('invalid sizes, guest ranges or indices and failed expansion preserve all live records',async()=>{
  const {cpu,heap,allocator,self,call,at,insert,check}=await setup();
  const end=RAM_BASE+cpu.size;
  for(const [size,granularity] of [[0,1],[8,0],[-1,1],[8,-1]])
    assert.throws(()=>call(254,self,constructor,size,granularity),/参数/);
  for(const address of [RAM_BASE-4,end-4])
    assert.throws(()=>call(254,address,constructor,8,1),/越界/);
  assert.equal(call(1553,source,0),undefined);
  call(254,self,constructor,8,1);
  insert(0,42);
  const first=at(0),remaining=heap.left;
  assert.throws(()=>call(254,self,constructor,4,2),/参数/);
  for(const index of [-1,1]){
    assert.throws(()=>at(index),/越界/);
    assert.throws(()=>call(247,self,index),/越界/);
  }
  for(const index of [-1,2])assert.throws(()=>call(250,self,index,source),/越界/);
  assert.throws(()=>call(250,self,1,end-4),/越界/);
  allocator.fail=true;
  assert.throws(()=>call(250,self,1,source),/内存不足/);
  assert.equal(heap.left,remaining);
  assert.equal(at(0),first);
  check([42]);
  allocator.fail=false;
  insert(1,9);
  check([42,9]);
});

test('FindIsq returns the last signed comparison and the matching or insertion index',async()=>{
  const {cpu,self,call,count}=await setup();
  call(254,self,constructor,4,64);
  assert.equal(call(220,key,0,21),key); // ECmpTInt
  const search=(n:number,value:number,result:number,index:number)=>{
    cpu.u32(source,value);
    cpu.u32(out,0xffffffff);
    assert.equal(call(n,self,source,key,out),result);
    assert.equal(cpu.u32(out),index);
  };
  search(1558,0,-1,0);
  search(1556,0,-1,0);
  for(const [value,index] of [[2,0],[-3,0],[0,1],[4,3]]){
    cpu.u32(source,value);
    assert.equal(call(239,self,source,key),index);
  }
  search(1558,-4,1,0);
  search(1558,-2,-1,1);
  search(1558,0,0,1);
  search(1558,1,1,2);
  search(1558,2,0,2);
  search(1558,5,-1,4);
  search(1556,-3,0,0);
  search(1556,-4,1,4);
  cpu.u32(source,0);
  assert.throws(()=>call(239,self,source,key),/leave -11/);
  assert.equal(count(),4);
  assert.equal(call(242,self,source,key),2);
  assert.equal(count(),5);
  search(1556,0,0,1);
  search(1558,0,0,2);
});

test('Sort uses numeric signedness and field width and moves complete records in place',async()=>{
  const {cpu,self,call,insert,at,check}=await setup();
  call(254,self,constructor,8,8);
  const items=[0x80000002,0x7fffffff,0x00008080,0x00000001];
  items.forEach((value,i)=>insert(i,value));
  const start=at(0);
  for(const [type,order] of [
    [18,[2,1,3,0]],[19,[2,1,3,0]],[20,[0,3,2,1]],[21,[0,3,2,1]],
    [22,[3,0,2,1]],[23,[3,0,2,1]],[24,[3,2,1,0]],[25,[3,2,1,0]],
  ] as const){
    assert.equal(call(223,key,0,type),key);
    assert.equal(call(244,self,key),0);
    assert.equal(at(0),start);
    check(order.map(i=>items[i]));
  }
  call(220,key,4,25);
  assert.equal(call(244,self,key),0);
  check([items[0],items[1],items[2],items[3]]);
});

test('TInt64 sorting preserves low bits beyond the safe integer range',async()=>{
  const {cpu,self,call,at}=await setup();
  call(254,self,constructor,8,4);
  call(220,key,0,26);
  const items=[[2,0x40000000],[1,0x40000000],[0x80000000,0xffffffff],[0,0x80000000]];
  for(const [index,[low,high]] of items.entries()){
    cpu.u32(source,low);cpu.u32(source+4,high);
    call(250,self,index,source);
  }
  assert.equal(call(244,self,key),0);
  for(const [index,item] of items.reverse().entries())
    assert.deepEqual([cpu.u32(at(index)),cpu.u32(at(index)+4)],item);
});

test('a copied TKeyArrayFix dispatches Compare, At and Set including KIndexPtr after array growth',async()=>{
  const {cpu,self,call,at,insert}=await setup();
  call(254,self,constructor,8,1);
  call(220,key,4,25);
  const copy=out+8;
  cpu.write(copy,cpu.read(key,28));
  assert.equal(cpu.u32(copy+4),4);
  assert.equal(cpu.u32(copy+12),25);
  assert.equal(call(1557,self,copy),0);
  const table=cpu.u32(copy);
  const slot=(i:number,b:number,c=0)=>call(cpu.u32(table+4*i),copy,b,c);
  assert.equal(cpu.u32(copy+20),8);
  assert.equal(slot(2,cpu.u32(copy+24),8),0);
  insert(0,2);insert(1,7);
  assert.equal(slot(1,1),at(1)+4);
  assert.equal(slot(0,0,1),1);
  assert.equal(slot(0,1,0),-1);
  assert.equal(call(1556,self,source,copy,out),0);
  assert.equal(cpu.u32(out),1);
  assert.equal(slot(1,-1),source+4);
  assert.equal(slot(0,1,-1),0);
  assert.throws(()=>slot(1,2),/下标越界/);
  call(257,self);
  assert.equal(slot(1,0),undefined);
});

test('TKeyArrayFix descriptor keys sort full records and search Unicode and 8-bit values',async()=>{
  const {cpu,self,call,at}=await setup();
  const des=new Descriptors(cpu);
  call(254,self,constructor,32,2);
  const record=(id:number,text:string)=>{
    cpu.u32(source,id);
    des.initBuf16(source+4,6);des.write16(source+4,text);
    des.initBuf8(source+24,0);
    return source;
  };
  call(250,self,0,record(1,'Zulu'));call(250,self,1,record(2,'alpha'));
  assert.equal(call(221,key,4,3),key);
  assert.equal(cpu.u32(key+12),12);
  assert.equal(call(244,self,key),0);
  assert.deepEqual([cpu.u32(at(0)),cpu.u32(at(1))],[2,1]);
  assert.equal(call(1558,self,record(0,'ALPHA'),key,out),0);
  assert.equal(cpu.u32(out),0);
  for(const [i,name] of ['B','A'].entries()){
    des.initBuf8(at(i)+4,16);des.write8(at(i)+4,name);
  }
  assert.equal(call(218,key,4,1),key);
  assert.equal(call(244,self,key),0);
  assert.equal(cpu.u32(at(0)),1);
  assert.throws(()=>call(221,key,0,9),/数组键/);
});

test('TKeyArrayFix fixed text compares bounded raw code units including embedded zeroes',async()=>{
  const {cpu,self,call,at}=await setup();
  call(254,self,constructor,8,4);
  for(const [index,bytes] of [[0,66,0,0,0,3,0],[1,97,0,0,0,5,0],[2,66,0,0,0,1,0]].entries()){
    cpu.write(source,bytes);
    call(250,self,index,source);
  }
  const values=()=>[0,1,2].map(i=>cpu.read(at(i),1)[0]);
  call(219,key,1,4,5);
  assert.equal(call(244,self,key),0);
  assert.deepEqual(values(),[1,2,0]);
  for(const [i,value] of [93,95,94].entries())cpu.u16(at(i)+4,value);
  call(222,key,2,0,2);
  assert.equal(call(244,self,key),0);
  assert.deepEqual(values(),[1,0,2]);
  call(222,key,2,0,4);
  assert.throws(()=>call(244,self,key),/数组键越界/);
  assert.throws(()=>call(219,key,0,1,-1),/数组键/);
});

test('derived TKeyArrayFix sorting calls guest Set, Compare and At on pointer records',async()=>{
  const {cpu,self,arrays,call,at,insert}=await setup();
  const des=new Descriptors(cpu),table=out+64,values=[out+96,out+136,out+176];
  call(254,self,constructor,4,3);
  for(const [index,name] of ['Zulu','alpha','Bravo'].entries()){
    des.initBuf16(values[index],12);
    des.write16(values[index],name);
    insert(index,values[index]);
  }
  call(221,key,0,3);
  cpu.u32(key,table);
  cpu.u32(table,1599);cpu.u32(table+4,3000);cpu.u32(table+8,217);
  const slots:number[]=[];
  async function invoke(fn:number,ptr:number,left:number,right=0):Promise<number>{
    assert.equal(ptr,key);
    slots.push(fn);
    if(fn===217)return call(217,ptr,left,right)!;
    if(fn===3000)return cpu.u32(at(left)); // guest At unwraps a descriptor pointer
    if(fn===3001)return cpu.u32(at(right))-cpu.u32(at(left));
    assert.equal(fn,1599);
    cpu.reg(0,ptr);cpu.reg(1,left);cpu.reg(2,right);
    return arrays.keyCall(1599,invoke)!;
  }
  const sort=async()=>{
    cpu.reg(0,self);cpu.reg(1,key);
    assert.equal(await arrays.keyCall(244,invoke),0);
  };
  await sort();
  assert.deepEqual(slots.slice(0,4),[217,1599,3000,3000]);
  assert.deepEqual([0,1,2].map(i=>cpu.u32(at(i))),[values[1],values[2],values[0]]);
  slots.length=0;
  call(223,key,0,0);
  cpu.u32(key,table);
  cpu.u32(table,3001);
  await sort();
  assert.equal(slots[0],217);
  assert.ok(slots.includes(3001));
  assert.ok(!slots.includes(3000));
  assert.deepEqual([0,1,2].map(i=>cpu.u32(at(i))),[...values].reverse());
});

test('guest comparators cannot reorder a freed or resized fixed array',async()=>{
  const {cpu,self,arrays,call,insert,count}=await setup();
  call(254,self,constructor,8,2);
  insert(0,4);insert(1,3);
  call(220,key,0,21);
  const table=out+64;
  cpu.u32(key,table);cpu.u32(table,3000);cpu.u32(table+8,217);
  cpu.reg(0,self);cpu.reg(1,key);
  await assert.rejects(async()=>arrays.keyCall(244,async(fn,...args)=>{
    if(fn===217)return call(217,args[0],args[1],args[2])!;
    call(245,self);
    return -1;
  }),/排序期间数组已变更/);
  assert.equal(count(),0);
});

test('invalid offsets and widths fail before sorting or writing a search result',async()=>{
  const {cpu,self,call,insert,check}=await setup();
  call(254,self,constructor,8,1);
  insert(0,2);insert(1,1);
  assert.throws(()=>call(220,key,-1,21),/数组键/);
  assert.throws(()=>call(220,key,0,27),/数组键/);
  assert.throws(()=>call(223,RAM_BASE+cpu.size-24,0,21),/越界/);
  call(223,key,5,21);
  cpu.u32(out,42);
  for(const n of [1556,1558])assert.throws(()=>call(n,self,source,key,out),/数组键越界/);
  assert.equal(cpu.u32(out),42);
  assert.throws(()=>call(244,self,key),/数组键越界/);
  check([2,1]);
});
