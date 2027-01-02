import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Directory} from '../src/core/symbian/directory';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {OpenCSystem} from '../src/core/symbian/open-c-system';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const path=RAM_BASE+64,out=path+1024,session=out+128,handle=session+8;
async function setup(){
  const cpu=await ArmCpu.create(await wasm),des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:0x80000000,name:'Reader',vendor:'Retro',version:'1',warnings:[],
    files:[{path:'C:/private/80000000/hidden',index:0,operation:1,bytes:Uint8Array.of(70)}]},
    {sid:0xabc01234});
  drives.write(drives.privatePath+'data.bin',Uint8Array.of(4,5,6,7));
  const fs=new FileServer(cpu,des,drives);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+32768);
  const directory=new Directory(cpu,des,drives,fs,n=>heap.alloc(n),p=>heap.free(p),()=>0);
  let error=0;
  const sys=new OpenCSystem(cpu,des,fs,drives,directory,heap,n=>error=n);
  function call(n:number,...args:number[]){
    error=0;
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return sys.call(n)!;
  }
  function name(value:string,wide=false){
    cpu.write(path,Buffer.from(value+'\0',wide?'utf16le':'utf8'));
    return path;
  }
  function estlib(n:number,arg:number){
    error=0;cpu.reg(0,arg);
    return sys.estlib(n)!;
  }
  return {cpu,des,drives,fs,heap,call,estlib,name,errno:()=>error};
}

test('ESTLIB shares private directory checks while exposing a pointer-based dirent',async()=>{
  const {cpu,des,heap,call,estlib,name,errno}=await setup();
  const initial=heap.left;
  assert.equal(estlib(207,name('C:/private/80000000')),0);
  assert.equal(errno(),13);
  const dir=estlib(207,name('.'));
  assert.ok(dir);
  assert.equal(call(273,dir),0);
  assert.equal(errno(),9);
  const entry=estlib(217,dir);
  assert.equal(cpu.u16(entry+4),8);
  assert.equal(des.readCString(cpu.u32(entry+8),1,32),'data.bin');
  assert.equal(estlib(217,dir),0);
  assert.equal(errno(),0);
  assert.equal(estlib(224,dir),0);
  assert.equal(estlib(217,dir),entry);
  assert.equal(estlib(122,dir),0);
  assert.equal(estlib(217,dir),0);
  assert.equal(errno(),9);
  assert.equal(heap.left,initial);
});

test('Open C directory queries handle roots, the process SID and explicitly mounted card paths',async()=>{
  const {cpu,des,drives,heap,call,name,errno}=await setup();
  const initial=heap.left;
  assert.equal(call(252,name('E:/Books/')),0);
  assert.equal(errno(),2);
  drives.mountCard({capacity:1024,free:1021,entries:[
    {path:'E:\\Books',directory:true,size:0,readOnly:true},
    {path:'E:\\Books\\书.pdf',directory:false,size:3,readOnly:true}],
    read(){assert.fail('metadata must not read card contents');},async commit(){assert.fail('no writes');}});
  for(const [folder,child,type] of [
    ['C:/','private',4],['.','data.bin',8],['./','data.bin',8],
    [drives.privatePath,'data.bin',8],[drives.privatePath.slice(0,-1).toUpperCase(),'data.bin',8],
    ['e:/','Books',4],['e:/Books/','书.pdf',8],['E:\\books','书.pdf',8],
  ] as const){
    const drive=folder[0].toUpperCase()==='E'?4:2;
    assert.equal(call(344,name(folder),out),0,folder);
    assert.equal(cpu.u32(out),drive);
    assert.equal(cpu.u16(out+8),0o40500);
    assert.equal(call(28,path,5),0);
    assert.equal(call(28,path,2),-1);
    assert.equal(errno(),13);
    assert.equal(call(251,path,0),-1);
    assert.equal(errno(),21);
    const ptr=call(252,path);
    assert.ok(ptr,folder);
    const entry=call(273,ptr);
    assert.ok(entry);
    assert.equal(cpu.read(entry+6,1)[0],type);
    assert.equal(cpu.read(entry+7,1)[0],Buffer.byteLength(child));
    assert.equal(Buffer.from(cpu.read(entry+8,Buffer.byteLength(child)+1)).toString(),child+'\0');
    assert.equal(call(273,ptr),0);
    assert.equal(errno(),0);
    assert.equal(call(289,ptr),0);
    assert.equal(call(273,ptr),entry);
    assert.equal(call(58,ptr),0);
    assert.equal(call(273,ptr),0);
    assert.equal(errno(),9);
  }
  assert.equal(heap.left,initial);
  assert.equal(call(501,name('e:/Books/书.pdf',true),out),0);
  assert.equal(cpu.u32(out+48),3);
  assert.equal(call(429,path,4),0);
  assert.equal(call(429,path,2),-1);
  assert.equal(errno(),13);
  assert.equal(call(252,name('E:/Books/书.pdf')),0);
  assert.equal(errno(),20);
  const pw=call(153,0);
  assert.equal(des.readCString(cpu.u32(pw+28),1,256),drives.privatePath);
  assert.equal(call(151,name('root')),pw);
  assert.equal(call(153,1),0);
});

test('Open C refuses other private trees and malformed names without relaxing RFs path rules',async()=>{
  const {drives,call,name,errno}=await setup();
  for(const foreign of ['C:/PrIvAtE/80000000','C:/private/80000000/hidden','E:/private/abc012345/']){
    assert.equal(call(252,name(foreign)),0);
    assert.equal(errno(),13);
    assert.equal(call(344,path,out),-1);
    assert.equal(errno(),13);
    assert.equal(call(251,path,0),-1);
    assert.equal(errno(),13);
  }
  for(const invalid of ['..','./../abc01234','C:/private/../','./C:/','//host/dir/','data.bin/','C:/missing']){
    assert.equal(call(252,name(invalid)),0,invalid);
    assert.equal(call(28,path,0),-1,invalid);
  }
  const longest='E:/'+'x'.repeat(253);
  assert.equal(drives.makeDirectory(longest,false),0);
  const ptr=call(252,name(longest));
  assert.ok(ptr);
  assert.equal(call(273,ptr),0);
  assert.equal(call(58,ptr),0);
});

test('Open C dup shares the seek offset and RFs exclusion until the last descriptor closes',async()=>{
  const {cpu,des,fs,call,name,errno}=await setup();
  assert.equal(call(251,name('./data.bin'),1),-1);
  assert.equal(errno(),13);
  const fd=call(251,path,0x10000),alias=call(67,fd);
  assert.ok(fd>=3&&alias>fd);
  assert.equal(call(104,fd,out),0);
  assert.equal(cpu.u16(out+8),0o100400);
  assert.equal(cpu.u32(out+48),4);
  assert.equal(call(272,fd,out,2),2);
  assert.equal(cpu.u16(out),0x0504);
  assert.equal(call(219,alias,0,1),2);
  assert.equal(call(272,alias,out,8),2);
  assert.equal(cpu.u16(out),0x0706);
  assert.equal(call(219,fd,-1,2),3);
  assert.equal(call(57,fd),0);
  assert.equal(call(272,alias,out,2),1);
  assert.equal(cpu.read(out,1)[0],7);
  assert.equal(call(272,alias,out,2),0);
  assert.equal(call(57,fd),-1);
  assert.equal(errno(),9);
  assert.equal(fs.connect(session),0);
  des.initBuf16(path,256);des.write16(path,'data.bin');
  cpu.reg(3,0x200);
  assert.equal(fs.call(93,handle,session,path),-14);
  assert.equal(call(57,alias),0);
  cpu.reg(3,0x200);
  assert.equal(fs.call(93,handle,session,path),0);
  assert.equal(call(251,name('DATA.bin'),0),-1);
  assert.equal(errno(),16);
});

test('Open C read streams the card in bounded chunks, retaining the shared position after a short read',async()=>{
  const {cpu,drives,call,name,errno}=await setup();
  const chunk=65536,size=2*chunk+37,dst=RAM_BASE+chunk;
  const reads:number[][]=[];
  let fault=-1;
  drives.mountCard({capacity:size,free:0,entries:[{path:'E:\\book.pdf',directory:false,readOnly:true,size}],
    read(path,start,length){
      assert.equal(path,'E:\\book.pdf');
      assert.ok(length<=chunk);
      reads.push([start,length]);
      return new Uint8Array(start===fault?0:length).fill(1+Math.floor(start/chunk));
    },async commit(){assert.fail('no writes');}});
  const fd=call(251,name('E:/book.pdf'),0),alias=call(67,fd);
  assert.throws(()=>call(272,fd,RAM_BASE+cpu.size-size+1,size),/越界/);
  assert.deepEqual(reads,[]);
  cpu.fill(dst+size,55,1);
  assert.equal(call(272,fd,dst,size+1),size);
  assert.deepEqual(reads,[[0,chunk],[chunk,chunk],[2*chunk,37]]);
  assert.deepEqual([...cpu.read(dst+chunk-1,2)],[1,2]);
  assert.deepEqual([...cpu.read(dst+size-1,2)],[3,55]);
  assert.equal(call(272,alias,dst,size),0);
  assert.equal(call(219,alias,0,0),0);
  fault=chunk;
  assert.equal(call(272,fd,dst,size),chunk);
  assert.equal(call(219,alias,0,1),chunk);
  assert.equal(call(272,alias,dst,1),-1);
  assert.equal(errno(),5);
  fault=-1;
  assert.equal(call(272,fd,dst,size),size-chunk);
  assert.equal(call(57,fd),0);
  assert.equal(call(57,alias),0);
});

test('Open C handles are bounded and failed allocations release their reader locks',async()=>{
  const {fs,des,call,name,errno,heap}=await setup();
  const initial=heap.left;
  const dirs=Array.from({length:32},()=>call(252,name('.')));
  assert.equal(new Set(dirs).size,32);
  assert.equal(call(252,path),0);
  assert.equal(errno(),24);
  for(const ptr of dirs)assert.equal(call(58,ptr),0);
  assert.equal(heap.left,initial);
  const fd=call(251,name('data.bin'),0);
  const copies=Array.from({length:63},()=>call(67,fd));
  assert.equal(call(251,path,0),-1);
  assert.equal(errno(),24);
  for(const ptr of [fd,...copies])assert.equal(call(57,ptr),0);
  assert.equal(fs.connect(session),0);
  des.initBuf16(path,256);des.write16(path,'data.bin');
  assert.equal(fs.call(65,session,path),0);
});
