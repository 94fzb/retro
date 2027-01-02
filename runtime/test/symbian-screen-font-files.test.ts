import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Display} from '../src/core/symbian/display';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {ScreenFonts} from '../src/core/symbian/fonts';
import {directUid,uidCheck} from '../src/core/symbian/permanent-store';
import {ScreenDevices} from '../src/core/symbian/screen-device';
import {gdrTypefaces} from '../src/core/symbian/screen-font-files';

// Only synthetic metadata; no guest files or proprietary glyphs.
function metadata(){
  const data=Buffer.alloc(128);
  const word=(offset:number,value:number)=>data.writeUInt32LE(value,offset);
  word(0,directUid);word(4,0x10000039);word(12,uidCheck(data));
  word(16,20);word(20,39);word(32,36);
  word(36,1);word(40,42);data[47]=14;
  word(55,100);word(59,1);word(63,1);
  word(67,0x410041);word(71,108);word(75,116);
  word(79,1);data[83]=16;data.write('Face',84);
  data[88]=1;word(89,1);word(93,42);data[97]=1;data[98]=1;
  return data;
}

test('direct GDR reads bounded typeface metadata and rejects malformed or unsupported stores',()=>{
  const bytes=metadata();
  assert.deepEqual(gdrTypefaces(bytes),[{name:'Face',flags:1,heights:[14]}]);
  for(let i=0;i<120;i++)assert.equal(typeof gdrTypefaces(bytes.subarray(0,i)),'number');
  for(const p of [12,16,32,36,55,63,71,75,79,83,89,93]){
    const bad=metadata();bad[p]=255;
    assert.equal(gdrTypefaces(bad),-20);
  }
  bytes[20]=99;
  assert.equal(gdrTypefaces(bytes),-5);
});

const path=RAM_BASE+100,id=path+544,out=id+4,spec=out+4;
async function setup(){
  const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
  const cpu=await ArmCpu.create(wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const alloc=(n:number)=>heap.alloc(n),free=(p:number)=>heap.free(p);
  const trap=(_:string,n:number)=>0xf0000000+4*n;
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:1,name:'Font',version:'1',vendor:'Test',warnings:[],files:[
    {index:0,operation:1,path:'!:\\resource\\apps\\font.gdr',bytes:metadata()},
  ]});
  const fs=new FileServer(cpu,des,drives);
  const fonts=new ScreenFonts(cpu,des,alloc,free,trap);
  const screen=new ScreenDevices(cpu,new Display(cpu,{bitmapPixels:()=>undefined},fonts),alloc,free,trap);
  cpu.reg(0,0);cpu.reg(1,7);
  const device=screen.call('bitgdi.dll',247)!;
  des.initBuf16(path,256);des.write16(path,'C:\\resource\\apps\\font.gdr');
  function call(n:number,b=0,c=0){
    cpu.reg(0,device);cpu.reg(1,b);cpu.reg(2,c);
    return screen.call('CFbsScreenDevice',n,fs,fonts);
  }
  return {cpu,device,call,drives,des,fonts};
}

test('device-scoped GDR registration selects real strikes through ScreenFonts and cleans up',async()=>{
  const {call,cpu,fonts,des,drives}=await setup();
  assert.equal(call(7),1);
  assert.equal(call(15,path,id),0);
  assert.notEqual(cpu.u32(id),0);
  assert.equal(call(15,path,out),0);
  assert.equal(cpu.u32(id),cpu.u32(out));
  assert.equal(call(7),2);
  assert.equal(call(16,cpu.u32(out)),0);
  assert.equal(call(7),2);
  assert.equal((await setup()).call(7),1);
  assert.equal(call(8,spec,1),0);
  assert.equal(des.read16(spec),'Face');
  assert.equal(call(9,1,0),101);
  cpu.u32(spec+56,13);
  assert.equal(call(17,out,spec),0);
  assert.equal(cpu.u32(spec+56),13);
  assert.equal(cpu.reg(2),spec);
  const font=cpu.u32(out);
  assert.equal(fonts.fontAt(font)?.height,14);
  cpu.u32(spec+56,0);
  assert.equal(call(17,out,spec),0);
  assert.equal(fonts.fontAt(cpu.u32(out))?.height,14);
  assert.equal(call(28,cpu.u32(out)),0);
  cpu.u32(spec+56,13);
  assert.equal(call(16,cpu.u32(id)),0);
  assert.equal(call(7),1);
  assert.equal(call(28,font),0);
  assert.equal(fonts.fontAt(font),undefined);
  assert.equal(call(17,out,spec),0);
  assert.equal(fonts.fontAt(cpu.u32(out))?.height,13);
  assert.equal(call(28,cpu.u32(out)),0);
  const previous=cpu.u32(id);
  des.write16(path,'C:\\missing.gdr');
  assert.equal(call(15,path,id),-1);
  des.write16(path,drives.privatePath+'custom.gdr');
  drives.write(des.read16(path),metadata());
  assert.equal(call(15,path,id),-21);
  des.write16(path,'E:\\bad.gdr');
  drives.write(des.read16(path),Uint8Array.of(0));
  assert.equal(call(15,path,id),-5);
  assert.equal(cpu.u32(id),previous);
  assert.equal(call(7),1);
});
