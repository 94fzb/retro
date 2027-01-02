import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {Directory} from '../src/core/symbian/directory';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {FileStreams} from '../src/core/symbian/file-streams';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const session=RAM_BASE+256,file=session+16,status=file+16,buffer=status+16;
const name=buffer+128,other=name+544,parser=other+544,data=parser+544;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:1,name:'Files',vendor:'Test',version:'1',warnings:[],files:[
    {index:0,operation:1,path:'C:\\private\\00000001\\initial.cfg',bytes:Uint8Array.of(1,2,3)},
    {index:1,operation:1,path:'C:\\resource\\other.cfg',bytes:Uint8Array.of(5)},
  ]});
  const fs=new FileServer(cpu,des,drives);
  const alloc=(n:number)=>heap.alloc(n),free=(p:number)=>heap.free(p,0);
  const virtual=(_:string,n:number)=>0xf0000000+n*4;
  const dir=new Directory(cpu,des,drives,fs,alloc,free,virtual);
  const streams=new FileStreams(cpu,des,fs,alloc,free,error=>{throw Error('Leave '+error);},virtual);
  const pushed:number[]=[];
  function reg(a:number,b=0,c=0,d=0){
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
  }
  function call(n:number,a:number,b=0,c=0,d=0){
    reg(a,b,c,d);
    return streams.call(n,p=>pushed.push(p));
  }
  function server(n:number,a:number,b=0,c=0,d=0){
    reg(a,b,c,d);
    return dir.call('efsrv.dll',n,p=>pushed.push(p))??fs.call(n);
  }
  assert.equal(fs.connect(session),0);
  des.initBuf16(name,256);
  des.initBuf16(other,256);
  des.write16(name,'sample.dat');
  return {cpu,heap,des,drives,fs,streams,pushed,call,server,path:drives.privatePath+'sample.dat'};
}

test('RFile::SetAtt requires write access and only clears mutable attributes on the virtual disk',async()=>{
  const {server,drives,path}=await setup();
  assert.equal(server(107,file,0,2),-8);
  assert.equal(server(108,file,session,name,515),0);
  assert.equal(server(107,file,0,2),0);
  assert.equal(server(107,file,2,2),-6);
  assert.equal(server(107,file,0x118,2),0);
  assert.equal(server(107,file,2,0),-5);
  assert.equal(server(300,file),0);
  assert.equal(server(93,file,session,name,0),0);
  assert.equal(server(107,file,0,2),-21);
  assert.deepEqual(drives.read(path),new Uint8Array());
});

test('RFile and Open C share lazy private defaults, exclusive locks and restored content',async()=>{
  const {cpu,des,server,drives,fs}=await setup();
  const path=drives.privatePath+'initial.cfg';
  des.write16(name,'Initial.CFG');
  assert.equal(server(93,file,session,name,512),0);
  assert.equal(server(305,file,other),0);
  assert.equal(des.read16(other),path);
  assert.equal(fs.openReader('initial.cfg'),-14);
  assert.equal(fs.openReader('retro-stdio/initial.cfg'),-1);
  assert.deepEqual(drives.snapshot().files,[]);
  des.initBuf8(data,8);
  des.write8(data,'X');
  assert.equal(server(101,file,1,data),0);
  assert.equal(fs.openReader('retro-stdio/initial.cfg'),-14);
  assert.equal(server(259,file,0,data),0);
  assert.equal(des.read8(data),'\x01X\x03');
  assert.equal(server(109,file,2),0);
  assert.equal(server(300,file),0);
  const stream=fs.openReader('initial.cfg');
  assert(typeof stream!=='number');
  assert.deepEqual(stream.read(0,2),Uint8Array.of(1,88));
  assert.equal(server(108,file,session,name,512),-14);
  stream.close();
  assert.equal(server(233,session,name,parser),0);
  assert.equal(cpu.u32(parser+4),2);
  assert.deepEqual(drives.read(path),Uint8Array.of(1,2,3));
  assert.equal(server(108,file,session,name,512),0);
  des.write8(data,'Save');
  assert.equal(server(97,file,data),0);
  assert.equal(server(300,file),0);
  const next=await setup();
  next.drives.restore(drives.snapshot());
  next.des.write16(name,path);
  next.des.initBuf8(data,8);
  assert.equal(next.server(93,file,session,name),0);
  assert.equal(next.server(255,file,data),0);
  assert.equal(next.des.read8(data),'Save');
  next.des.write16(name,'C:\\resource\\other.cfg');
  assert.equal(next.server(108,buffer,session,name),-21);
  assert.deepEqual(next.drives.read(path),Uint8Array.of(1,2,3));
  assert.deepEqual(next.drives.read('C:\\resource\\other.cfg'),Uint8Array.of(5));
});

test('RFileBuf allows independent positional transfers, Reset, seek, truncate and double close',async()=>{
  const {cpu,drives,call,path,heap,server}=await setup();
  cpu.u32(buffer+52,0xcafe);
  assert.equal(call(531,buffer,2048),buffer);
  assert.equal(call(515,buffer,session,name),-1);
  assert.equal(heap.allocations.size,0);
  assert.equal(call(520,buffer,session,name,512),0);
  assert.equal(server(264,buffer+28,status),0); // Inline RFileBuf::File()
  assert.equal(cpu.u32(status),0);
  assert.equal(call(515,buffer,session,name),-14);
  cpu.write(data,[5,6,7,8]);
  assert.equal(call(526,buffer,data,4),0);
  assert.equal(call(521,buffer,data+4,2),2);
  assert.equal(call(518,buffer),0);
  assert.equal(cpu.u32(buffer+24),2048);
  assert.equal(call(521,buffer,data+6,4),2);
  assert.deepEqual([...cpu.read(data+4,4)],[5,6,7,8]);
  assert.equal(call(523,buffer,2,2,-2),2);
  assert.equal(call(526,buffer,data,2),0);
  assert.deepEqual(drives.read(path),Uint8Array.of(5,6,5,6));
  assert.equal(call(528,buffer,3),0);
  assert.equal(call(523,buffer,0,2,0),3);
  assert.throws(()=>call(523,buffer,1,2,1),/Leave -25/);
  assert.equal(call(523,buffer,1,1,0),3);
  assert.equal(call(525,buffer),0);
  assert.equal(call(517,buffer),0);
  assert.equal(call(517,buffer),0);
  assert.equal(cpu.u32(buffer+52),0xcafe);
  assert.equal(call(515,buffer,session,name),0);
  assert.throws(()=>call(526,buffer,data,2),/Leave -21/);
  assert.equal(call(66,buffer),0);
  assert.equal(call(524,buffer,session,name,512),0);
  assert.equal(drives.read(path)!.length,0);
  assert.equal(call(529,buffer),0);
  assert.equal(heap.allocations.size,0);
});

test('RFile streams move their existing RFile handle, preserve exclusivity and round-trip UTF-16 and raw bytes',async()=>{
  const {cpu,des,streams,call,pushed,server,heap}=await setup();
  assert.equal(server(105,file,session,name,512),0);
  const handle=cpu.u32(file+4);
  assert.throws(()=>call(379,buffer,file,-1),/Leave -6/);
  assert.equal(cpu.u32(file+4),handle);
  assert.equal(call(379,buffer,file,1),buffer);
  assert.equal(cpu.u32(file+4),0);
  assert.equal(cpu.u32(buffer),buffer+8);
  assert.equal(cpu.u32(buffer+8+32),handle);
  assert.equal(server(300,file),0);
  assert.equal(server(210,session,name,status),0);
  assert.equal(cpu.u32(status),1);
  des.initBuf16(data,5);des.write16(data,'中🙂');
  assert.equal(call(176,buffer,data),0);
  assert.equal(call(167,buffer,0x12345678),0);
  assert.equal(call(179,buffer),0);
  assert.equal(server(210,session,name,status),0);
  assert.equal(cpu.u32(status),0);
  assert.equal(server(93,file,session,name),0);
  assert.equal(call(334,buffer,file,1),buffer);
  assert.equal(cpu.u32(buffer),buffer+4);
  assert.equal(call(102,buffer),0);
  assert.throws(()=>call(110,buffer,data,6),/Leave -9/);
  assert.equal(call(110,buffer,data,3),0);
  assert.equal(des.read16(data),'中🙂');
  assert.equal(call(103,buffer,data,1),0);
  assert.equal(cpu.read(data,1)[0],0x78);
  assert.equal(call(104,buffer,data,1),0);
  assert.equal(cpu.u16(data),0x3456);
  assert.equal(call(111,buffer,1),0);
  assert.throws(()=>call(111,buffer,1),/Leave -25/);
  streams.close(pushed.pop()!);
  assert.equal(heap.allocations.size,0);
  assert.throws(()=>call(333,buffer,file,0),/Leave -8/);
});

test('RFileBuf request-status transfers complete the supplied descriptor once and release on cleanup',async()=>{
  const {cpu,des,streams,call,pushed,server}=await setup();
  assert.equal(server(105,file,session,name,512),0);
  assert.equal(call(532,buffer),buffer);
  assert.equal(call(519,buffer,file),0);
  assert.equal(call(67,buffer),0);
  des.initBuf8(data,12);
  des.write8(data,'abc');
  cpu.u32(status,0x80000001);cpu.u32(status+4,7);
  assert.equal(call(527,buffer,data,3,status),3);
  assert.equal(cpu.u32(status),0);
  assert.equal(cpu.u32(status+4),5);
  assert.equal(call(70,buffer),0);
  cpu.u32(status,0x80000001);
  assert.throws(()=>call(522,buffer,data,13,status),/Leave -9/);
  assert.equal(cpu.u32(status),0x80000001);
  assert.equal(des.read8(data),'abc');
  assert.equal(call(522,buffer,data,12,status),12);
  assert.equal(cpu.u32(status),0);
  assert.equal(des.read8(data),'abc');
  streams.close(pushed.pop()!);
  assert.equal(server(93,file,session,name),0);
});

test('CFileMan single-file copy, move and rename respect drive boundaries and SID protection',async()=>{
  const {cpu,des,server,drives,path}=await setup();
  const manager=server(141,session)!;
  const bytes=Uint8Array.of(1,2,3);
  drives.write(path,bytes);
  des.write16(other,'E:\\data\\test.dat');
  assert.equal(server(147,manager,name,other,1),-6);
  assert.equal(server(137,manager,name,other,2),-5);
  assert.equal(server(137,manager,name,other,1),0);
  assert.deepEqual(drives.read(path),bytes);
  assert.equal(server(139,manager,name,other,0),-11);
  assert.equal(server(139,manager,name,other,1),0);
  assert.equal(drives.read(path),undefined);
  des.write16(name,'C:\\private\\00000002\\forbidden');
  assert.equal(server(139,manager,other,name,1),-21);
  assert.deepEqual(drives.read(des.read16(other)),bytes);
  des.write16(name,'E:\\data\\new.dat');
  assert.equal(server(147,manager,other,name,1),0);
  assert.deepEqual(drives.read(des.read16(name)),bytes);
  assert.equal(server(210,session,other,status),0);
  assert.equal(cpu.u32(status),0);
});

test('RFs::Parse applies explicit, related and session fields without turning them into file operations',async()=>{
  const {des,drives,server}=await setup();
  server(118,parser);
  assert.equal(server(234,session,name,parser),0);
  assert.equal(des.read16(parser+24),drives.privatePath+'sample.dat');
  des.write16(name,'*');
  des.write16(other,'E:\\data\\other.bin');
  assert.equal(server(235,session,name,other,parser),0);
  assert.equal(des.read16(parser+24),'E:\\data\\*.bin');
  assert.equal(server(193,parser),1);
  assert.equal(server(196,parser),0);
  assert.equal(server(234,0,name,parser),-8);
});
