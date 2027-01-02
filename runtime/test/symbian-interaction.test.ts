import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {heapSort,pointerSearch,recordSearch,sortRecords} from '../src/core/symbian/array-sort';
import {handleWsEvent,isSymbianKey,rawKey,sendKey,sendScan,setRawScan,windowKeyOverride} from '../src/core/symbian/input';
import {readE32Image} from '../src/core/symbian/e32';
import {exe} from './fixtures/symbian';
import {Callbacks} from '../src/core/symbian/callbacks';
import {ActiveScheduler} from '../src/core/symbian/active';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const ui=RAM_BASE+512,table=ui+64,event=table+128,handler=event+128;

test('S60 key events carry raw scans and separate translated character events',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(ui,table);cpu.u32(table+7*4,handler);
  const events:number[][]=[];
  async function invoke(target:number,self:number,addr:number,type:number){
    assert.equal(target,handler);assert.equal(self,ui);
    events.push([type,cpu.u32(addr),cpu.u32(addr+4),cpu.u32(addr+8),cpu.u32(addr+12)]);
    return 1;
  }
  for(const key of ['Enter','ArrowRight','SoftRight','Clear','*','#',...'0123456789']){
    assert.ok(isSymbianKey(key));
    for(const down of [true,false])await sendKey(cpu,event,ui,{key,down},invoke);
  }
  assert.equal(isSymbianKey('Backspace'),false);
  const digits=Array.from({length:10},(_,i)=>[48+i,48+i]);
  assert.deepEqual(events,[[0xf845,0xa7],[0xf808,0xf],[0xf843,0xa5],[8,1],[42,0x85],[35,0x7f],...digits].flatMap(([char,scan])=>[
    [3,0,scan,0,0],[1,char,scan,0,0],[2,0,scan,0,0],
  ]));
});

test('physical keys reach an E32 HandleWsEventL override before any control receives a key',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const modules=[{entry:handler,image:readE32Image(exe([0xe12fff1e,0x47704770]))}];
  cpu.u32(ui,table);cpu.u32(table+7*4,handler);
  for(const ptr of [0,handler-4,handler+2,handler+8,0xf0000100]){
    cpu.u32(table+4*4,ptr);
    assert.equal(windowKeyOverride(cpu,ui,modules),undefined);
  }
  for(const ptr of [handler,handler+7]){
    cpu.u32(table+4*4,ptr);
    assert.equal(windowKeyOverride(cpu,ui,modules),ptr);
  }
  const received:number[][]=[];
  const consume=async(type:number)=>{received.push([type,cpu.u32(event),cpu.u32(event+4)]);};
  for(const down of [true,false])await sendKey(cpu,event,ui,{key:'SoftLeft',down},
    async()=>assert.fail('duplicate HandleKeyEventL'),()=>assert.fail('premature control dispatch'),consume);
  assert.deepEqual(received,[[3,0,0xa4],[1,0xf842,0xa4],[2,0,0xa4]]);
});

test('delegated softkeys retain down/up and only a translated key can run a CBA command',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(ui,table);cpu.u32(table+7*4,handler);
  const received:(string|number[])[]=[];
  const invoke=async(fn:number,self:number,addr:number,type:number)=>{
    assert.equal(fn,handler);assert.equal(self,ui);
    received.push([type,cpu.u32(addr),cpu.u32(addr+4)]);
    return 0;
  };
  const delegate=async(type:number)=>{
    cpu.u32(event,type);
    await handleWsEvent(cpu,event,ui,invoke,()=>[],async key=>{
      if(key==='SoftRight')return false; // Missing, hidden or dimmed command.
      received.push(key);return true;
    });
  };
  for(const key of ['SoftLeft','SoftRight'] as const)
    for(const down of [true,false])await sendKey(cpu,event+16,ui,{key,down},invoke,undefined,delegate);
  assert.deepEqual(received,[
    [3,0,0xa4],'SoftLeft',[2,0,0xa4],
    [3,0,0xa5],[1,0xf843,0xa5],[2,0,0xa5],
  ]);
});

test('CCoeAppUi routes TWsEvent by type and filters protected EEventUser data',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(ui,table);
  for(const slot of [7,10,11])cpu.u32(table+4*slot,handler+slot);
  const calls:number[][]=[];
  const invoke=async(...args:number[])=>{calls.push(args);return 0;};
  for(const [type,data] of [[1,0xf842],[1000,100],[1000,199],[1000,0xf863],[1001,0]]){
    cpu.u32(event,type);cpu.u32(event+16,data);
    assert.equal(await handleWsEvent(cpu,event,ui,invoke,()=>[]),0);
  }
  assert.deepEqual(calls,[
    [handler+7,ui,event+16,1],[handler+10,ui,event],[handler+11,ui,1001,event],
  ]);
});

test('raw keypad events use EABI layout and cannot choose commands or cross a modal transition',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  cpu.u32(ui,table);cpu.u32(table+7*4,handler);
  cpu.fill(event,0xfe,20);
  setRawScan(cpu,event,3,0x41,0x100000002);
  assert.deepEqual([0,4,8,12,16].map(i=>cpu.u32(event+i)),[0xfefefe03,2,0x41,0,0xfefefefe]);
  for(const scan of [3,4,0xa4,0xa5,0xa7,0xffffffff])assert.equal(rawKey(3,scan),undefined);
  assert.equal(rawKey(1,0x31),undefined);
  const events:number[][]=[];
  let allow=true;
  async function dispatch(target:number,self:number,addr:number,type:number){
    assert.equal(target,handler);assert.equal(self,ui);
    events.push([type,cpu.u32(addr),cpu.u32(addr+4)]);
    if(cpu.u32(addr+4)===0x32)allow=false;
    return 1;
  }
  for(const scan of [0x31,0x19,0x41,0x5b,0x32,0x33]){
    for(const type of [3,4])await sendScan(cpu,event,ui,rawKey(type,scan)!,dispatch,undefined,()=>allow);
  }
  assert.deepEqual(events,[
    [3,0,0x31],[1,0x31,0x31],[2,0,0x31],
    [3,0,0x19],[2,0,0x19],
    [3,0,0x41],[1,0x61,0x41],[2,0,0x41],
    [3,0,0x5b],[2,0,0x5b],
    [3,0,0x32],
  ]);
});

test('ESTLIB qsort passes record addresses and rejects invalid record sizes',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  [15,2,77,4].forEach((n,i)=>cpu.u32(table+i*4,n));
  const compare=async(fn:number,a:number,b:number)=>{
    assert.equal(fn,handler);
    return cpu.u32(a)-cpu.u32(b);
  };
  await sortRecords(cpu,table,4,4,handler,compare);
  assert.deepEqual([0,1,2,3].map(i=>cpu.u32(table+4*i)),[2,4,15,77]);
  await assert.rejects(sortRecords(cpu,table,4,0,handler,compare),/无效/);
  await assert.rejects(sortRecords(cpu,table,65536,65536,handler,compare),/无效/);
});

test('RArray HeapSort calls the guest comparator with intact multiword records',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const keys=[3,-1,0,18,-5,-1,7];
  cpu.u32(ui,keys.length);cpu.u32(ui+4,table);cpu.u32(ui+8,8);cpu.u32(ui+16,keys.length);
  keys.forEach((n,i)=>{cpu.u32(table+8*i,n);cpu.u32(table+8*i+4,i);});
  const compare=async (fn:number,a:number,b:number)=>{
    assert.equal(fn,handler);
    return ((cpu.u32(a)|0)-(cpu.u32(b)|0))>>>0;
  };
  await heapSort(cpu,ui,handler,compare);
  const sorted=keys.map((_,i)=>{
    const n=cpu.u32(table+i*8)|0;
    assert.equal(keys[cpu.u32(table+i*8+4)],n);
    return n;
  });
  assert.deepEqual(sorted,[...keys].sort((a,b)=>a-b));
  cpu.u32(ui,keys.length+1);
  await assert.rejects(heapSort(cpu,ui,handler,compare),/数组无效/);
});

test('CIdle repeats while requested, CPeriodic re-arms before a callback cancels it',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const heap=new Heap(cpu,ui+1024,ui+8192);
  const slots=new Map<number,[string,number]>();
  let idle=0,periodic=0,timer=0;
  const run=async (target:number,self:number):Promise<number>=>{
    const slot=slots.get(target);
    if(slot){
      cpu.reg(0,self);
      return (await callbacks.call(...slot))!;
    }
    if(target===handler){
      assert.equal(self,1);
      return Number(++idle<3);
    }
    assert.equal(target,handler+4);
    assert.equal(self,123);
    assert.equal(cpu.u32(timer+8)&1,1);
    if(++periodic===2)await scheduler.call(1088,timer);
    return 0;
  };
  const scheduler=new ActiveScheduler(cpu,run);
  const callbacks=new Callbacks(cpu,scheduler,n=>heap.alloc(n),p=>heap.free(p,0),(name,n)=>{
    const slot=ui+4*slots.size;slots.set(slot,[name,n]);return slot;
  },run);
  cpu.reg(0,-100);
  const object=(await callbacks.call('euser.dll',679))!;
  cpu.reg(0,object);cpu.reg(1,handler);cpu.reg(2,1);
  await callbacks.call('euser.dll',681);
  assert.equal((await scheduler.runSlice(5,0)).state,'idle');
  assert.equal(idle,3);
  cpu.reg(0,0);
  timer=(await callbacks.call('euser.dll',1379))!;
  cpu.reg(0,timer);cpu.reg(1,4);cpu.reg(2,8);cpu.reg(3,handler+4);
  cpu.reg(13,event);cpu.u32(event,123);
  await callbacks.call('euser.dll',1381);
  assert.equal((await scheduler.runSlice(5,3)).callbacks,0);
  assert.equal((await scheduler.runSlice(5,20)).state,'idle');
  assert.equal(periodic,2);
  cpu.reg(0,timer);await callbacks.call('CPeriodic',1);
  cpu.reg(0,object);await callbacks.call('CIdle',1);
  assert(!heap.allocations.has(timer)&&!heap.allocations.has(object));
});

test('S60 offers each event to the current controls and stops only on consumption',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const first=ui+16,second=ui+32;
  cpu.u32(ui,table);cpu.u32(table+7*4,handler);
  cpu.u32(first,table+32);cpu.u32(table+32+3*4,handler+4);
  cpu.u32(second,table+64);cpu.u32(table+64+3*4,handler+8);
  let controls=[first,second];
  const calls:number[][]=[];
  const offer=async (fn:number,self:number,ptr:number,type:number)=>{
    assert.equal(ptr,event);
    calls.push([fn,self,type]);
    if(self===second&&type===3){
      controls=[first];
      return 1;
    }
    return 0;
  };
  for(const down of [true,false])await sendKey(cpu,event,ui,{key:'ArrowDown',down},offer,()=>controls);
  assert.deepEqual(calls,[
    [handler+4,first,3],[handler+8,second,3],
    [handler+4,first,1],[handler,ui,1],
    [handler+4,first,2],[handler,ui,2],
  ]);
});

test('RArray comparator searches full records, not pointers, and checks re-entry',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const records=RAM_BASE+0x2000,key=records+128;
  cpu.u32(ui,4);cpu.u32(ui+4,records);cpu.u32(ui+8,12);cpu.u32(ui+16,4);
  [1,3,3,5].forEach((n,i)=>cpu.u32(records+12*i+4,n));
  const compare=async(a:number,b:number)=>cpu.u32(a+4)-cpu.u32(b+4);
  cpu.u32(key+4,3);
  assert.deepEqual(await recordSearch(cpu,ui,key,true,compare),{index:3,found:true});
  cpu.u32(key+4,2);
  assert.deepEqual(await recordSearch(cpu,ui,key,false,compare),{index:1,found:false});
  await assert.rejects(recordSearch(cpu,ui,key,true,async()=>{cpu.u32(ui,0);return 1;}),/数组发生改变/);
});

test('RPointerArray search treats signed keys and the end of a run correctly',async()=>{
  const cpu=await ArmCpu.create(await wasm);
  const keys=[-5,-1,-1,2,3];
  cpu.u32(ui,keys.length);cpu.u32(ui+4,table);cpu.u32(ui+8,keys.length);
  keys.forEach((n,i)=>cpu.u32(table+4*i,n));
  assert.deepEqual(await pointerSearch(cpu,ui,0xffffffff,false,true),{index:3,found:true});
  assert.deepEqual(await pointerSearch(cpu,ui,1,false,false),{index:3,found:false});
  await heapSort(cpu,ui,handler,async(fn,a,b)=>{
    assert.equal(fn,handler);
    return Math.sign(a-b);
  },true);
  assert.deepEqual(keys.map((_,i)=>cpu.u32(table+4*i)),[2,3,0xfffffffb,0xffffffff,0xffffffff]);
  assert.deepEqual(await pointerSearch(cpu,ui,0xffffffff,true,true),{index:5,found:true});
  assert.deepEqual(await pointerSearch(cpu,ui,2,false,false,async(a,b)=>Math.sign(a-b)),{index:0,found:true});
  cpu.u32(ui,keys.length+1);
  await assert.rejects(pointerSearch(cpu,ui,0,false,true),/数组状态/);
});
