import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {DescriptorArrays} from '../src/core/symbian/descriptor-arrays';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const source=RAM_BASE+0x100, result=source+0x100;

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const traps:{library:string;slot:number}[]=[];
  const arrays=new DescriptorArrays(cpu,des,n=>heap.alloc(n),p=>heap.free(p,0),(library,slot)=>{
    traps.push({library,slot});
    return TRAP_BASE+(traps.length-1)*4;
  },reason=>{throw Error('leave '+reason);});
  const self=heap.alloc(28);
  des.initBuf16(source,64);
  function call(library:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return arrays.call(library,n);
  }
  const bafl=(n:number,...args:number[])=>call('bafl.dll',n,...args);
  function virtual(address:number,index:number,...args:number[]){
    const {library,slot}=traps[(cpu.u32(cpu.u32(address)+4*index)-TRAP_BASE)/4];
    return call(library,slot,...args);
  }
  return {cpu,heap,des,call,bafl,virtual,self,arrays};
}

test('BAFL owns UTF-16 copies, supports inline Count and exposes contiguous HBufC16 pointer records',async()=>{
  const {cpu,des,call,bafl,self}=await setup();
  assert.equal(bafl(169,self,1),self);
  assert.deepEqual([4,8,12].map(i=>cpu.u32(self+i)),[0,1,4]);
  const text='曲目\0😀\ud800';
  des.write16(source,text);
  assert.equal(bafl(43,self,source),0);
  des.write16(source,'插入');
  assert.equal(bafl(44,self,0,source),0);
  des.write16(source,'');
  assert.equal(bafl(43,self,source),0);
  assert.equal(cpu.u32(self+4),3);
  assert.equal(bafl(311,self),3);
  assert.equal(call('euser.dll',246,self),3);
  const first=call('euser.dll',1553,self,0)!;
  assert.equal(call('euser.dll',243,self,1),first+4);
  assert.equal(des.read16(cpu.u32(first)),'插入');
  assert.equal(des.read16(cpu.u32(first+4)),text);
  assert.equal(bafl(312,result,self,1),result);
  assert.equal(cpu.u32(result),0x10000000|text.length);
  assert.equal(cpu.u32(result+4),cpu.u32(first+4)+4);
  assert.equal(des.read16(result),text);
  assert.equal(bafl(312,result,self,2),result);
  assert.equal(des.read16(result),'');
  assert.equal(bafl(41,self,0),0);
  assert.equal(des.read16(cpu.u32(first)),text);
  assert.equal(bafl(42,self,0,2),0);
  assert.equal(cpu.u32(self+4),0);
  assert.equal(bafl(43,self,source),0);
  assert.equal(bafl(40,self),0);
  assert.equal(bafl(311,self),0);
});

test('both EABI vtables resolve Count, hidden-result MdcaPoint and the adjusted deleting destructor',async()=>{
  const {cpu,heap,des,bafl,virtual,self}=await setup();
  const mixin=self+24;
  bafl(170,self,4);
  const afterInit=heap.allocations.size;
  des.write16(source,'第 1 项');
  bafl(43,self,source);
  assert.equal(cpu.u32(cpu.u32(mixin)-8)|0,-24);
  assert.equal(virtual(self,3,self),1);
  assert.equal(virtual(mixin,2,mixin),1);
  assert.equal(bafl(413,mixin),1);
  assert.equal(virtual(self,4,result,self,0),result);
  assert.equal(des.read16(result),'第 1 项');
  assert.equal(virtual(mixin,3,result,mixin,0),result);
  assert.equal(des.read16(result),'第 1 项');
  assert.equal(virtual(mixin,1,mixin),0);
  assert.equal(heap.allocations.has(self),false);
  assert.equal(heap.allocations.size,afterInit-1);
  assert.equal(bafl(171,self),undefined);
});

test('a non-deleting destructor frees only owned records and leaves unrelated allocations intact',async()=>{
  const {cpu,heap,call,bafl,self}=await setup();
  const unrelated=heap.alloc(16);
  bafl(169,self,4);
  bafl(43,self,source);
  const slot=call('euser.dll',1553,self,0)!;
  const owned=cpu.u32(slot);
  cpu.u32(slot,unrelated);
  assert.equal(bafl(172,self),self);
  assert.ok(heap.allocations.has(unrelated));
  assert.ok(heap.allocations.has(self));
  assert.ok(!heap.allocations.has(owned));
  assert.ok(!heap.allocations.has(slot));
  assert.equal(bafl(169,self,1),self);
  assert.equal(bafl(171,self),0);
  assert.ok(!heap.allocations.has(self));
});

test('many small label arrays may coexist while a view is being built, with a finite live limit',async()=>{
  const {heap,bafl}=await setup();
  const headers=Array.from({length:1025},()=>heap.alloc(28));
  for(const address of headers.slice(0,-1))assert.equal(bafl(169,address,1),address);
  const last=headers.at(-1)!;
  assert.throws(()=>bafl(169,last,1),/数量超过预算/);
  assert.equal(bafl(171,headers[0]),0);
  assert.equal(bafl(169,last,1),last);
  for(const address of headers.slice(1))assert.equal(bafl(171,address),0);
});

test('invalid calls preserve array contents and unrelated arrays fall through',async()=>{
  const {cpu,des,call,bafl,self}=await setup();
  assert.throws(()=>bafl(169,self,0),/初始化/);
  assert.throws(()=>bafl(169,self,-1),/初始化/);
  bafl(169,self,2);
  des.write16(source,'test');
  bafl(43,self,source);
  assert.throws(()=>bafl(44,self,2,source),/插入/);
  assert.throws(()=>bafl(41,self,-1),/删除/);
  assert.throws(()=>bafl(42,self,0,-1),/删除/);
  assert.throws(()=>bafl(312,result,self,1),/越界/);
  assert.throws(()=>bafl(312,RAM_BASE+cpu.size-4,self,0),/越界/);
  assert.throws(()=>call('euser.dll',1553,self,1),/越界/);
  assert.equal(call('euser.dll',1553,source,0),undefined);
  assert.equal(call('efsrv.dll',169,self,0),undefined);
  assert.equal(bafl(258,self),undefined);
  assert.equal(bafl(311,self),1);
  assert.equal(des.read16(bafl(312,result,self,0)!),'test');
});

test('CDesC8ArrayFlat and Seg own raw bytes including NUL, and dispose through both bases',async()=>{
  const {cpu,des,call,heap,bafl,virtual,self}=await setup();
  des.initBuf8(source,64);
  for(const ctor of [103,77]){
    assert.equal(bafl(ctor,self,2),self);
    des.write8(source,'\xff\0A');
    bafl(18,self,source);
    des.write8(source,'');
    bafl(19,self,0,source);
    assert.equal(virtual(self,3,self),2);
    const slot=call('euser.dll',1553,self,1)!;
    assert.deepEqual([...cpu.read(cpu.u32(slot)+4,3)],[255,0,65]);
    assert.equal(des.read8(virtual(self+24,3,result,self+24,1)!),'\xff\0A');
    assert.equal(bafl(16,self,0),0);
    assert.equal(des.read8(bafl(297,result,self,0)!),'\xff\0A');
    assert.equal(bafl(15,self),0);
    assert.equal(bafl(409,self+24),0);
    if(ctor===103)assert.equal(bafl(106,self),self);
    else assert.equal(virtual(self+24,1,self+24),0);
    assert.equal(heap.allocations.has(self),ctor===103);
  }
});

test('segmented arrays sort and find by descriptor contents and preserve ownership on duplicate leave',async()=>{
  const {cpu,des,bafl,self}=await setup();
  bafl(98,self,2);
  assert.equal(bafl(309,self,source,result,0),-1);
  assert.equal(cpu.u32(result),0);
  for(const name of ['Zoo','a','baa']){
    des.write16(source,name);
    bafl(43,self,source);
  }
  bafl(39,self,3);
  const at=(i:number)=>des.read16(bafl(312,result,self,i)!);
  assert.deepEqual([at(0),at(1),at(2)],['a','baa','Zoo']);
  des.write16(source,'zoo');
  assert.equal(bafl(309,self,source,result,0),1);
  assert.equal(cpu.u32(result),3);
  assert.equal(bafl(309,self,source,result,3),0);
  assert.equal(cpu.u32(result),2);
  assert.throws(()=>bafl(37,self,source,3),/leave -11/);
  assert.equal(bafl(311,self),3);
  assert.equal(bafl(38,self,source,3),3);
  des.write16(source,'b');
  assert.notEqual(bafl(310,self,source,result,3),0);
  assert.equal(cpu.u32(result),1);
  assert.equal(bafl(37,self,source,3),1);
  assert.equal(at(1),'b');
  assert.equal(bafl(101,self),self);
});

test('resource arrays retain empty strings and byte alignment and free partial reads on failure',async()=>{
  const {arrays,bafl,des,heap}=await setup();
  const data=Uint8Array.of(3,0,1,0xab,0x2d,0x4e,0,1,65,0);
  const ptr=arrays.fromResource(data,2);
  data.fill(0);
  assert.deepEqual([0,1,2].map(i=>des.read16(bafl(312,result,ptr,i)!)),['中','','A']);
  assert.equal(bafl(171,ptr),0);
  const before=heap.allocations.size;
  assert.throws(()=>arrays.fromResource(Uint8Array.of(2,0,1,0xab,0,0,1,0xab),2),/截断/);
  assert.throws(()=>arrays.fromResource(Uint8Array.of(1,0,1,0,65,0),2),/对齐/);
  assert.equal(heap.allocations.size,before);
  const bytes=arrays.fromResource(Uint8Array.of(2,0,1,0xff,2,0,1),1);
  assert.equal(des.read8(bafl(297,result,bytes,1)!),'\0\x01');
  assert.equal(bafl(105,bytes),0);
  const odd=arrays.readArray(Uint8Array.of(1,0,1,0x2d,0x4e,0x7f),2,3);
  assert.equal(odd.offset,5);
  assert.equal(des.read16(bafl(312,result,odd.self,0)!),'中');
  assert.equal(bafl(171,odd.self),0);
});
