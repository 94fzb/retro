// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {mapCmapLiterals} from '../src/core/mrp/cmap-literals';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const link=0x80010;
function moduleBytes(big=false){
  const bytes=new Uint8Array(64);
  bytes.set(new TextEncoder().encode('MRPGCMAP'));
  bytes.set(new TextEncoder().encode('ABC\0demo\0xyz'),24);
  const view=new DataView(bytes.buffer);
  view.setUint32(48,link,!big);
  view.setUint32(52,link+4,!big);
  return bytes;
}
async function instance(big=false){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  cpu.setBigEndian(big);
  const step=(word:number,address:number)=>{
    cpu.u32(RAM_BASE,word);
    cpu.reg(1,address);
    cpu.branch(RAM_BASE);
    return cpu.exports.mrp_run(1);
  };
  return {cpu,step};
}

test('absolute CMAP references read two aligned strings, exclude unrelated bytes and never alter the module',async()=>{
  for(const big of [false,true]){
    const {cpu,step}=await instance(big);
    const image=moduleBytes(big);
    const copy=image.slice();
    mapCmapLiterals(cpu,new Map([['module.ext',image]]),new Set());
    assert.deepEqual(image,copy);
    assert.equal(step(0xe5910000,link),0); // LDR r0,[r1]
    assert.equal(cpu.reg(0),big?0x41424300:0x00434241);
    assert.equal(step(0xe5d10000,link+4),0); // LDRB r0,[r1]
    assert.equal(cpu.reg(0),100);
    assert.equal(step(0xe5910000,link+8),0);
    assert.equal(cpu.reg(0),0);
    assert.throws(()=>cpu.read(link,4),/越界/);
    assert.equal(step(0xe5910000,link+12),3);
  }
});

test('mapped strings cannot be written, executed, overlapped or retained by a fresh machine',async()=>{
  for (const action of ['write','execute','reset']) {
    const {cpu,step}=await instance();
    mapCmapLiterals(cpu,new Map([['test.ext',moduleBytes()]]),new Set());
    assert.equal(cpu.exports.mrp_map_literal(link+4,12),0);
    assert.equal(cpu.exports.mrp_map_literal(0,8),0);
    assert.equal(cpu.exports.mrp_map_literal(link+15,8),0);
    assert.equal(cpu.exports.mrp_map_literal(link+16,132),0);
    if(action==='execute'){
      cpu.branch(link);
      assert.equal(cpu.exports.mrp_run(1),3);
    }else if(action==='reset'){
      const fresh=new ArmCpu({exports:cpu.exports},cpu.size);
      fresh.u32(RAM_BASE,0xe5910000);
      fresh.reg(1,link);
      fresh.branch(RAM_BASE);
      assert.equal(fresh.exports.mrp_run(1),3);
    }else assert.equal(step(0xe5810000,link),3);
    assert.equal(cpu.exports.mrp_fault(),link);
  }
});

test('malformed or ambiguous modules never expose low addresses',async()=>{
  for(const kind of ['magic','missing','order','empty','overlap','duplicate','endian','suffix']){
    const {cpu,step}=await instance();
    const image=moduleBytes(kind==='endian');
    if(kind==='magic')image[0]=0;
    if(kind==='missing')image.fill(65,24,32);
    if(kind==='empty')image[24]=0;
    if(kind==='order')image[52]=image[48];
    const files=new Map([[kind==='suffix'?'data.bin':'test.ext',image]]);
    if(kind==='overlap')files.set('other.ext',moduleBytes());
    mapCmapLiterals(cpu,files,new Set(kind==='duplicate'?['test.ext']:[]));
    assert.equal(step(0xe5910000,link),3,kind);
  }
});
