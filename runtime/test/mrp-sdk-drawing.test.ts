// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {MrpVM} from '../src/core/mrp/vm';
import {MrpDisplayList} from '../src/core/mrp/text-display';
import {scriptGraphics} from '../src/core/mrp/script-graphics';
import {binaryString,type ScriptContext} from '../src/core/mrp/script';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const budget={spend(n:number){assert(n>0);}} as ScriptContext;
async function setup(big:boolean) {
  const vm=await MrpVM.create(await wasm,{text:(s:string)=>{
    let width=0;
    for(const ch of s)width+=ch.charCodeAt(0)<128?8:16;
    return {width,height:17,rgba:new Uint8Array(width*17*4).fill(255)};
  }});
  const c=vm.cpu;
  c.setBigEndian(big);
  vm.width=48;vm.height=40;
  vm.heap=new Heap(c,RAM_BASE,RAM_BASE+65536);
  const bytes=vm.width*vm.height*2;
  vm.framebuffer=vm.allocate(bytes);
  vm.displayList=new MrpDisplayList(c,vm.framebuffer,vm.width,vm.height);
  vm.table=vm.allocate(0x400);
  const cells=[vm.framebuffer,vm.width,vm.height,16].map(v=>vm.cell(v));
  cells.forEach((addr,i)=>c.u32(vm.table+0x16c+i*4,addr));
  const api=(code:number,...args:number[])=>{
    const sp=RAM_BASE+c.size-64;c.reg(13,sp);
    args.forEach((v,i)=>i<4?c.reg(i,v):c.u32(sp+(i-4)*4,v));
    return vm.api(code);
  };
  const read=(x:number,y:number,base=vm.framebuffer)=>c.u16(base+2*(y*vm.width+x));
  const pixels=()=>c.read(vm.framebuffer,bytes).slice();
  const pair=(a:number,b:number)=>big?(a<<16)|b:a|(b<<16);
  const ink=big?0xf8000000:0xf8;
  return {vm,c,read,pixels,api,bytes,cells,pair,ink,script:scriptGraphics(vm)};
}

for(const big of [false,true]){
  const order=big?'BE':'LE';
  test(order+' layout handles CRLF, partial lines, negative origins and empty clips',async()=>{
    const {vm,read,pixels,cells,c,bytes,api,pair,ink}=await setup(big);
    const rect={x:0,y:0,width:24,height:32};
    const draw=(s:string,x=0,y=0,flags=2)=>vm.drawTextEx(s,x,y,rect,0x7e0,flags);
    assert.equal(draw('A\r\nBC'),5);
    assert.deepEqual(vm.displayList.snapshot().map(d=>[d.text,d.rect]),
      [['A',[0,0,8,16]],['BC',[0,16,16,16]]]);
    assert.equal(draw('A\r\nBC',0,0,0),1);
    assert.equal(draw('中\nAB\nC'),5);
    assert.equal(draw('ABC',-12),0);
    assert.deepEqual(vm.displayList.snapshot().at(-1).rect,[0,0,12,16]);
    assert.equal(draw('中',2,28),0);
    assert.equal(read(17,31),0x7e0);
    assert.equal(read(17,32),0);
    const before=pixels(),drawings=vm.displayList.snapshot();
    assert.equal(vm.drawTextEx('A',0,0,{...rect,width:0},0xffff,2),0);
    assert.equal(vm.drawTextEx('A',0,0,{...rect,y:41},0xffff,2),0);
    const temp=vm.allocate(bytes),p=vm.putString('Hi');
    c.u32(cells[0],temp);
    assert.equal(await api(0x200,p,0,0,pair(0,0),pair(12,16),ink,0,1),1);
    assert.equal(read(11,15,temp),0xf800);
    assert.equal(read(12,15,temp),0);
    assert.deepEqual(pixels(),before);
    assert.deepEqual(vm.displayList.snapshot(),drawings);
  });

  test(order+' ARM and MR text rectangles agree on word layout, GBK, UCS-2BE and clipped glyphs',async()=>{
    const {vm,c,read,pixels,api,script,pair,ink}=await setup(big);
    const p=vm.allocate(12);
    const gbk=Uint8Array.of(0xd6,0xd0,65,66,0);
    const wide=Uint8Array.of(0x4e,0x2d,0,65,0,66,0,0);
    for(const [data,flags] of [[gbk,0],[wide,1]] as const){
      c.write(p,data);
      vm.rectangle(0,0,48,40,0);
      assert.equal(await api(0x200,p,3,2,pair(3,2),pair(20,16),ink,flags,1),1);
      assert.equal(read(2,2),0);
      assert.equal(read(22,17),0xf800);
      assert.equal(read(23,2),0);
      assert.equal(read(3,18),0);
      assert.deepEqual(vm.displayList.snapshot().at(-1).rect,[3,2,20,16]);
      assert.deepEqual(vm.displayList.snapshot().at(-1).advances,Uint8Array.of(16,8));
      const native=pixels();
      vm.rectangle(0,0,48,40,0);
      const n=script._drawTextEx.call(budget,binaryString(data),3,2,3,2,20,16,248,0,0,flags);
      assert.equal(n,1);
      assert.deepEqual(pixels(),native);
      vm.rectangle(0,0,48,40,0);
      assert.equal(await api(0x200,p,3,2,pair(3,2),pair(16,32),ink,flags|2,1),3);
      assert.equal(read(18,33),0xf800);
      assert.equal(read(19,33),0);
      assert.equal(await api(0x200,p,3,2,pair(3,2),pair(16,16),ink,flags|2,1),1);
    }
    await api(0x244,0x4e2d,-12,38,0x7e0);
    assert.equal(read(3,39),0x7e0);
    assert.equal(read(4,39),0);
    assert.deepEqual(vm.displayList.snapshot().at(-1).rect,[0,38,4,2]);
    const snap=pixels();
    await api(0x244,65,65536,0,0xffff);
    assert.deepEqual(pixels(),snap);
  });

  test(order+' contrast works in RGB565, saturates, clips and follows the SDK target',async()=>{
    const {vm,c,read,pixels,api,script,cells,bytes}=await setup(big);
    vm.rectangle(0,0,48,40,0xffff);
    await api(0x204,-1,2,3,2,512,128,-1);
    assert.equal(read(1,2),0xf800|(31<<5));
    assert.equal(read(2,2),0xffff);
    assert.equal(read(0,4),0xffff);
    const native=pixels();
    vm.rectangle(0,0,48,40,0xffff);
    script._effSetCon.call(budget,-1,2,3,2,512,128,-1);
    assert.deepEqual(pixels(),native);
    const temp=vm.allocate(bytes);
    c.fill(temp,255,bytes);c.u32(cells[0],temp);
    await api(0x204,0,0,48,40,0,256,0);
    assert.equal(read(47,39,temp),0x07e0);
    assert.deepEqual(pixels(),native);
  });

  test(order+' collision counts only overlapping opaque pixels without writing to guest memory',async()=>{
    const {vm,c,api,script,cells,bytes,pixels}=await setup(big);
    const p=vm.allocate(12);
    [0,1,1,1,0,1].forEach((v,i)=>c.u16(p+2*i,v));
    vm.package={files:new Map([['sprite',c.read(p,12).slice()]])};
    script.BitmapLoad.call(budget,0,'sprite',0,0,3,2,3);
    vm.rectangle(0,0,48,40,0xffff);vm.point(1,1,0);
    const before=pixels();
    assert.equal(await api(0x1f0,p,-1,0,3,2,0,0),2);
    assert.equal(script.SpriteCheck.call(budget,0,0,-1,0,0,0,0),2);
    assert.equal(await api(0x1f0,p,48,0,3,2,0,0),0);
    assert.deepEqual(pixels(),before);
    const temp=vm.allocate(bytes);
    c.fill(temp,0,bytes);c.u32(cells[0],temp);
    assert.equal(await api(0x1f0,p,-1,0,3,2,0,0),0);
    await assert.rejects(api(0x1f0,RAM_BASE+c.size-10,47,39,3,2,0,0),/越界/);
    assert.throws(()=>script.SpriteCheck.call(budget,0,1,0,0,255,255,255),/帧越界/);
    assert.deepEqual(pixels(),before);
  });
}
