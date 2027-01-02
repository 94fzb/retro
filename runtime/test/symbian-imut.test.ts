import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Imut} from '../src/core/symbian/imut';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const codec=RAM_BASE+128,copy=codec+32,table=copy+32,src=table+32,dst=src+1024;

async function fixture(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  let allocations=0;
  const imut=new Imut(cpu,des,n=>{
    assert.equal(n,20);assert.equal(++allocations,1);return table;
  },(name,slot)=>{
    assert.equal(name,'TImCodecB64');return 0xf0000000+slot*4;
  });
  des.initBuf8(src,1000);des.initBuf8(dst,1500);
  function call(n:number,ptr=codec){
    cpu.reg(0,ptr);cpu.reg(1,src);cpu.reg(2,dst);
    if(n>=24)return imut.call('imut.dll',n);
    const slot=(cpu.u32(cpu.u32(ptr)+4*n)-0xf0000000)/4;
    assert.equal(n,slot);
    return imut.call('TImCodecB64',slot);
  }
  function convert(n:number,input:string,ptr=codec){
    des.write8(src,input);
    return [call(n,ptr),des.read8(dst)];
  }
  cpu.fill(codec,0xcc,24);
  assert.equal(call(27),codec);
  return {cpu,des,call,convert};
}

test('TImCodecB64 constructs the EABI value and supports direct and virtual binary conversions',async()=>{
  const {cpu,call,convert}=await fixture();
  assert.deepEqual([0,12,16,20].map(offset=>cpu.u32(codec+offset)),[table,0,6,0xcccccccc]);
  assert.equal(call(28,copy),copy);
  assert.equal(cpu.u32(copy),table);
  for(const [raw,encoded] of [['f','Zg=='],['fo','Zm8='],['foo','Zm9v'],['\0\xff\x7f','AP9/']]){
    assert.deepEqual(convert(26,raw),[1,encoded]);
    assert.deepEqual(convert(1,encoded),[0,raw]);
  }
  assert.deepEqual(convert(0,'A'.repeat(99)),[1,'QUFB'.repeat(33)]);
  assert.deepEqual(convert(25,'\r\nQU\tJD \nRA==ignored'),[0,'ABCD']);
  assert.deepEqual(convert(26,''),[1,'A']);
});

test('partial Base64 groups survive descriptor boundaries, copies and Initialise',async()=>{
  const {cpu,call,convert}=await fixture();
  assert.deepEqual(convert(25,'Q'),[1,'']);
  assert.equal(cpu.u32(codec+16),4);
  cpu.write(copy,cpu.read(codec,20));
  assert.deepEqual(convert(25,'U'),[1,'A']);
  assert.deepEqual(convert(25,'J'),[1,'B']);
  assert.deepEqual(convert(25,'D'),[0,'C']);
  assert.deepEqual(convert(25,'Q==',copy),[0,'A']);
  assert.equal(cpu.u32(copy+16),4,'padding returns before updating the stored shift');
  assert.equal(call(4,copy),0);
  assert.deepEqual(convert(1,'eA==',copy),[0,'x']);
  assert.deepEqual(convert(25,'Z'),[1,'']);
  assert.equal(call(24),0);
  assert.deepEqual(convert(25,'Yg=='),[0,'b']);
});

test('Base64 conversion checks output capacity and updates indirect descriptor lengths',async()=>{
  const {cpu,des,convert}=await fixture();
  des.initBuf8(dst,2);
  cpu.u32(dst+10,0x12345678);
  assert.throws(()=>convert(26,'abc'),/长度超限/);
  assert.equal(cpu.u32(dst+10),0x12345678);
  const parent=dst+100;
  cpu.u32(dst,0x40000000);cpu.u32(dst+4,16);cpu.u32(dst+8,parent);cpu.u32(parent,0);
  assert.deepEqual(convert(25,'Zm9v'),[0,'foo']);
  assert.equal(des.read8(parent),'foo');
});
