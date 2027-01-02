import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {OpenCEnvironment} from '../src/core/symbian/open-c-environment';
import {openCScan} from '../src/core/symbian/open-c-number';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const a=RAM_BASE+64,b=a+128,out=b+128;
async function setup(){
  const cpu=await ArmCpu.create(await wasm),des=new Descriptors(cpu);
  cpu.reg(0,a);cpu.reg(1,b);
  const put=(ptr:number,value:string)=>cpu.write(ptr,Buffer.from(value+'\0','latin1'));
  return {cpu,des,put};
}

test('Open C environment is isolated per process and owns its values until replacement or unset',async()=>{
  const {cpu,des,put}=await setup();
  const heap=new Heap(cpu,out,out+512);
  const initial=heap.left;
  let error=0;
  const create=()=>new OpenCEnvironment(cpu,des,heap,n=>error=n);
  const env=create();
  put(a,'PATH');put(b,'one');
  assert.equal(env.call(125),0);
  assert.equal(env.call(308),0);
  assert.equal(create().call(125),0);
  put(b,'two');
  assert.equal(env.call(308),0);
  assert.equal(des.readCString(env.call(125)!,1,32),'one');
  cpu.reg(2,1);
  assert.equal(env.call(308),0);
  assert.equal(des.readCString(env.call(125)!,1,32),'two');
  assert.equal(env.call(412),0);
  assert.equal(env.call(125),0);
  assert.equal(heap.left,initial);
  put(a,'BAD=KEY');
  assert.equal(env.call(308),-1);
  assert.equal(error,22);
});

test('Open C and ESTLIB sscanf read raw bytes and bounded words without touching adjacent memory',async()=>{
  const {cpu,des,put}=await setup();
  const scan=()=>openCScan(cpu,des,343,()=>{});
  cpu.reg(2,out);cpu.reg(3,out+4);
  cpu.fill(out,0xdd,16);
  put(a,' \xff key #FFFFFF\tend');put(b,'%2c %*s %7s');
  assert.equal(scan(),2);
  assert.deepEqual([...cpu.read(out,4)],[32,255,221,221]);
  assert.equal(des.readCString(out+4,1,10),'#FFFFFF');
  assert.equal(cpu.read(out+12,1)[0],221);
  put(a,'a #223344');put(b,'%c %s');
  assert.equal(scan(),2);
  assert.equal(cpu.u16(out),0xff61);
  assert.equal(des.readCString(out+4,1,10),'#223344');
  put(b,'%ls');
  assert.equal(scan(),undefined);
  put(b,'%s');
  cpu.reg(2,RAM_BASE+cpu.size-1);
  assert.throws(scan,/越界/);
});

test('Open C numeric parsing tracks guest end pointers, input width and EABI overflow',async()=>{
  const {cpu,des,put}=await setup();
  let error=0;
  const call=(n:number)=>openCScan(cpu,des,n,code=>error=code);
  put(a,' -0x1f!');
  assert.equal(call(380),-31);
  assert.equal(cpu.u32(b),a+6);
  put(a,'  +x');
  assert.equal(call(380),0);
  assert.equal(cpu.u32(b),a);
  put(a,'4294967296');
  assert.equal(call(384),0xffffffff);
  assert.equal(error,34);
  put(a,'12 010-5');put(b,'%*d %3i%d');
  cpu.reg(2,out);cpu.reg(3,out+4);
  assert.equal(call(343),2);
  assert.equal(cpu.u32(out),8);
  assert.equal(cpu.u32(out+4)|0,-5);
});
