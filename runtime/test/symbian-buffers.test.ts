import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Buffers} from '../src/core/symbian/buffers';
import {Descriptors} from '../src/core/symbian/descriptors';
import {probeS60} from '../src/core/symbian/process';
import {exe,uid} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const src=RAM_BASE+0x100,out=src+128,view=out+128;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const quota={remaining:Infinity};
  const buffers=new Buffers(cpu,des,n=>quota.remaining-- > 0?heap.alloc(n):0,
    (p,n)=>quota.remaining-- > 0?heap.realloc(p,n,false,0):0,p=>heap.free(p,0),
    (lib,n)=>{assert.equal(lib,'euser.dll');return n;},reason=>{throw Error('leave '+reason);});
  const call=(n:number,a=0,b=0,c=0,d=0)=>{
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    return buffers.call(n);
  };
  const slot=(self:number,index:number)=>cpu.u32(cpu.u32(self)+4*index);
  const data=(self:number)=>{
    const length=cpu.u32(self+4);
    assert.equal(call(1834,self,0,out,length),0);
    return Buffer.from(cpu.read(out,length)).toString('latin1');
  };
  des.initBuf8(src,96);
  return {cpu,heap,des,quota,call,slot,data,buffers};
}

test('RBufWriteStream shares live flat and segmented storage, inserts, truncates and releases',async()=>{
  for(const ctor of [1253,1096]){
    const {cpu,des,call,data,buffers}=await setup();
    const self=call(ctor,3)!;
    const cleanup:number[]=[];
    const stream=(n:number,a=view,b=0,c=0)=>{
      cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);
      return buffers.streamCall(n,p=>cleanup.push(p));
    };
    des.write8(src,'abcd');call(1244,self,0,src);
    assert.equal(stream(327,view,self,2),view);
    assert.equal(stream(166,view,0x5958),0);
    assert.equal(data(self),'abXY');
    stream(163,view,90);stream(178);stream(168);
    assert.equal(data(self),'abXYZ');
    assert.equal(cpu.u32(view),0);
    stream(325,view,self,1);
    stream(174,view,src);stream(168);
    assert.equal(data(self),'aabcdbXYZ');
    stream(326,view,self,0);
    des.initBuf16(src,32);des.write16(src,'中');
    stream(7,src,view);stream(168);
    assert.deepEqual([...data(self)].map(x=>x.charCodeAt(0)),[4,14,78,45]);
    assert.throws(()=>stream(324,view,self,5),/越界/);
    stream(324,view,self,0);stream(169);
    assert.deepEqual(cleanup,[view]);buffers.closeWriter(cleanup.pop()!);
    assert.equal(stream(163),undefined);
  }
});

test('CBufFlat exposes inline capacity, live TPtr8 ranges and aliased insertion across reallocations',async()=>{
  const {cpu,heap,des,call,slot,data}=await setup();
  const self=call(1253,4)!;
  assert.equal(cpu.u32(self+8),4);
  assert.equal(call(1251,self,4),0);
  assert.equal(cpu.u32(self+12),4);
  des.write8(src,'abcdef');
  call(1244,self,0,src);
  assert.equal(cpu.u32(self+12),8);
  const ptr=cpu.u32(self+16);
  assert.equal(call(slot(self,4),view,self,2),view);
  assert.deepEqual(des.source(view,1),{ptr:ptr+2,length:4});
  assert.equal(des.read8(view),'cdef');
  des.write8(view,'C');
  assert.equal(data(self),'abCdef');
  call(slot(self,5),view,self,4);
  assert.equal(des.read8(view),'abCd');
  call(1244,self,3,view);
  assert.equal(heap.allocations.has(ptr),false);
  assert.equal(data(self),'abCabCddef');
  call(slot(self,3),self,2,4);
  assert.equal(data(self),'abddef');
  call(slot(self,2),self);
  assert.equal(cpu.u32(self+12),6);
  assert.throws(()=>call(1251,self,5),/预留/);
  call(1238,self);
  assert.equal(cpu.u32(self+4)|cpu.u32(self+12)|cpu.u32(self+16),0);
  call(slot(self,1),self);
  assert.equal(heap.allocations.size,0);
  assert.equal(call(1252,view,self,0),undefined);
});

test('CBufSeg windows stop at segment boundaries and cross-segment edits preserve bytes',async()=>{
  const {cpu,heap,des,call,slot,data}=await setup();
  const self=call(1096,3)!;
  call(1095,view,self,0);
  assert.deepEqual(des.source(view,1),{ptr:0,length:0});
  des.write8(src,'0123456789');
  call(1243,self,0,src+8,10);
  for(const [pos,forward,back] of [[0,'012',''],[3,'345','012'],[5,'5','34'],[10,'','9']] as const){
    call(slot(self,4),view,self,pos);
    assert.equal(des.read8(view),forward);
    call(slot(self,5),view,self,pos);
    assert.equal(des.read8(view),back);
  }
  call(1095,view,self,3);
  des.write8(view,'ABC');
  assert.equal(data(self),'012ABC6789');
  call(1097,self,2,5);
  assert.equal(data(self),'01789');
  call(1245,self,1,src,4);
  assert.equal(data(self),'001231789');
  call(1242,self,2,2);
  call(1239,self,2,src+15,2);
  assert.equal(data(self),'00781231789');
  call(1246,self,2);
  call(1246,self,5);
  assert.equal(data(self),'00\0\0\0');
  call(1099,self);
  assert.throws(()=>call(1098,view,self,6),/越界/);
  assert.equal(cpu.u32(self+4),5);
  call(slot(self,1),self);
  assert.equal(heap.allocations.size,0);
});

test('CBufBase descriptor read and write honor MaxLength, explicit sizes and indirect length words',async()=>{
  const {cpu,des,call}=await setup();
  const self=call(1096,2)!;
  call(1246,self,6);
  des.write8(src,'abcde');
  call(1240,self,1,src);
  call(1241,self,0,src,2);
  des.initBuf8(out,4);
  call(1835,self,1,out);
  assert.equal(des.read8(out),'bbcd');
  assert.throws(()=>call(1836,self,0,out,5),/描述符/);
  assert.throws(()=>call(1836,self,5,out,2),/越界/);
  assert.throws(()=>call(1241,self,0,src,6),/描述符/);
  assert.equal(des.read8(out),'bbcd');
  cpu.u32(view,0x40000000);cpu.u32(view+4,6);cpu.u32(view+8,out);
  cpu.u32(out,0);
  call(1836,self,1,view,3);
  assert.equal(des.read8(view),'bbc');
  assert.equal(cpu.u32(out),3);
  call(1103,self);
});

test('failed growth preserves bytes, releases partial segments and leaves constructor storage to its owner',async()=>{
  for(const ctor of [1101,1102,1258,1259]){
    const {cpu,heap,quota,call,slot,data}=await setup();
    quota.remaining=1;
    assert.throws(()=>call(1096,4),/leave -4/);
    assert.equal(heap.allocations.size,0);
    quota.remaining=Infinity;
    const self=heap.alloc(36);
    assert.equal(call(ctor,self,4),self);
    cpu.write(src,[65,66,67]);
    call(1243,self,0,src,3);
    const blocks=heap.allocations.size;
    quota.remaining=ctor<1258?1:0;
    assert.throws(()=>call(1246,self,16),/leave -4/);
    assert.equal(heap.allocations.size,blocks);
    assert.equal(data(self),'ABC');
    assert.throws(()=>call(1243,self,0,0,1),/越界/);
    assert.throws(()=>call(1246,self,cpu.size+1),/leave -4/);
    assert.equal(data(self),'ABC');
    call(slot(self,0),self);
    assert.deepEqual([...heap.allocations.keys()],[self]);
    heap.free(self,0);
  }
});

test('guest ARM calls CBufSeg and CBufFlat NewL factories, virtual DoInsertL and deleting destructors',async()=>{
  for(const n of [1096,1253]){
    const bytes=exe([
      0xe92d4070,0xe3a00004,0xe59fc038,0xe12fff3c, // NewL(4)
      0xe1a04000,0xe3a01000,0xe3a02000,0xe3a03009,
      0xe594c000,0xe59cc018,0xe12fff3c, // vtable[6](0,NULL,9)
      0xe5945004,0xe1a00004,0xe594c000,0xe59cc004,0xe12fff3c, // Size(), delete
      0xe1a00005,0xe8bd8070,n,
    ],[18]);
    const report=await probeS60({uid,name:'Test',vendor:'Retro',version:'1.0.0',warnings:[],
      files:[{path:'!:\\sys\\bin\\probe.exe',index:0,operation:1,bytes}]},await wasm);
    assert.equal(report.exitCode,9,report.reason);
  }
});
