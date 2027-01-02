import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {MmfResolver} from '../src/core/symbian/mmf-resolver';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const src=RAM_BASE+0x100,array=src+0x300;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+0x4000),des=new Descriptors(cpu);
  const traps:[string,number][]=[],pushed:number[]=[],destroyed:number[]=[];
  const allocator={remaining:Infinity};
  const resolver=new MmfResolver(cpu,des,n=>allocator.remaining-->0?heap.alloc(n):0,p=>heap.free(p,0),
    (lib,n)=>traps.push([lib,n]),p=>pushed.push(p),reason=>{throw Error('Leave '+reason);},
    async(fn,p)=>{
      assert.equal(cpu.u32(array),0);
      assert.equal(fn,99);destroyed.push(p);heap.free(p,0);
      return 0;
    });
  function dispatch(lib:string,n:number,a=0,b=0){
    cpu.reg(0,a);cpu.reg(1,b);
    return resolver.call(lib,n);
  }
  function call(n:number,a=0,b=0){
    const value=dispatch('mmfcontrollerframework.dll',n,a,b);
    assert.equal(typeof value,'number');
    return value as number;
  }
  function slot(a:number,index:number,b=0){
    const [lib,n]=traps[cpu.u32(cpu.u32(a)+4*index)-1];
    return dispatch(lib,n,a,b);
  }
  function file(ptr:number,name:string){
    des.initBuf16(src,256);des.write16(src,name);
    return call(117,ptr,src);
  }
  const match=(format:number)=>des.read8(call(160,format));
  return {allocator,cpu,heap,call,slot,file,match,pushed,destroyed};
}

test('MMF message destinations copy only the interface and handle and default to the controller',async()=>{
  const {cpu,call}=await setup();
  for(const base of [100,104]){
    cpu.fill(src,0x77,20);
    assert.equal(call(base+3,src),src);
    assert.equal(call(156,src),0);
    assert.equal(call(157,src),-2);
    assert.equal(call(base,src,0x101f4f47),src);
    assert.equal(call(156,src),0x101f4f47);
    assert.equal(call(157,src),-2);
    cpu.reg(2,17);
    assert.equal(call(base+1,array,0x101f4f47),array);
    assert.equal(call(158,src,array),0);
    assert.equal(call(base+2,src,array),src);
    assert.equal(call(157,src),17);
    assert.equal(call(158,src,array),1);
    for(const offset of [8,12,16])assert.equal(cpu.u32(src+offset),0x77777777);
  }
});

test('MMF NewLC, extension matching, independent criteria and deleting slots mirror guest cleanup',async()=>{
  const {cpu,heap,pushed,call,slot,file,match}=await setup();
  const available=heap.left;
  const selector=call(129),format=call(121);
  assert.deepEqual(pushed,[selector,format]);
  assert.equal(call(161,selector),0x101f4f47);
  assert.equal(call(159,format),0);
  assert.equal(match(format),'');
  file(format,'ogg');
  assert.equal(call(159,format),1);
  assert.equal(match(format),'.ogg');
  call(126,selector,format);
  file(format,'E:\\Music.dir\\test.track.MP3');
  assert.equal(match(format),'.MP3');
  call(127,selector,format);
  file(format,'.wav');
  assert.equal(match(format),'.wav');
  assert.equal(slot(format,1),0);
  assert.equal(match(cpu.u32(selector+52)),'.ogg');
  assert.equal(match(cpu.u32(selector+56)),'.MP3');
  assert.equal(slot(selector,1),0);
  assert.equal(heap.left,available);
});

test('ListImplementationsL destroys previous results without advertising unavailable decoders',async()=>{
  const {cpu,heap,pushed,destroyed,call,slot}=await setup();
  const available=heap.left,selector=call(128);
  assert.deepEqual(pushed,[]);
  const data=heap.alloc(12),one=heap.alloc(12),two=heap.alloc(12);
  for(const item of [one,two]){cpu.u32(item,item+4);cpu.u32(item+8,99);}
  cpu.u32(data,one);cpu.u32(data+4,0);cpu.u32(data+8,two);
  cpu.u32(array,3);cpu.u32(array+4,data);cpu.u32(array+8,3);cpu.u32(array+12,8);
  for(let i=0;i<2;i++){
    assert.equal(await slot(selector,3,array),0);
    assert.deepEqual([0,4,8,12].map(off=>cpu.u32(array+off)),[0,0,0,8]);
    assert.deepEqual(destroyed,[one,two]);
  }
  cpu.u32(array,1);
  await assert.rejects(async()=>slot(selector,3,array),/数组无效/);
  slot(selector,1);
  assert.equal(heap.left,available);
});

test('MMF invalid path and leave during copy preserve cleanup ownership',async()=>{
  const {allocator,cpu,heap,call,slot,file,match}=await setup();
  const available=heap.left,selector=call(128),format=call(120);
  file(format,'flac');
  assert.throws(()=>file(format,'E:\\Music\\'),/Leave -28/);
  assert.equal(match(format),'');
  file(format,'wav');
  allocator.remaining=1;
  assert.throws(()=>call(126,selector,format),/Leave -4/);
  assert.equal(cpu.u32(selector+52),0);
  assert.equal(match(format),'.wav');
  slot(format,1);slot(selector,1);
  assert.equal(heap.left,available);
});
