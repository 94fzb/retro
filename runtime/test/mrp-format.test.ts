// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {MrpVM} from '../src/core/mrp/vm';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {encodeMrpFilename} from '../src/core/mrp/files';
import {app} from './mrp-fixture';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
async function setup(platform:number){
  const logs:string[]=[];
  const vm=await MrpVM.create(await wasm,{log:(s:string)=>logs.push(s)});
  await vm.load(app(240,320,platform));
  const c=vm.cpu,sp=RAM_BASE+c.size-256,out=vm.allocate(65536);
  const str=(s:string)=>{
    const bytes=encodeMrpFilename(s+'\0'),p=vm.allocate(bytes.length);
    c.write(p,bytes);return p;
  };
  const run=async(offset:number,...args:number[])=>{
    c.reg(13,sp);
    args.forEach((v,i)=>i<4?c.reg(i,v):c.u32(sp+4*(i-4),v));
    return vm.api(offset);
  };
  const sprintf=async(s:string,...args:number[])=>{
    const n=await run(0x44,out,str(s),...args);
    assert.equal(c.read(out+n,1)[0],0);
    return new TextDecoder('gbk').decode(c.read(out,n));
  };
  return {vm,c,out,str,run,sprintf,logs};
}
for(const platform of [1,2]){
  test('platform '+platform+' printf consumes pointer and byte arguments in order and preserves GBK',async()=>{
    const {run,str,sprintf,logs}=await setup(platform);
    const fmt='位置 %p %s %d%%';
    const data=[0x1234,str('中文'),87];
    assert.equal(await sprintf(fmt,...data),'位置 0x1234 中文 87%');
    assert.equal(await run(0x68,str(fmt),...data),0);
    assert.equal(logs.at(-1),'位置 0x1234 中文 87%');
    assert.equal(await sprintf('%6.2s%-3c%d',str('正文'),65,-7),'    正A  -7');
    assert.equal(await sprintf('%+05d % 04d %-#6X %05.3d',-8,5,171,4),'-0008  005 0XAB     004');
    assert.equal(await sprintf('%*.*d | %.0d | %#.0o | %hhu %hd',-6,3,7,0,0,0x101,0xffff),'007    |  | 0 | 1 -1');
  });
  test('platform '+platform+' AAPCS32 aligns long long in registers and on the stack',async()=>{
    const {run,str,sprintf,logs}=await setup(platform);
    const pair=(hi:number,lo:number)=>platform===1?[lo,hi]:[hi,lo];
    const n=pair(0x01234567,0x89abcdef);
    const negative=pair(0xffffffff,0xfffffffe);
    assert.equal(await sprintf('%016llx/%lld/%u',...n,...negative,-1),'0123456789abcdef/-2/4294967295');
    assert.equal(await sprintf('%c %lld %d',65,123,...negative,12),'A -2 12');
    await run(0x68,str('%llx + %d'),99,...n,77);
    assert.equal(logs.at(-1),'123456789abcdef + 77');
  });
}
test('format output, string precision and memory access stay bounded',async()=>{
  const {c,run,str,sprintf,out}=await setup(1);
  const end=RAM_BASE+c.size-2;
  c.write(end,[65,66]);
  assert.equal(await sprintf('%.2s/%.*s',end,0,1),'AB/');
  await assert.rejects(sprintf('%.3s',end),/越界/);
  assert.equal(await run(0x44,out,str('%*d%s'),0x7fffffff,1,1),65535);
  assert.equal(c.read(out+65535,1)[0],0);
  assert.equal(await sprintf('%.2d/%d',-7,3),'-07/3');
  assert.equal(await sprintf('%n'),'%n');
  assert.deepEqual([...c.read(end,2)],[65,66]);
  await assert.rejects(run(0x44,end,str('abcdef')),/越界/);
  assert.deepEqual([...c.read(end,2)],[65,66]);
});
