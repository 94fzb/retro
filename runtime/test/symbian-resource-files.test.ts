import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {ResourceFiles} from '../src/core/symbian/resource-files';
import {readSis} from '../src/core/symbian/sis';
import {uid,word,field,array,description,install,sample} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const session=RAM_BASE+64,handle=session+16,name=handle+32,output=name+512;
// Two resource records, a signature and four arbitrary bytes.
const bytes=Buffer.concat([word(0x101f4a6b),Buffer.alloc(16),word(4),word(0x49609001),
  word(0x8090a0b0),Buffer.from([20,0,28,0,32,0])]);
const path='!:/Private/'+uid.toString(16).toUpperCase()+'/import/skin.RSC';
const literal=(op:number,n:number)=>field(29,word(op),word(n));
const equal=(variable:number,value:number)=>field(29,word(1),word(0),literal(15,variable),literal(16,value));
function localized(file=path,data=bytes,operation=0,condition=equal(0x1000,1)){
  const additional=[field(26,condition,install([description(file,0,data,operation)]),array(27))];
  return sample({app:data,additional});
}

test('SIS private import permits a validated legacy resource in a matching language branch only',async()=>{
  const pkg=await readSis(localized(),{language:1});
  const drives=new SymbianDrives(pkg);
  assert.equal(pkg.files.at(-1)!.operation,0);
  assert.deepEqual(drives.read(path),new Uint8Array(bytes));
  assert.equal(drives.stat(path).readOnly,true);
  assert.throws(()=>drives.write(path,new Uint8Array([1])),/只读/);
  assert.equal(new SymbianDrives(pkg,{sid:uid+1}).read(path),undefined);
  assert.equal(new SymbianDrives(await readSis(localized(),{language:31})).read(path),undefined);
  for(const input of [localized(path,Buffer.from('not an RSC')),localized(path,bytes,2),
    localized(path,bytes,0,literal(16,1)),localized(path,bytes,0,equal(31,240)),
    localized(path,bytes,0,equal(0x12345,1)),localized(path.replace('.RSC','.exe')),
    localized(path.replace('/import/','/data/'))]){
    const denied=await readSis(input,{language:1});
    assert.equal(new SymbianDrives(denied).read(denied.files.at(-1)!.path),undefined);
  }
});

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const drives=new SymbianDrives(await readSis(localized(),{language:1}));
  const fs=new FileServer(cpu,des,drives),heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const cleanup:[number,boolean][]=[];
  const files=new ResourceFiles(cpu,des,fs,n=>heap.alloc(n),p=>heap.free(p,0),
    (_,n)=>n,(p,base)=>cleanup.push([p,base]),code=>{throw Error('Leave '+code);});
  const call=(n:number,a=0,b=0,c=0,d=0)=>{
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    return files.call(n)!;
  };
  assert.equal(fs.connect(session),0);
  des.initBuf16(name,240);des.write16(name,path);
  des.initBuf8(output,4);
  return {cpu,des,drives,heap,cleanup,call};
}

test('RResourceFile confirms the file offset and serves local and qualified IDs through copied handles',async()=>{
  const {cpu,des,call,cleanup}=await setup();
  assert.equal(call(71,handle),handle);
  assert.equal(call(69,handle,session,name),0);
  assert.equal(call(323,handle),4);
  assert.equal(call(325,handle,0x49609002),0);
  assert.equal(call(66,handle,999),0);
  assert.equal(call(327,handle),0x49609000);
  assert.equal(call(423,handle,0x49609002),1);
  assert.equal(call(325,handle,0x49608002),0);
  const copy=output+32;
  cpu.write(copy,cpu.read(handle,24));
  assert.equal(call(326,copy,output,0x49609002),0);
  assert.equal(des.read8(output),'\xb0\xa0\x90\x80');
  assert.equal(call(328,output,copy),output);
  assert.equal(cpu.u32(output),0x101f4a6b);
  const ptr=call(324,copy,2);
  assert.deepEqual(cleanup,[[ptr,false]]);
  assert.equal(cpu.u32(ptr),4);
  assert.equal(cpu.u32(ptr+4),0x8090a0b0);
  assert.throws(()=>call(322,handle,4),/Leave -1$/);
  assert.equal(call(68,copy),0);
  assert.equal(call(323,handle),undefined);
});

test('CResourceFile slices embedded resources, owns its file and rejects invalid paths or output sizes',async()=>{
  const {cpu,des,call,drives,heap,cleanup}=await setup();
  const file=drives.privatePath+'packed';
  drives.write(file,Buffer.concat([Buffer.alloc(12),bytes,Buffer.alloc(80000)]));
  des.write16(name,file);
  const ptr=call(62,session,name,12,bytes.length);
  assert.deepEqual(cleanup,[[ptr,true]]);
  assert.equal(call(60,ptr),0);
  assert.equal(call(318,ptr,2),1);
  assert.equal(call(320,ptr),0x49609000);
  assert.throws(()=>call(319,ptr,output,1),/Leave -9/);
  assert.equal(des.read8(output),'');
  assert.equal(call(319,ptr,output,2),0);
  assert.equal(cpu.u32(output+8),0x8090a0b0);
  assert.equal(call(cpu.u32(cpu.u32(ptr)+4),ptr),0);
  assert.equal(heap.allocations.has(ptr),false);
  assert.throws(()=>call(61,session,name,90000,1),/Leave -6/);
  assert.throws(()=>call(69,handle,0,name),/Leave -8/);
  des.write16(name,'C:/private/11000000/import/foreign.rsc');
  assert.throws(()=>call(69,handle,session,name),/Leave -21/);
});
