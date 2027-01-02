import {dottedPenProbe,exe,storageProbe,uid} from './fixtures/symbian';
import {readSis} from '../src/core/symbian/sis';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {probeS60} from '../src/core/symbian/process';
import type {SisPackage} from '../src/core/symbian/sis';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const path='!:\\sys\\bin\\probe.exe';
function pack(bytes:Uint8Array):SisPackage{
  return {uid,name:'Test',vendor:'Retro',version:'1.0.0',warnings:[],
    files:[{path,index:0,operation:1,bytes}]};
}

test('E32 ARM invokes EUSER on the original stack, allocates a word and returns through Thumb',async()=>{
  const bytes=exe([
    0xe1a0600e, // mov r6,lr
    0xe1a00004, // mov r0,r4
    0xe1a0100d, // mov r1,sp
    0xe59fc028,0xe12fff3c, // ldr ip,slot 15 / blx ip
    0xe59fc024,0xe12fff3c, // InitProcess
    0xe3a00004,0xe59fc01c,0xe12fff3c, // User::AllocZL(4)
    0xe5900000, // ldr r0,[r0] (zero)
    0xe28f1005, // add r1,pc,#5 (thumb bit)
    0xe12fff31, // blx r1
    0xe12fff16, // bx r6
    0x4770302a, // Thumb adds r0,#42 / bx lr
    1360,585,654,
  ],[15,16,17]);
  const report=await probeS60(pack(bytes),await wasm);
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,42);
  assert.deepEqual(report.milestones,['thread-heap','process-init']);
  assert.deepEqual(report.trace.map(r=>r.ordinal),[1360,585,654]);
  assert.equal(bytes.readUInt32LE(156+4*15),1360);
});

test('RDebug::Printf accepts a C format string without accessing its private arguments or exposing it in a report',async()=>{
  // RDebug::Printf("log=%s", nullptr). A format string is not a TDesC.
  const code=[0xe92d4010,0xe28f0010,0xe3a01000,0xe59fc004,0xe12fff3c,0xe8bd8010,915,0x3d676f6c,0x7325];
  const report=await probeS60(pack(exe(code,[6])),await wasm);
  assert.equal(report.exitCode,0,report.reason);
  assert.equal(report.trace[0].ordinal,915);
  assert.ok(!JSON.stringify(report).includes('log=%s'));
});

test('the trace keeps its prefix and chronological tail when slots wrap, including on failure',async()=>{
  for(const count of [128,129,192,261]){
    // push {r4,lr}, load User::CommandLineLength, BLX from distinct sites.
    const code=[0xe92d4010,0xe59f4000+count*4,...Array(count).fill(0xe12fff34),0xe8bd8010,622];
    if(count===261)code[count+2]=0xe5900000; // read from NULL after the last call
    const report=await probeS60(pack(exe(code,[count+3])),await wasm);
    if(count===261)assert.match(report.reason!,/非法内存访问/);
    else assert.equal(report.exitCode,0,report.reason);
    assert.equal(report.calls,count);
    assert.equal(report.trace.length,128);
    const start=report.trace[0].lr;
    report.trace.forEach(({lr,ordinal},i)=>{
      assert.equal(ordinal,622);
      assert.equal(lr,start+4*(i<64?i:count-128+i));
    });
  }
});

test('synchronous AEABI division returns signed and unsigned quotients and remainders',async()=>{
  for(const ordinal of [135,155]){
    for(const remainder of [false,true]){
      const code=[0xe92d4010,0xe3e00006,0xe3a01003,0xe59fc008,0xe12fff3c,
        remainder?0xe1a00001:0xe1a00000,0xe8bd8010,ordinal]; // -7 / 3
      const run=async()=>probeS60(pack(exe(code,[7],'drtaeabi.dll')),await wasm);
      const x=ordinal===135?-7:0xfffffff9;
      assert.equal((await run()).exitCode,remainder?x%3:Math.trunc(x/3));
      code[2]=0xe3a01000;
      assert.match((await run()).reason!,/整数除零/);
    }
  }
});

test('ESTLIB htons truncates to 16 bits and htonl reverses all four ARM bytes',async()=>{
  for(const [ordinal,expected] of [[169,0x785634ab],[170,0x7856]]){
    const code=[0xe92d4010,0xe59f0008,0xe59fc008,0xe12fff3c,0xe8bd8010,0xab345678,ordinal];
    const report=await probeS60(pack(exe(code,[6],'estlib.dll')),await wasm);
    assert.equal(report.exitCode,expected);
  }
});

test('Open C errno survives a full main heap and an unrelated import does not load guest fonts',async()=>{
  // Allocate the entire 64 KiB heap, then request one more byte and read *__errno().
  const code=[0xe92d4010,0xe3a00801,0xe59f401c,0xe12fff34,0xe3a00001,0xe12fff34,
    0xe59fc010,0xe12fff3c,0xe5900000,0xe8bd8010,0,221,6];
  const report=await probeS60(pack(exe(code,[11,12],'libc.dll')),await wasm,undefined,undefined,undefined,
    undefined,undefined,{loadSystemFont:async()=>assert.fail('unexpected font request')});
  assert.equal(report.exitCode,12,report.reason);
});

test('Open C random is repeatable after srandom, returns a nonnegative 31-bit value and advances',async()=>{
  const step=(seed:number)=>(Math.imul(seed,1103515245)+12345)>>>0;
  for(const seed of [1,12,255]){
    const code=[0xe92d4010,0xe3a00000+seed,0xe59fc010,0xe12fff3c,0xe59f400c,0xe12fff34,0xe12fff34,0xe8bd8010,342,271];
    const report=await probeS60(pack(exe(code,[8,9],'libc.dll')),await wasm);
    assert.equal(report.exitCode,step(step(seed))>>>1,report.reason);
  }
});

test('ESTLIB realloc preserves bytes on growth and keeps the old block after allocation failure',async()=>{
  const code=[
    0xe92d4010,0xe3a00001,0xe3a01008,0,0xe12fff3c, // calloc(1,8)
    0xe3a0102a,0xe5801000,0xe3a01020,0,0xe12fff3c, // write 42 and grow
    0xe1a04000,0xe3e01000,0,0xe12fff3c, // realloc(ptr,SIZE_MAX)
    0xe3500000,0x05940000,0xe8bd8010,116,218,
  ];
  for(const [i,slot] of [[3,17],[8,18],[12,18]])code[i]=0xe59fc000+4*(slot-i-2);
  const report=await probeS60(pack(exe(code,[17,18],'estlib.dll')),await wasm);
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,42);
});

test('ESTLIB longjmp resumes setjmp with callee-saved registers and the original SP',async()=>{
  const cpu=await wasm;
  async function jump(value:number,badSp?:number){
    const code=[
      0xe92d4ff8,0xe24dd028, // push r3-r11,lr and reserve a 40-byte jmp_buf
      0xe3a04004,0xe3a0b00b, // r4 = 4, r11 = 11
      0xe1a0000d,0xe59fc03c,0xe12fff3c, // setjmp(sp)
      0xe3500000,0x1a000007, // nonzero return resumes at 17
      0xe1a0000d,0xe3a01000+value,
      0xe3a04000,0xe3a0b000,0xe24dd008, // clobber both registers and grow the stack
      0xe59fc01c,0xe12fff3c,0xe3a00000, // longjmp(env,value) must not fall through
      0xe3540004,0x035b000b,0x13a00000, // zero the result if either register changed
      0xe28dd028,0xe8bd8ff8,233,196,
    ];
    if(badSp!==undefined){
      code[11]=(badSp<0?0xe24d2000:0xe28d2000)+Math.abs(badSp);
      code[12]=0xe58d2020; // replace the saved SP at env+32
    }
    return probeS60(pack(exe(code,[22,23],'estlib.dll')),cpu);
  }
  for(const value of [0,42]){
    const result=await jump(value);
    assert.equal(result.exitCode,value||1,result.reason);
    assert.deepEqual(result.trace.map(c=>c.ordinal),[233,196]);
  }
  // Below the current stack, unaligned, or beyond the caller's frame.
  for(const offset of [-16,1,84])assert.match((await jump(1,offset)).reason!,/longjmp 栈指针无效/);
});

test('ESTLIB longjmp preserves the Thumb return address saved by setjmp',async()=>{
  const code=[
    0xe28f0001,0xe12fff10, // enter Thumb at word 2
    0xb08ab510,0x4b054668, // push r4,lr and reserve jmp_buf at SP, r3 = setjmp
    0x28004798,0x4668d104, // blx r3 / cmp r0,#0 / bne word 8 / mov r0,sp
    0x4b03212a,0x20004798, // longjmp(sp,42) with a zero fallback on fallthrough
    0xbd10b00a,233,196,
  ];
  const result=await probeS60(pack(exe(code,[9,10],'estlib.dll')),await wasm);
  assert.equal(result.exitCode,42,result.reason);
  assert.equal(result.trace[0].lr&1,1);
});

test('RProcess SecureId and TUid Name use the EXE SID and a ten-character descriptor after Close',async()=>{
  // Reserve storage for RProcess, the copied TUid and the returned TBuf<10>.
  const code=[
    0xe92d4010,0xe24dd028,0xe59f0040,0xe58d0000,
    0xe1a0000d,0,0xe12fff3c,0xe58d0004, // SecureId
    0xe1a0000d,0,0xe12fff3c, // Close
    0xe28d0008,0xe28d1004,0,0xe12fff3c, // TUid::Name
    0xe59d0010,0xe59d1000,0xe1800001,0xe28dd028,0xe8bd8010,
    0xffff8000,1854,120,1600,
  ];
  for(const [pc,slot] of [[5,21],[9,22],[13,23]])code[pc]=0xe59fc000+4*(slot-pc-2);
  for(const [sid,name] of [[0xabcdef01,'[abcdef01]'],[0x123,'[00000123]']] as const){
    const bytes=exe(code,[21,22,23]);
    bytes.writeUInt32LE(sid,128);
    const value=Buffer.from(name,'utf16le');
    for(let i=0;i<5;i++){
      bytes.writeUInt32LE(0xe59d0010+i*4,156+4*15);
      const report=await probeS60(pack(bytes),await wasm);
      assert.equal(report.exitCode,value.readUInt32LE(4*i),report.reason);
    }
  }
});

test('TFindProcess to RHandleBase to Kill exits this E32 only and rejects stale handles',async()=>{
  async function run(close:boolean){
    // Handle, TFindProcess and TFullName live in distinct stack slots.
    const code=[
      0xe92d4010,0xe24ddc06,0xe28d0008,0,0xe12fff3c, // TFindProcess()
      0xe28d1c03,0xe3a02203,0xe5812000,0xe3a02c01,0xe5812004,
      0xe28d0008,0,0xe12fff3c, // Next
      0xe1a0000d,0xe28d1008,0xe3a02000,0,0xe12fff3c, // Open
      0xe1a0000d,0,0xe12fff3c, // Close if requested
      0xe1a0000d,0xe3a0101b,0,0xe12fff3c, // Kill(27)
      0xe3a000ff,0xe28ddc06,0xe8bd8010,
      406,216,119,120,1320,
    ];
    for(const [index,slot] of [[3,28],[11,29],[16,30],[19,31],[23,32]])code[index]=0xe59fc000+4*(slot-index-2);
    if(!close)code[19]=code[20]=0xe1a00000;
    return probeS60(pack(exe(code,[28,29,30,31,32])),await wasm);
  }
  const report=await run(false);
  assert.equal(report.exitCode,27,report.reason);
  assert.deepEqual(report.trace.map(c=>c.ordinal),[406,216,119,1320]);
  assert.match((await run(true)).reason!,/进程句柄无效/);
});

test('RSemaphore shares a case-insensitive guest name until the last alias closes',async()=>{
  const code=[
    0xe92d4010,0xe24dd008, // push r4,lr and reserve two RSemaphore handles
    0xe1a0000d,0,0xe3a02000,0xe3a03000,0,0xe12fff3c, // CreateGlobal("Aa",0)
    0xe28d0004,0,0xe3a02000,0,0xe12fff3c, // OpenGlobal("aA")
    0xe1a0000d,0,0xe12fff3c, // Signal first
    0xe1a0000d,0,0xe12fff3c, // Close first
    0xe28d0004,0,0xe12fff3c, // Wait on alias
    0xe28d0004,0,0xe12fff3c, // Close alias
    0xe1a0000d,0,0xe3a02000,0,0xe12fff3c, // OpenGlobal must now fail
    0xe28dd008,0xe8bd8010,
    2,0x00610041,2,0x00410061,65,63,71,120,69
  ];
  for(const [pc,slot] of [[3,32],[9,34],[26,32]])code[pc]=0xe28f1000+4*(slot-pc-2);
  for(const [pc,slot] of [[6,36],[11,37],[14,38],[17,39],[20,40],[23,39],[28,37]])
    code[pc]=0xe59fc000+4*(slot-pc-2);
  const report=await probeS60(pack(exe(code,[36,37,38,39,40])),await wasm);
  assert.equal(report.exitCode,-1,report.reason);
  assert.deepEqual(report.trace.map(c=>c.ordinal),[65,63,71,120,69,120,63]);
});

test('RThread::Open reads the aligned TThreadId and stacked owner, and invalid handles cannot return the current ID',async()=>{
  async function run(owner:number,high:number,stale=false){
    const code=[
      0xe92d4010,0xe24dd020, // push r4,lr / reserve 32 bytes
      0xe3a00000+owner,0xe58d0000,0xe59f0048,0xe58d0008, // [SP] owner, [SP+8] RThread()
      0xe28d0008,0xe3a010ff,0xe3a02001,0xe3a03000+high, // r1 padding, r2:r3 ID
      0,0xe12fff3c,0xe3500000,0x1a000007, // Open, return on failure
      0xe28d0008,0,0xe12fff3c, // Close before Id for stale-handle test only
      0xe28d0010,0xe28d1008,0,0xe12fff3c,0xe59d0010, // Id returns a TUint64 in memory
      0xe28dd020,0xe8bd8010,0xffff8001,1155,120,1793,
    ];
    if(!stale)code[15]=code[16]=0xe1a00000;
    for(const [i,slot] of [[10,25],[19,27],...(stale?[[15,26]]:[])])code[i]=0xe59fc000+4*(slot-i-2);
    return probeS60(pack(exe(code,[25,26,27])),await wasm);
  }
  assert.equal((await run(0,0)).exitCode,1);
  assert.equal((await run(1,0)).exitCode,1);
  assert.equal((await run(2,0)).exitCode,-6);
  assert.equal((await run(0,1)).exitCode,-1);
  assert.match((await run(0,0,true)).reason!,/线程句柄无效/);
});

test('RThread::SecureId validates its handle and uses the executable SID',async()=>{
  for(const handle of [0xffff8001,0]){
    const bytes=exe([0xe59f0008,0xe58d0000,0xe1a0000d,0xe59ff000,handle,1987],[5]);
    bytes.writeUInt32LE(0x12345678,128);
    const result=await probeS60(pack(bytes),await wasm);
    if(handle)assert.equal(result.exitCode,0x12345678,result.reason);
    else assert.match(result.reason!,/线程句柄无效/);
  }
});

test('RThread::Create(null allocator) shares the parent heap and passes the worker result to Logon',async()=>{
  async function run(allocator=0,owner=0,nested=false){
    const code=[
      0xe92d4010,0xe24dd020, // push r4,lr / reserve 32 bytes
      0xe3a00018,0,0xe12fff3c,0xe58d0004, // allocate 24 bytes, argument at SP+4
      0xe3a00000+allocator,0xe58d0000,0xe3a00000+owner,0xe58d0008,
      0xe28d000c,0xe3a01000,0,0xe3a03a01, // RThread, name, worker, 4 KiB
      0,0xe12fff3c,0xe3500000,0x1a000008, // Create, return on failure
      0xe28d000c,0xe28d1010,0,0xe12fff3c, // Logon
      0xe28d000c,0,0xe12fff3c, // Resume
      0xe59d0010,0xe1a00000,0xe28dd020,0xe8bd8010, // return exit status
      0xe59ff00c, // worker returns User::AllocLen(argument)
      654,1158,1794,1795,660,
    ];
    code[12]=0xe28f2000+4*(29-12-2);
    for(const [i,slot] of [[3,30],[14,31],[20,32],[23,33]])code[i]=0xe59fc000+4*(slot-i-2);
    const slots=[30,31,32,33,34];
    if(nested){
      // The intermediate worker forwards its argument and exit status.
      // Leave the incoming pointer in r0 instead of allocating again.
      const offset=code.length,worker=code.slice();
      worker.fill(0xe1a00000,2,5);
      code[12]=0xe28f2000+4*(offset-12-2);
      code.push(...worker);
      slots.push(...[31,32,33,34].map(i=>i+offset));
    }
    return probeS60(pack(exe(code,slots)),await wasm);
  }
  const report=await run();
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,24);
  assert.deepEqual(report.trace.map(r=>r.ordinal),[654,1158,1794,1795,660]);
  assert.equal((await run(0,1)).exitCode,24);
  assert.equal((await run(0,2)).exitCode,-6);
  assert.equal((await run(1)).exitCode,-5);
  const nested=await run(0,0,true);
  assert.equal(nested.exitCode,24,nested.reason);
  assert.deepEqual(nested.trace.map(r=>r.ordinal),[654,1158,1794,1795,1158,1794,1795,660]);
  assert.equal(nested.memory?.ram.used,report.memory?.ram.used);
  assert.ok(nested.memory!.ram.peak>report.memory!.ram.peak);
});

test('ARM can set a dotted pen via OffscreenGc #16 and read the resulting pixels',async()=>{
  const report=await probeS60(await readSis(dottedPenProbe()),await wasm);
  assert.equal(report.reason,undefined);
  assert.deepEqual(report.trace.filter(r=>r.library==='OffscreenGc').map(r=>r.ordinal),[16,15,17,27]);
  assert.equal(report.exitCode,0);
});

test('per-pixel graphics traps preserve RGB565, cursor wrapping and call accounting',async()=>{
  // Reserve a CFbsBitmap, TRect, TSize, TBitmapUtil and TRgb on the guest stack.
  const code=[0xe92d4010,0xe24dd040];
  const imports:{pc:number;lib:string;n:number}[]=[];
  function call(lib:string,n:number,...args:number[]){
    code.push(...args);
    imports.push({pc:code.length,lib,n});
    code.push(0,0xe12fff3c); // ldr ip,slot / blx ip
  }
  code.push(0xe3a00000,0xe58d0018,0xe58d001c,0xe3a00002,0xe58d0020,0xe3a00001,0xe58d0024); // (0,0,2,1)
  call('euser.dll',1649,0xe28d0018);code.push(0xe58d0028); // Width
  call('euser.dll',1651,0xe28d0018);code.push(0xe58d002c); // Height
  call('fbscli.dll',31,0xe1a0000d);
  call('fbscli.dll',26,0xe1a0000d,0xe28d1028,0xe3a02007); // Create EColor64K
  call('fbscli.dll',56,0xe28d0030,0xe1a0100d);
  call('fbscli.dll',47,0xe28d0030,0xe28d1018); // Begin at (0,0)
  code.push(0xe3a04a01); // r4 = 4096
  const loop=code.length;
  call('gdi.dll',131,0xe3a00000);code.push(0xe58d003c);
  call('gdi.dll',124,0xe28d003c,0xe3a010ff); // SetRed(255)
  call('gdi.dll',288,0xe28d003c);code.push(0xe58d003c); // Color16MA round-trip
  call('gdi.dll',221,0xe28d003c); // Color64K
  call('fbscli.dll',55,0xe1a01000,0xe28d0030); // SetPixel
  call('fbscli.dll',52,0xe28d0030);
  call('fbscli.dll',52,0xe28d0030);
  code.push(0xe2544001); // subs r4,#1
  code.push(0x1a000000|((loop-code.length-2)&0xffffff));
  call('fbscli.dll',136,0xe28d0030); // GetPixel
  code.push(0xe28dd040,0xe8bd8010);
  const slots:Record<string,number[]>={};
  for(const {pc,lib,n} of imports){
    code[pc]=0xe59fc000+4*(code.length-pc-2);
    (slots[lib]??=[]).push(code.length);
    code.push(n);
  }
  const report=await probeS60(pack(exe(code,slots)),await wasm);
  assert.equal(report.exitCode,0xf800,report.reason);
  assert.equal(report.calls,6+4096*7+1);
  assert.deepEqual(report.trace.slice(-8).map(r=>r.ordinal),[131,124,288,221,55,52,52,136]);
});

test('S60 traps are resolved by DLL and ordinal and identify unsupported calls',async()=>{
  const code=[0xe3a00007,0xe59ff004,0,0,641]; // mov r0,#7; ldr pc,slot
  const exit=await probeS60(pack(exe(code,[4],'EUSER.dll')),await wasm);
  assert.equal(exit.exitCode,7);
  const missing=await probeS60(pack(exe(code,[4],'Unknown.dll')),await wasm);
  assert.equal(missing.exitCode,undefined);
  assert.deepEqual(missing.blocked,{library:'unknown.dll',ordinal:641});
  assert.match(missing.reason!,/尚未实现 unknown\.dll #641.*未保存/);
  const conditional=await probeS60(pack(exe([...code.slice(0,4),125],[4],'eikctl.dll')),await wasm);
  assert.match(conditional.reason!,/当前调用条件暂不支持 eikctl\.dll #125/);
});

test('EEikCmdExit is a successful User::Exit only for an Eikon application and retains its raw reason',async()=>{
  const cpu=await wasm;
  for(const reason of [0,0x100,0x101,-1]){
    // Construct CAknAppUi in guest stack storage, then call User::Exit(reason).
    const code=[0xe24dd010,0xe1a0000d,0xe59fc00c,0xe12fff3c,0xe59f0008,0xe59ff008,0,217,reason>>>0,641];
    const report=await probeS60(pack(exe(code,{'avkon.dll':[7],'euser.dll':[9]})),cpu);
    assert.equal(report.userExitReason,reason,report.reason);
    assert.equal(report.exitCode,reason===0x100?0:reason);
  }
  const consoleExit=await probeS60(pack(exe([0xe59f0000,0xe59ff000,0x100,641],[3])),cpu);
  assert.equal(consoleExit.userExitReason,0x100);
  assert.equal(consoleExit.exitCode,0x100);
});

test('pointer-array indexing and HBufC views can repeat past the service budget in one slice',async()=>{
  // One RPointerArray entry points to an empty 16-byte heap buffer. Reuse
  // its TPtr output slot for both widths and return the sum of capacities.
  const code=[
    0xe92d4070,0xe24dd020, // push r4-r6,lr and reserve 32 bytes
    0xe3a00010,0,0xe12fff3c,0xe1a04000,0xe58d400c, // User::AllocZL, slot at SP+12
    0xe3a00001,0xe58d0000,0xe58d0008,0xe28d000c,0xe58d0004, // count, capacity, base
    0xe3a05a06, // mov r5,#24576
    0xe1a0000d,0,0xe12fff3c,0xe2401001, // r1 = Count() - 1
    0xe1a0000d,0,0xe12fff3c,0xe5901000, // r1 = *At(r1)
    0xe28d0010,0,0xe12fff3c,0xe5906004, // r6 = Des().MaxLength() for HBufC8
    0xe1a01004,0xe28d0010,0,0xe12fff3c, // HBufC16::Des()
    0xe2555001,0x1affffed, // subs r5,#1 and branch back to Count
    0xe5900004,0xe0800006,0xe28dd020,0xe8bd8070,
    654,1593,1590,891,1116,
  ];
  const slots=[35,36,37,38,39];
  [3,14,18,22,27].forEach((pc,i)=>code[pc]=0xe59fc000+4*(slots[i]-pc-2));
  const report=await probeS60(pack(exe(code,slots)),await wasm);
  assert.equal(report.exitCode,12+6,report.reason);
  assert.equal(report.calls,1+4*24576);
});

test('native services stop on the exact trap limit and keep the chronological trace across batches',async()=>{
  const loop=[0xe59f4004,0xe12fff34,0xeafffffd,131]; // GDI Color64K loop
  const result=await probeS60(pack(exe(loop,[3],'gdi.dll')),await wasm);
  assert.match(result.reason!,/系统调用超过预算/);
  assert.equal(result.calls,1_200_001);
  assert.equal(result.instructions,2_400_002);
  const n=261;
  const code=[0xe92d4010,0xe59f4000+n*4,...Array(n).fill(0xe12fff34),0xe8bd8010,131];
  const report=await probeS60(pack(exe(code,[n+3],'gdi.dll')),await wasm);
  assert.equal(report.reason,undefined);
  assert.equal(report.calls,n);
  assert.equal(report.trace.length,128);
  report.trace.forEach(({lr,ordinal},i)=>{
    assert.equal(ordinal,131);
    assert.equal(lr,report.trace[0].lr+4*(i<64?i:n-128+i));
  });
});

test('an ordinary service loop still stops at the first call over budget without committing saves',async()=>{
  const code=[0xe59f4004,0xe12fff34,0xeafffffd,622]; // loop over User::CommandLineLength
  const report=await probeS60(pack(exe(code,[3])),await wasm,undefined,{
    async load(){return {version:1,uid,files:[]};},
    async save(){assert.fail('a budget stop must not commit a drive snapshot');},
  });
  assert.match(report.reason!,/系统调用超过预算/);
  assert.equal(report.calls,24001);
  assert.equal(report.exitCode,undefined);
});

test('E32 stops infinite loops and invalid memory operations in isolated CPU instances',async()=>{
  // A branch-only loop has no imports or frame transitions. Reporting
  // progress must not grant a new slice of the startup instruction budget.
  const progress:number[]=[];
  const loop=await probeS60(pack(exe([0xeafffffe])),await wasm,undefined,undefined,undefined,undefined,undefined,
    {onStartupProgress:n=>progress.push(n)});
  assert.match(loop.reason!,/指令超过预算/);
  assert.equal(loop.instructions,12000000);
  assert.ok(progress.length>1&&progress.length<100);
  assert.ok(progress.every((n,i)=>n>(progress[i-1]??0)&&n<=loop.instructions));
  const fault=await probeS60(pack(exe([0xe5900000])),await wasm);
  assert.match(fault.reason!,/非法内存访问/);
  const ok=await probeS60(pack(exe([0xe3a00005,0xe12fff1e])),await wasm);
  assert.equal(ok.exitCode,5);
});

test('S60 refuses absent, ambiguous, unselected or foreign launch targets',async()=>{
  const pkg=pack(exe([0xe12fff1e]));
  const cpu=await wasm;
  await assert.rejects(probeS60({...pkg,files:[]},cpu),/没有可启动/);
  const other={...pkg.files[0],path:'!:\\sys\\bin\\other.exe'};
  await assert.rejects(probeS60({...pkg,files:[...pkg.files,other]},cpu),/请选择/);
  await assert.rejects(probeS60({...pkg,files:[{...other,conditional:true}]},cpu),/没有可启动/);
  await assert.rejects(probeS60(pkg,cpu,'C:\\sys\\bin\\foreign.exe'),/未找到/);
});

test('S60 file API persists a byte between CPU instances and rolls back a faulting process',async()=>{
  let snapshot:SymbianDriveSnapshot|undefined;
  const store={
    async load(sid:number){assert.equal(sid,uid);return snapshot;},
    async save(sid:number,data:SymbianDriveSnapshot){assert.equal(sid,uid);snapshot=structuredClone(data);},
  };
  const launch=async (fail=false)=>probeS60(await readSis(storageProbe(42,fail)),await wasm,undefined,store);
  const fault=await launch(true);
  assert.match(fault.reason!,/非法内存访问/);
  assert.equal(snapshot,undefined);
  const first=await launch();
  assert.deepEqual(first.trace.map(t=>t.ordinal),[68,93,105,97]);
  assert.equal(first.exitCode,0);
  const second=await launch();
  assert.deepEqual(second.trace.map(t=>t.ordinal),[68,93,255]);
  assert.equal(second.exitCode,42);
});

test('DRTAEABI __cxa_vec_new2 calls the ARM allocator, writes an 8-byte cookie and constructs in order',async()=>{
  const code=[
    0xe1a0400e,0xe24dd030, // save lr in r4, reserve 48 bytes
    0xe3a00003,0xe3a01004,0xe3a02008, // 3 elements, 4 bytes each, 8 bytes padding
    0xe3a0c000,0xe58dc000,0xe58dc008,0xe58dc02c, // null dtor/deallocator, zero ctor count
    0xe28f304c,0xe28fc03c,0xe58dc004, // r3 = ctor (30), [sp+4] = alloc (27)
    0xe59fc054,0xe12fff3c, // call slot 35
    0xe59d1028, // requested allocation size
    0xe5102008,0xe1821201, // append one hex digit per value: element size
    0xe5102004,0xe1821201, // element count
    0xe5902000,0xe1821201, // first element
    0xe5902004,0xe1821201, // second element
    0xe5902008,0xe1820201, // third element
    0xe28dd030,0xe12fff14, // restore stack and return
    0xe58d0028,0xe28d0010,0xe12fff1e, // alloc: record size, return sp+16
    0xe59d102c,0xe2811001,0xe58d102c,0xe5801000,0xe12fff1e, // ctor: *this = ++count
    200,
  ];
  const cpu=await wasm;
  const run=()=>probeS60(pack(exe(code,[35],'drtaeabi.dll')),cpu);
  const report=await run();
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,0x1443123); // 20 bytes, cookie {4,3}, values {1,2,3}
  for(const args of [[0xe3a00003,0xe3a01000,0xe3a02008], // zero element size
    [0xe3a00003,0xe3a01004,0xe3a02004], // invalid cookie size
    [0xe3e00000,0xe3a01004,0xe3a02008]]){ // count = UINT32_MAX
    code.splice(2,3,...args);
    assert.match((await run()).reason!,/数组大小无效/);
  }
});

test('ESTLIB wcslen counts 16-bit units up to the first wide NUL',async()=>{
  const code=[0xe28f0000,0xe59ff008, // adr r0,text; ldr pc,slot 5
    0x4e2d0041,0xde42d83d,0x00210000,291]; // "A中🙂\0!"
  const report=await probeS60(pack(exe(code,[5],'estlib.dll')),await wasm);
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,4);
});

test('RVCT switch8 uses the Thumb return address, r3 index and default slot',async()=>{
  const cpu=await wasm;
  for(const [index,value] of [[0,10],[1,11],[2,12],[255,12]]){
    const code=[
      0xe1a0400e,0xe28f0001,0xe12fff10, // r4=lr, enter Thumb at +12
      0x4905_2300+index, // r3=index, r1=[+36]
      0x4788_46c0, // nop, blx r1
      0x06040202, // two indices, offsets 2/4/6 halfwords
      0x4720_200a,0x4720_200b,0x4720_200c,28, // movs r0,#value; bx r4
    ];
    const result=await probeS60(pack(exe(code,[9],'drtrvct2_2.dll')),cpu);
    assert.equal(result.exitCode,value,result.reason);
  }
});

test('RBuf8 and RBuf16 constructors create writable buffers with independent length and capacity',async()=>{
  const cpu=await wasm;
  for(const [ordinal,length] of [[2021,0],[2027,8],[2044,0],[2050,8]]){
    const code=[
      0xe92d4010,0xe24dd010, // push {r4,lr}; sub sp,#16
      0xe1a0000d,0xe59fc034,0xe12fff3c, // RBuf()
      0xe1a0000d,0xe3a01008,0xe59fc028,0xe12fff3c, // Create / CreateMax
      0xe59d4000,0xe59d1004,0xe0844001, // header + capacity
      0xe1a0000d,0xe59fc014,0xe12fff3c, // Close
      0xe1a00004,0xe28dd010,0xe8bd8010,
      ordinal<2034?2030:2053,ordinal,ordinal<2034?2014:2037,
    ];
    const report=await probeS60(pack(exe(code,[18,19,20])),cpu);
    assert.equal(report.exitCode,0x20000008+length,report.reason);
  }
});

test('RBuf copies the shorter prefix, owns it through realloc and leaves it intact on failure',async()=>{
  const cpu=await wasm;
  for(const delta of [0,23])for(const op of [2019,2020,2022,2023]){
    const limited=op===2020||op===2023;
    const code=[
      0xe92d4010,0xe24dd010, // r4,lr and 16 bytes for RBuf
      0xe1a0000d,0,0xe3a02002,0,0xe12fff3c, // Create(source[,2])
      0xe1a0000d,0xe3a01010,0,0xe12fff3c, // ReAllocL(16)
      0xe1a0000d,0xe3a01802,0,0xe12fff3c, // ReAlloc(131072) exceeds heap
      0xe59d4000,0xe59d1004,0xe0844001, // header + preserved capacity
      0xe59d1008,0xe5911000,0xe0844001, // + first word of the copy
      0xe1a0000d,0,0xe12fff3c,0xe1a00004,0xe28dd010,0xe8bd8010,
      op+delta,2026+delta,2025+delta,2014+delta,
      4,0x04030201,0x08070605, // TBufC containing four 8- or 16-bit units
    ];
    const slots=[27,28,29,30];
    code[3]=0xe28f1000+4*(31-3-2);
    [5,9,13,22].forEach((pc,i)=>code[pc]=0xe59fc000+4*(slots[i]-pc-2));
    const report=await probeS60(pack(exe(code,slots)),cpu);
    const word=limited&&!delta?0x0201:0x04030201;
    assert.equal(report.exitCode,0x20000000+(limited?2:4)+16+word,report.reason);
  }
});
