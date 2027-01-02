import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {FileStreams} from '../src/core/symbian/file-streams';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const session=RAM_BASE+0x100,writer=session+32,reader=writer+128,status=reader+128;
const path=RAM_BASE+0x400,buf=path+0x300,wide=buf+0x100,raw=wide+0x100;
const writeMode=0x200;
class Leave extends Error {
  constructor(readonly code:number){super('Leave '+code);}
}
const leaves=(code:number)=>(error:unknown)=>error instanceof Leave&&error.code===code;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:1,name:'Streams',version:'1',vendor:'Test',warnings:[],files:[
    {path:'C:\\resource\\apps\\test.rsc',index:0,operation:1,bytes:Uint8Array.of(1,2,3)}
  ]});
  const fs=new FileServer(cpu,des,drives);
  const pushed:number[]=[];
  const streams=new FileStreams(cpu,des,fs,n=>heap.alloc(n),p=>heap.free(p,0),code=>{throw new Leave(code);},
    (_,slot)=>0xf0000000+slot*4);
  assert.equal(fs.connect(session),0);
  des.initBuf16(path,256);
  des.write16(path,'state.dat');
  const file=drives.privatePath+'state.dat';
  function call(n:number,a:number,b=0,c=0,d=0){
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    return streams.call(n,p=>pushed.push(p));
  }
  const bytes=()=>drives.read(file);
  return {cpu,heap,des,drives,fs,streams,pushed,call,file,bytes,end:RAM_BASE+cpu.size};
}

test('HBufC16 read uses the record length, preserves the next mark and rejects overflow before reading the body',async()=>{
  const {des,streams,call}=await setup();
  call(377,writer,session,path,writeMode);
  des.initBuf16(wide,32);
  des.write16(wide,'中🙂');
  call(7,wide,writer);
  for(const byte of [10,65,66,0,4,90])call(163,writer,byte);
  call(168,writer);
  call(332,reader,session,path);
  assert.equal(streams.readHeapText(reader,3),'中🙂');
  assert.equal(streams.readHeapText(reader,2),'AB');
  assert.equal(streams.readHeapText(reader,0),'');
  assert.throws(()=>streams.readHeapText(reader,0),leaves(-9));
  assert.equal(call(97,reader),90);
  assert.throws(()=>streams.readHeapText(reader,1),leaves(-25));
  call(112,reader);
  assert.equal(streams.readHeapText(reader,1),undefined);
});

test('ESTOR serializes signed and unsigned integers little-endian and reads exactly one scalar at a time',async()=>{
  const {cpu,heap,call,bytes}=await setup();
  cpu.fill(writer+4,0xff,8);
  assert.equal(call(532,writer+4),writer+4);
  assert.deepEqual([...cpu.read(writer+4,8)],Array(8).fill(0));
  assert.equal(call(377,writer,session,path,writeMode),0);
  for(const [n,value] of [[160,-128],[161,-2],[162,-2147483648],[163,255],[166,0x80fe],[167,0xfedcba98]])
    assert.equal(call(n,writer,value),0);
  assert.equal(call(178,writer),0);
  assert.equal(call(168,writer),0);
  assert.deepEqual(bytes(),Uint8Array.of(128,254,255,0,0,0,128,255,254,128,152,186,220,254));
  assert.equal(call(332,reader,session,path),0);
  assert.equal(call(113,reader),-128);
  assert.equal(call(95,reader),-2);
  assert.equal(call(96,reader),-2147483648);
  assert.equal(call(97,reader),255);
  assert.equal(call(100,reader),0x80fe);
  assert.equal(call(101,reader),0xfedcba98);
  assert.throws(()=>call(97,reader),leaves(-25));
  assert.equal(call(112,reader),0);
  assert.equal(cpu.u32(reader),0);
  assert.equal(heap.allocations.size,0);
});

test('ESTOR real64 honors EABI alignment and returns both words including signed zero and NaN payloads',async()=>{
  const {cpu,call,bytes}=await setup();
  const pairs=[[0,0x80000000],[0xdeadbeef,0x7ff8fedc],[0,0x3ff00000]];
  call(377,writer,session,path,writeMode);
  for(const [lo,hi] of pairs)assert.equal(call(165,writer,42,lo,hi),0);
  call(163,writer,1);
  call(168,writer);
  assert.deepEqual(bytes(),Uint8Array.of(0,0,0,0,0,0,0,128,239,190,173,222,220,254,248,127,0,0,0,0,0,0,240,63,1));
  call(332,reader,session,path);
  for(const [lo,hi] of pairs)assert.deepEqual([call(99,reader),cpu.reg(1)],[lo,hi]);
  assert.throws(()=>call(99,reader),leaves(-25));
  assert.throws(()=>call(97,reader),leaves(-25));
});

test('ExternalizeL and InternalizeL round-trip SCSU descriptors across all cardinality widths',async()=>{
  const {heap,des,call,bytes}=await setup();
  const address=heap.alloc(8+8192*2);
  des.initBuf16(address,8192);
  const cases:[string,number[]][]=[
    ['',[0]],
    ['a\0\t\x1f\x80ÿ中🙂',[36,97,0,9,14,0,31,128,255,14,78,45,14,216,61,14,222,66]],
    ['x'.repeat(63),[252]],['x'.repeat(64),[1,2]],
    ['x'.repeat(8191),[249,255]],['中'.repeat(8192),[3,0,2,0]],
  ];
  call(377,writer,session,path,writeMode);
  for(const [text,prefix] of cases){
    const cursor=bytes()!.length;
    des.write16(address,text);
    assert.equal(call(7,address,writer),0);
    assert.deepEqual([...bytes()!.subarray(cursor,cursor+prefix.length)],prefix);
    assert.equal(call(13,address,writer),undefined);
    assert.equal(call(163,writer,0x45),0);
  }
  call(168,writer);
  call(332,reader,session,path);
  for(const [text] of cases){
    des.write16(address,'before');
    assert.equal(call(7,address,reader),undefined);
    assert.equal(call(13,address,reader),0);
    assert.equal(des.read16(address),text);
    assert.equal(call(97,reader),0x45);
  }
  call(112,reader);
  heap.free(address,0);
  assert.equal(heap.allocations.size,0);
});

test('InternalizeL widens 8-bit records, decodes dynamic and supplementary windows and leaves the next field untouched',async()=>{
  const {des,drives,call,file}=await setup();
  drives.write(file,Uint8Array.of(14,97,128,255,16,0x12,0xcf,0x0f,0x4e,0x2d,0xf1,1,0xec,0xc2,42));
  des.initBuf16(wide,4);
  call(332,reader,session,path);
  assert.equal(call(13,wide,reader),0);
  assert.equal(des.read16(wide),'a\x80ÿ');
  assert.equal(call(13,wide,reader),0);
  assert.equal(des.read16(wide),'я中🙂');
  assert.equal(call(97,reader),42);
});

test('InternalizeL rejects corrupt or truncated fields, insufficient space and lost file handles',async()=>{
  const {cpu,des,drives,fs,call,file}=await setup();
  des.initBuf16(wide,4);
  des.write16(wide,'keep');
  for(const [record,error] of [
    [[], -25],[[1],-25],[[3,0,0],-25],[[7],-20],[[4,0xe,65],-25],
    [[4,0xc],-20],[[4,0xb,1,0xec,0xc2],-20],[[20],-9],[[10,0x41],-25]
  ] as const){
    drives.write(file,Uint8Array.from(record));
    call(332,reader,session,path);
    assert.throws(()=>call(13,wide,reader),leaves(error));
    assert.equal(des.read16(wide),'keep');
    call(112,reader);
  }
  call(332,reader,session,path);
  assert.ok(fs.close(cpu.u32(session)));
  assert.throws(()=>call(13,wide,reader),leaves(-8));
});

test('ESTOR writes pointer ranges and 8/16-bit descriptors in code units without lengths or terminators',async()=>{
  const {cpu,des,call,bytes}=await setup();
  call(378,writer,session,path,writeMode);
  cpu.write(raw,[0,0x80,0xff,0x42]);
  assert.equal(call(170,writer,raw,3),0);
  assert.equal(call(171,writer,raw,2),0);
  des.initBuf8(buf,32);
  des.write8(buf,'a\0\xff');
  assert.equal(call(174,writer,buf),0);
  assert.equal(call(175,writer,buf,2),0);
  des.initBuf16(wide,16);
  des.write16(wide,'中\0🙂');
  assert.equal(call(176,writer,wide),0);
  assert.equal(call(177,writer,wide,1),0);
  const expected=Uint8Array.of(0,128,255,0,128,255,66,97,0,255,97,0,45,78,0,0,61,216,66,222,45,78);
  assert.deepEqual(bytes(),expected);
  call(168,writer);
  call(332,reader,session,path);
  des.initBuf8(buf,12);
  des.write8(buf,'x');
  assert.equal(call(105,reader,buf),0);
  assert.equal(des.read8(buf),Buffer.from(expected.slice(0,12)).toString('latin1'));
  assert.equal(call(107,reader,buf,10),0);
  assert.equal(des.read8(buf),Buffer.from(expected.slice(12)).toString('latin1'));
  assert.equal(call(107,reader,buf,0),0);
  assert.equal(des.read8(buf),'');
});

test('invalid write lengths and addresses never corrupt data or advance position',async()=>{
  const {cpu,des,call,bytes,end}=await setup();
  call(377,writer,session,path,writeMode);
  call(163,writer,1);
  des.initBuf8(buf,8);des.write8(buf,'xy');
  des.initBuf16(wide,8);des.write16(wide,'中文');
  for(const [n,source,length] of [[175,buf,3],[177,wide,3],[175,buf,-1],[171,raw,0x8000000]])
    assert.throws(()=>call(n,writer,source,length),leaves(-6));
  assert.throws(()=>call(170,writer,end-1,2),/越界/);
  assert.throws(()=>call(171,writer,end-2,2),/越界/);
  cpu.u32(raw,0x10000002);cpu.u32(raw+4,end-1);
  assert.throws(()=>call(174,writer,raw),/越界/);
  assert.equal(call(170,writer,0,0),0);
  assert.deepEqual(bytes(),Uint8Array.of(1));
  assert.equal(call(163,writer,2),0);
  assert.deepEqual(bytes(),Uint8Array.of(1,2));
});

test('ReadL rejects overflow before reading, leaves at EOF and consumes a short final record only once',async()=>{
  const {cpu,des,drives,call,file,end}=await setup();
  drives.write(file,Uint8Array.of(7,8,9));
  call(332,reader,session,path);
  des.initBuf8(buf,4);des.write8(buf,'keep');
  assert.throws(()=>call(107,reader,buf,5),leaves(-9));
  assert.throws(()=>call(107,reader,buf,-1),leaves(-6));
  assert.equal(des.read8(buf),'keep');
  cpu.u32(raw,0x20000000);cpu.u32(raw+4,2);cpu.u32(raw+8,end-1);
  assert.throws(()=>call(105,reader,raw),/越界/);
  assert.equal(call(97,reader),7);
  assert.throws(()=>call(105,reader,buf),leaves(-25));
  assert.deepEqual([...cpu.read(buf+8,2)],[8,9]);
  assert.throws(()=>call(113,reader),leaves(-25));
  call(112,reader);
  call(332,reader,session,path);
  assert.throws(()=>call(101,reader),leaves(-25));
  assert.throws(()=>call(97,reader),leaves(-25));
});

test('Open, Create and Replace respect RFs modes, notifications, exclusivity and cleanup-stack Close',async()=>{
  const {cpu,heap,des,fs,streams,pushed,call,bytes}=await setup();
  assert.equal(call(332,reader,session,path),-1);
  assert.equal(call(374,writer,0,path,writeMode),-8);
  assert.equal(heap.allocations.size,0);
  cpu.reg(3,path);
  assert.equal(fs.call(34,session,32,status),0);
  assert.equal(call(377,writer,session,path,writeMode),0);
  assert.equal(call(378,writer,session,path,writeMode),-14);
  assert.equal(call(332,reader,session,path),-14);
  assert.equal(call(169,writer),0);
  assert.deepEqual(pushed,[writer]);
  assert.equal(cpu.u32(status),0x80000001);
  assert.equal(call(166,writer,0x0201),0);
  assert.equal(cpu.u32(status),0);
  streams.close(pushed.pop()!);
  assert.equal(cpu.u32(writer),0);
  assert.equal(call(168,writer),0);
  assert.equal(call(178,writer),0); // RWriteStream::CommitL has a null sink after Close.
  cpu.u32(writer,writer+8);
  assert.equal(call(178,writer),undefined); // Unrecognised, non-null sink.
  cpu.u32(writer,0);
  assert.equal(call(377,writer,session,path,writeMode),-11);
  assert.equal(call(374,writer,session,path,writeMode),0);
  call(163,writer,3);call(168,writer);
  assert.deepEqual(bytes(),Uint8Array.of(3,2));
  assert.equal(call(378,writer,session,path,writeMode),0);
  assert.deepEqual(bytes(),new Uint8Array());
  assert.ok(fs.close(cpu.u32(session)));
  assert.throws(()=>call(178,writer),leaves(-8));
  assert.equal(call(168,writer),0);
  fs.connect(session);
  des.write16(path,'C:\\resource\\apps\\test.rsc');
  assert.equal(call(374,writer,session,path,writeMode),-21);
  assert.equal(call(378,writer,session,path,writeMode),-21);
  assert.equal(heap.allocations.size,0);
});

test('opening a malformed path releases the temporary RFile and permits reuse of the stream',async()=>{
  const {cpu,heap,call,bytes,end}=await setup();
  const before=heap.left;
  for(const n of [332,374,377,378]){
    assert.throws(()=>call(n,writer,session,end-2),/越界/);
    assert.throws(()=>call(n,end-2,session,path),/越界/);
    assert.equal(cpu.u32(writer),0);
    assert.equal(heap.left,before);
    assert.equal(bytes(),undefined);
  }
  assert.equal(call(377,writer,session,path,writeMode),0);
  assert.equal(call(168,writer),0);
  assert.equal(heap.left,before);
});

test('RFileBuf seeking uses the open file and SizeL preserves the cursor',async()=>{
  const {cpu,call,streams,bytes}=await setup();
  function seek(owner:number,mark:number,origin:number,delta:number){
    const ptr=cpu.u32(owner);
    assert.equal(cpu.u32(cpu.u32(ptr)+8*4),0xf0000020);
    cpu.reg(0,ptr);cpu.reg(1,mark);cpu.reg(2,origin);cpu.reg(3,delta);
    return streams.buffer(8);
  }
  assert.equal(call(377,writer,session,path,writeMode),0);
  call(167,writer,0x04030201);
  assert.equal(seek(writer,2,0,1),1);
  assert.equal(seek(writer,0,2,0),4);
  assert.throws(()=>seek(writer,1,1,0),leaves(-6));
  call(163,writer,42);
  assert.deepEqual(bytes(),Uint8Array.of(1,42,3,4));
  call(168,writer);
  assert.equal(call(332,reader,session,path),0);
  assert.equal(seek(reader,1,2,-3),1);
  assert.equal(seek(reader,0,2,0),4);
  assert.equal(call(97,reader),42);
  assert.equal(seek(reader,1,1,1),3);
  assert.equal(call(97,reader),4);
  call(112,reader);
});
