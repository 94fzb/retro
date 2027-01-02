import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {CommonDialogs} from '../src/core/symbian/common-dialogs';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import type {SymbianKey} from '../src/core/symbian/input';
import {AppUi} from '../src/core/symbian/ui';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const value=RAM_BASE+256;
async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x20001234,vendor:'test',name:'test',version:'1',warnings:[],files:[]});
  let ptr=RAM_BASE+4096;
  const allocate=(n:number)=>{const p=ptr;ptr+=n;return p;};
  const free=()=>{},trap=(_:string,n:number)=>TRAP_BASE+n*4;
  const ui=new AppUi(cpu,des,allocate,trap,new FileServer(cpu,des,drives),undefined,free);
  const dialog=new CommonDialogs(cpu,des,drives,ui,allocate,free,trap,n=>{throw Error('leave '+n);});
  async function call(n:number,a:number,b=0,...keys:SymbianKey[]){
    cpu.reg(0,a);cpu.reg(1,b);
    return dialog.call('commondialogs.dll',n,async()=>{
      const key=keys.shift();
      if(!key)throw Error('unexpected prompt');
      return key;
    });
  }
  return {cpu,des,drives,call,ui};
}

test('memory choice distinguishes Enter, left softkey and cancellation',async()=>{
  const {call,cpu}=await setup(),ptr=(await call(67,1,1))!;
  assert.equal(await call(70,ptr,value,'ArrowDown','SoftRight'),0);
  assert.equal(cpu.u32(value),0);
  assert.equal(await call(70,ptr,value,'ArrowDown','Enter'),2);
  assert.equal(cpu.u32(value),1);
  assert.equal(await call(70,ptr,value,'ArrowUp','SoftLeft'),1);
  assert.equal(cpu.u32(value),0);
  assert.equal(await call(76,ptr),0);
  assert.equal(await call(70,ptr,value),undefined);
});

test('file selection returns only public entries of the current virtual volume',async()=>{
  const {call,des,drives}=await setup(),ptr=(await call(39,1))!;
  des.initBuf16(value,256);
  drives.write('E:\\offline.pdf',Uint8Array.of(1));
  des.write16(value,'E:\\');
  assert.equal(await call(41,ptr,value,'Enter'),1);
  assert.equal(des.read16(value),'E:\\offline.pdf');
  drives.mountCard({capacity:65536,free:65535,entries:[
    {path:'E:\\Books',size:0,directory:true,readOnly:false},
    {path:'E:\\Books\\page.pdf',size:1,directory:false,readOnly:true}],
    read(){throw Error('must not read files');},async commit(){throw Error('must not write files');}});
  des.write16(value,'E:\\');
  assert.equal(await call(41,ptr,value,'Enter','SoftRight','SoftRight'),0);
  assert.equal(des.read16(value),'E:\\');
  assert.equal(await call(41,ptr,value,'Enter','SoftLeft'),1);
  assert.equal(des.read16(value),'E:\\Books\\page.pdf');
  for(const folder of ['C:\\private\\','E:\\SyS\\','Z:\\','C:\\resource\\']){
    des.write16(value,folder);
    await assert.rejects(call(41,ptr,value),/leave -21/);
    assert.equal(des.read16(value),folder);
  }
  assert.equal(await call(46,ptr),0);
});

test('RunSelectDlgLD honours guest media filters and preserves the result on back or cancel',async()=>{
  const {call,cpu,ui,des,drives}=await setup();
  des.initBuf16(value,256);
  des.write16(value,'unchanged');
  drives.write('E:\\notes.txt',Uint8Array.of(1));
  drives.write('E:\\movie.MP4',Uint8Array.of(2));
  drives.write(drives.privatePath+'hidden.mp4',Uint8Array.of(3));
  const memory=Buffer.from('00000002000343003a005c00000345003a005c0000','hex');
  // Empty labels and folders, one inclusive filename filter for *.mp4.
  const files=Buffer.from('000000000000000100000000000100052a002e006d0070003400','hex');
  ui.dialogResource=id=>id===1?memory:id===2?files:undefined;
  cpu.reg(2,2);cpu.reg(3,0);
  assert.equal(await call(20,value,1,'ArrowDown','Enter','SoftRight','SoftRight'),0);
  assert.equal(des.read16(value),'unchanged');
  assert.equal(await call(20,value,1,'ArrowDown','Enter','Enter'),1);
  assert.equal(des.read16(value),'E:\\movie.MP4');
  cpu.reg(3,1);
  assert.equal(await call(20,value,1),undefined);
  cpu.reg(2,0);cpu.reg(3,0);
  assert.equal(await call(18,value,0,'Enter','SoftRight','SoftRight'),0);
  cpu.reg(2,value);
  assert.equal(await call(19,value,0,'SoftRight'),0);
  assert.equal(des.read16(value),'E:\\movie.MP4');
});
