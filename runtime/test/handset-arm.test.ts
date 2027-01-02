import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE,TRAP_BASE,TrapField} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {MemoryMeter} from '../src/core/handset/memory';
import {ArmCpu as MrpCpu} from '../src/core/mrp/cpu';
import {Heap as MrpHeap} from '../src/core/mrp/heap';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
test('MRP diagnostic step counts accumulate across independent ARM calls without changing their budgets',async()=>{
  const cpu=await MrpCpu.create(await wasm,1024*1024);
  cpu.u32(RAM_BASE,0xe3a00007); // MOV R0, #7
  cpu.u32(RAM_BASE+4,0xe12fff1e); // BX LR
  for(let call=1;call<=3;call++){
    assert.equal(await cpu.call(RAM_BASE,[],()=>0,{budget:3}),7);
    assert.equal(cpu.instructions,call*2);
  }
  await assert.rejects(cpu.call(RAM_BASE,[],()=>0,{budget:1}),/预算/);
  assert.equal(cpu.instructions,7);
});

test('host calls share a bounded per-instance snapshot and return with the saved ARM or Thumb state',async()=>{
  const cpu=await ArmCpu.create(await wasm,1024*1024),other=await MrpCpu.create(await wasm,1024*1024);
  const address=TRAP_BASE+8,sp=RAM_BASE+4096,lr=RAM_BASE+257;
  cpu.u32(RAM_BASE,0xe12fff12); // BX R2
  cpu.reg(0,0xfedcba98);cpu.reg(1,0x87654321);cpu.reg(2,address);
  cpu.reg(13,sp);cpu.reg(14,lr);cpu.reg(16,0xa0000010);
  cpu.branch(RAM_BASE);
  assert.equal(cpu.run(8),1);
  const snapshot=cpu.trapState!;
  assert.deepEqual([...snapshot],[1,sp,address,lr,0xfedcba98,0x87654321]);
  other.branch(TRAP_BASE);
  assert.equal(other.run(8),1);
  assert.equal(other.trapState![TrapField.PC],TRAP_BASE);
  assert.equal(snapshot[TrapField.PC],address);
  const saved=snapshot[TrapField.LR];
  cpu.exports.memory.grow(1);
  cpu.reg(14,0);
  cpu.returnFromHost(-1,saved);
  assert.deepEqual([cpu.reg(0),cpu.reg(1),cpu.reg(14),cpu.reg(15),cpu.reg(16)],
    [0xffffffff,0x87654321,lr,lr-1,0xa0000030]);
  cpu.u16(lr-1,0x4710); // BX R2
  assert.equal(cpu.run(8),1);
  assert.equal(cpu.trapState![TrapField.R0],0xffffffff);
  assert.equal(cpu.trapState!.buffer,cpu.exports.memory.buffer);
  cpu.returnFromHost(17,RAM_BASE);
  assert.deepEqual([cpu.reg(0),cpu.reg(15),cpu.reg(16)],[17,RAM_BASE,0xa0000010]);
  cpu.setBigEndian(true);
  cpu.branch(address);
  assert.equal(cpu.run(8),1);
  assert.equal(cpu.trapState,undefined);
});

test('ARM sessions share the memory implementation and isolate live pages and block ownership',async()=>{
  const first=await ArmCpu.create(await wasm,1024*1024),second=await MrpCpu.create(await wasm,1024*1024);
  const left=new Heap(first,RAM_BASE,RAM_BASE+128),right=new MrpHeap(second,RAM_BASE,RAM_BASE+128);
  assert.ok(second instanceof ArmCpu);
  assert.ok(right instanceof Heap);
  assert.throws(()=>new Heap(first,RAM_BASE-4,RAM_BASE+64),/越界/);
  assert.throws(()=>new Heap(first,RAM_BASE,RAM_BASE+first.size+1),/越界/);
  const a=left.alloc(13),b=right.alloc(13);
  assert.equal(a,b);
  first.u32(a,1234);
  assert.equal(second.u32(b),0);
  assert.equal(left.left,112);
  assert.throws(()=>left.free(a+8,8),/未知内存/);
  assert.equal(left.realloc(a,129),0);
  const moved=left.realloc(a,32);
  assert.equal(first.u32(moved),1234);
  assert.throws(()=>left.free(a),/未知内存/);
  left.free(moved);
  assert.equal(left.left,128);
  assert.equal(left.alloc(128),RAM_BASE);
  assert.equal(first.u32(a),0);
  assert.equal(right.left,112);
});

test('in-place shrink keeps borrowed pointers and releases only the aligned tail',async()=>{
  const cpu=await ArmCpu.create(await wasm,1024*1024),meter=new MemoryMeter(64);
  const heap=new Heap(cpu,RAM_BASE,RAM_BASE+64,meter);
  const ptr=heap.alloc(64);
  cpu.u32(ptr+4,421);
  assert.equal(heap.shrinkInPlace(ptr,65),false);
  assert.equal(heap.shrinkInPlace(ptr,13),true);
  assert.equal(cpu.u32(ptr+4),421);
  assert.equal(heap.allocationLength(ptr),16);
  assert.equal(meter.left,48);
  const tail=heap.alloc(48);
  assert.equal(tail,ptr+16);
  heap.free(ptr);heap.free(tail);
  assert.equal(heap.alloc(64),ptr);
});

test('aligned heap usage includes a moving realloc and counts simultaneous reservations only',async()=>{
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const total=new MemoryMeter(144,16);
  const first=new Heap(cpu,RAM_BASE,RAM_BASE+64,total);
  const second=new Heap(cpu,RAM_BASE+64,RAM_BASE+128,total);
  const a=first.alloc(9);
  assert.deepEqual(first.usage,{capacity:64,used:16,peak:16});
  const moved=first.realloc(a,25);
  assert.ok(moved);
  assert.deepEqual(first.usage,{capacity:64,used:32,peak:48});
  const other=second.alloc(0);
  assert.deepEqual(total.snapshot(),{capacity:144,used:56,peak:64});
  assert.equal(first.realloc(moved,40),0);
  assert.throws(()=>first.free(a));
  assert.deepEqual(first.usage,{capacity:64,used:32,peak:48});
  assert.deepEqual(total.snapshot(),{capacity:144,used:56,peak:64});
  first.free(moved);
  second.free(other);
  const all=second.alloc(64);
  assert.deepEqual(total.snapshot(),{capacity:144,used:80,peak:80});
  second.free(all);
  assert.throws(()=>total.change(-17),RangeError);
  assert.throws(()=>total.change(129),RangeError);
  assert.deepEqual(total.snapshot(),{capacity:144,used:16,peak:80});
});

test('event-scoped reuse delays recycling, rejects duplicate frees and still yields to allocation pressure',async()=>{
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE,RAM_BASE+128);
  const owner=heap.alloc(32);
  await assert.rejects(heap.withDeferredReuse(async()=>{
    heap.free(owner);
    assert.equal(heap.left,128);
    assert.throws(()=>heap.free(owner),/未知内存/);
    const temp=heap.alloc(16);
    assert.equal(temp,owner+32);
    heap.free(temp);
    await heap.withDeferredReuse(async()=>assert.equal(heap.alloc(128),owner));
    heap.free(owner);
    assert.equal(heap.usage.used,0);
    throw Error('leave');
  }),/leave/);
  assert.deepEqual(heap.freeBlocks,[{start:RAM_BASE,end:RAM_BASE+128}]);
  const ptr=heap.alloc(8);
  heap.free(ptr);
  assert.equal(heap.alloc(8),ptr);
});

test('MRP native list reconciliation accounts for guest allocations and preserves peaks on rejection',async()=>{
  const cpu=await MrpCpu.create(await wasm,1024*1024);
  const heap=new MrpHeap(cpu,RAM_BASE,RAM_BASE+128);
  const ptr=heap.alloc(9,true);
  heap.writeNative();
  const node=ptr+16;
  cpu.u32(node+4,80);
  heap.readNative(80);
  assert.deepEqual(heap.usage,{capacity:128,used:48,peak:48});
  cpu.u32(node+4,112);
  assert.throws(()=>heap.readNative(99),/空闲容量/);
  assert.equal(heap.left,80);
  heap.readNative(112);
  heap.free(ptr,9);
  assert.deepEqual(heap.usage,{capacity:128,used:0,peak:48});
});
