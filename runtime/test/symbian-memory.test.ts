import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {MemoryMeter} from '../src/core/handset/memory';
import {ProcessHeap,SharedPages} from '../src/core/symbian/process-heap';
import {probeS60} from '../src/core/symbian/process';
import {readSis,S60_MACHINE_UID,S60_MANUFACTURER} from '../src/core/symbian/sis';
import {exe,sample} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const MiB=1024*1024,ram=64*MiB,page=4096;
// A guard page, one page of code, the fixture's 16 KiB stack and the page
// containing the 256-byte startup record cannot be used by a page-aligned chunk.
const reserved=7*page,available=ram-reserved;

test('HAL::Get manufacturer and model are the same as for SIS installation conditions',async()=>{
  const {code,load,call,expect,run}=program();
  for(const [key,value] of [[0,S60_MANUFACTURER],[5,S60_MACHINE_UID],[93,1_000_000],[94,1]]){
    load(0,key);code.push(0xe1a0100d);call(1,'hal.dll');expect(0,'HAL::Get');
    code.push(0xe59d0000);expect(value,'HALData '+key);
  }
  await run(64*1024);
});

test('HAL reports no mouse and refuses writes to virtual device attributes',async()=>{
  const {code,load,call,expect,run}=program();
  for(const key of [52,49,5]){
    load(0,key);load(1,1);call(2,'hal.dll');expect(-5,'HAL::Set');
  }
  for(const [key,value] of [[49,0],[5,S60_MACHINE_UID]]){
    load(0,key);code.push(0xe1a0100d);call(1,'hal.dll');expect(0,'HAL::Get');
    code.push(0xe59d0000);expect(value,'HALData '+key);
  }
  await run(64*1024);
});

// Build a self-checking ARM SIS. The exit code identifies the failed guest
// comparison. All observations go through real import slots and descriptors.
function program(maxFree=available){
  const code=[0xe92d4010,0xe24dd030]; // push {r4,lr} / sub sp,#48
  const literals:{pc:number;word:number;dll?:string}[]=[],checks=['success'];
  function load(reg:number,word:number,dll?:string){
    literals.push({pc:code.length,word:word>>>0,dll});
    code.push(0xe59f0000+4096*reg); // ldr reg, [pc, #offset]
  }
  function call(ordinal:number,dll='euser.dll'){
    load(12,ordinal,dll);code.push(0xe12fff3c); // blx ip
  }
  function expect(value:number,what:string){
    load(3,value);
    const id=checks.length;
    checks.push(what+' expected '+value);
    // cmp r0,r3 / movne r0,#id / addne sp,#48 / popne {r4,pc}
    code.push(0xe1500003,0x13a00000+id,0x128dd030,0x18bd8010);
  }
  function memory(free:number){
    for(const [key,value] of [[15,ram],[16,free]]){
      load(0,key);code.push(0xe28d1024); // result at sp+36
      call(1,'hal.dll');expect(0,'HAL::Get '+key);
      code.push(0xe59d0024);expect(value,'HALData '+key);
    }
    // TBuf8<24> at sp. Poison the payload and the following guard word.
    code.push(0xe3a00203,0xe58d0000,0xe3a00018,0xe58d0004,0xe3e00000);
    for(let offset=8;offset<=32;offset+=4)code.push(0xe58d0000+offset);
    code.push(0xe1a0000d);call(1195);expect(0,'UserHal::MemoryInfo');
    const words=[0x30000018,24,ram,0,maxFree,free,0,0,0xffffffff];
    words.forEach((word,i)=>{
      code.push(0xe59d0000+4*i);expect(word,'TMemoryInfoV1 package word '+i);
    });
  }
  function alloc(size:number){
    load(0,size);call(646); // User::Alloc
  }
  function chunk(size:number,error=0){
    code.push(0xe28d0028); // RChunk at sp+40
    load(1,size);load(2,size);load(3,0);
    call(903);expect(error,'RChunk::CreateLocal '+size);
  }
  async function run(heapMax:number,bss=0){
    code.push(0xe3a00000,0xe28dd030,0xe8bd8010);
    const slots:Record<string,number[]>={};
    for(const {pc,word,dll} of literals){
      code[pc]+=4*(code.length-pc-2);
      if(dll)(slots[dll]??=[]).push(code.length);
      code.push(word);
    }
    assert.ok(code.length*4<=page&&checks.length<=256);
    const app=exe(code,slots);
    app.writeUInt32LE(heapMax,60);
    app.writeUInt32LE(bss,68);
    const report=await probeS60(await readSis(sample({app})),await wasm);
    assert.equal(report.reason,undefined);
    assert.equal(report.exitCode,0,checks[report.exitCode!]);
    return report.memory;
  }
  return {code,load,call,expect,memory,alloc,chunk,run};
}

test('RApaLsSession enumerates registrations only and resolves only local installed programs',async()=>{
  const {code,load,call,expect,run}=program();
  const session=(ordinal:number)=>{
    code.push(0xe1a0000d,0xe1a01004,0xe28d2004); // sp, r4, sp+4
    call(ordinal,'apgrfx.dll');
  };
  load(0,1600);call(651);code.push(0xe1a04000);
  session(28);session(25);expect(0,'Connect');
  // This fixture has an EXE but no *_reg.rsc file.
  session(172);expect(0,'AppCount');code.push(0xe5940000);expect(0,'empty app list');
  session(144);expect(0,'GetAllApps');
  session(148);expect(1,'ENoMoreAppsInList');
  for(const drive of ['C','E']){
    const name=drive+':\\sys\\bin\\Counter.exe';
    const data=Buffer.from(name+'\0','utf16le');
    load(0,name.length);code.push(0xe5840000);
    for(let i=0;i<name.length*2;i+=4){
      load(0,data.readUInt32LE(i));code.push(0xe5840004+i);
    }
    session(173);expect(0,'IsProgram');
    code.push(0xe59d0004);expect(Number(drive==='C'),'matching executable');
  }
  session(323);expect(0,'Close');session(148);expect(-8,'closed session');
  code.push(0xe1a00004);call(644);
  await run(64*1024);
});

test('RLibrary::Load reads TUidType in r3 and module version at sp before Lookup',async()=>{
  const {code,load,call,expect,run}=program();
  // Version, TUidType, inline TBufC16 name, empty path and handle.
  function word(offset:number,value:number){load(0,value);code.push(0xe58d0000+offset);}
  word(4,0x10000079);word(8,0);word(12,0x10005a26);
  word(16,8);word(20,0x006b0061);word(24,0x0073006e);
  word(28,0x0069006b);word(32,0x0073006e); // aknskins
  word(36,0);word(40,0);
  for(const version of [0xa0001,0xa0000]){
    word(0,version);
    code.push(0xe28d0028,0xe28d1010,0xe28d2024,0xe28d3004);
    call(1310);expect(version===0xa0000?0:-1,'RLibrary::Load');
  }
  code.push(0xe28d0028);load(1,65535);call(1838);expect(0,'missing ordinal');
  code.push(0xe28d0028);load(1,87);call(1838);
  code.push(0xe12fff30);expect(0,'AknsUtils::SkinInstance before skin initialization');
  code.push(0xe28d0028);call(120);expect(0,'RLibrary close');
  await run(64*1024);
});

test('CErrorUI ignores cancellation, displays errors without blocking and frees both NewL and NewLC objects',async()=>{
  const {code,load,call,expect,run}=program();
  for(const factory of [57,59]){
    call(factory,'commonui.dll');
    code.push(0xe1a04000);
    for(const error of [0,-3,-18]){
      code.push(0xe1a00004);load(1,error);call(54,'commonui.dll');
      expect(error===-18?1:0,'ShowGlobalErrorNoteL');
    }
    if(factory===57){code.push(0xe1a00004);call(60,'commonui.dll');}
    else call(203);
  }
  assert.equal((await run(64*1024))?.heap.used,0);
});

test('TRawEvent::Set preserves flags and payload, AddEvent accepts only an in-guest redraw',async()=>{
  const {code,load,call,expect,run}=program();
  load(0,0x12345600);code.push(0xe58d0000);
  load(0,0xabcd);code.push(0xe58d0008);
  for(const type of [5,3,4,6]){
    code.push(0xe1a0000d);load(1,type);call(1485);
    code.push(0xe59d0000);expect(0x12345600+type,'event type');
    code.push(0xe59d0008);expect(0xabcd,'event payload');
    code.push(0xe1a0000d);call(1235);expect(type===5?0:-46,'AddEvent');
  }
  await run(64*1024);
});

test('User::LockedInc and LockedDec return the previous 32-bit word even across wraparound',async()=>{
  const {code,load,call,expect,run}=program();
  load(0,0xffffffff);code.push(0xe58d0000);
  for(const [op,old,value] of [[671,-1,0],[671,0,1],[670,1,0],[670,0,-1]]){
    code.push(0xe1a0000d);call(op);expect(old,'old word');
    code.push(0xe59d0000);expect(value,'updated word');
  }
  await run(64*1024);
});

test('User exception registration, masks and explicit delivery call the ARM handler',async()=>{
  const {code,load,call,expect,run}=program();
  call(620);expect(0,'no handler');
  // Skip the handler body. Handler stores TExcType on the caller's stack.
  code.push(0xea000001,0xe58d0000,0xe12fff1e);
  code.push(0xe24f4010,0xe1a00004);load(1,0x20);call(635);expect(0,'install');
  call(620);code.push(0xe0400004);expect(0,'handler address');
  load(0,1);call(629);expect(1,'integer divide');
  load(0,20);call(629);expect(0,'abort masked out');
  load(0,0x21);load(1,1);call(633);
  load(0,1);call(629);expect(0,'integer masked out');
  load(0,20);call(602);expect(0,'raise abort');
  code.push(0xe59d0000);expect(20,'delivered exception');
  load(0,0);load(1,0xffffffff);call(635);
  load(0,20);call(629);expect(0,'handler removed');
  await run(64*1024);
});

test('RAllocator zeroes reused cells and cleans up through the owning heap',async()=>{
  const {code,load,call,expect,run}=program();
  load(0,0);load(1,4096);load(2,4096);load(3,4096);
  code.push(0xe58d0000,0xe58d0004);call(1363);code.push(0xe1a04000);
  function alloc(op:number,n=16){
    code.push(0xe1a00004);load(1,n);call(op);
  }
  alloc(34);code.push(0xe58d0000,0xe3e01000,0xe5801000);
  code.push(0xe1a00004,0xe1a0100d);call(33);
  code.push(0xe59d0000);expect(0,'FreeZ');
  alloc(37);code.push(0xe5901000,0xe58d0000,0xe1a00001);expect(0,'AllocZL');
  alloc(35,8192);expect(0,'AllocZ exhausted');
  alloc(36);call(203);
  code.push(0xe1a00004,0xe28d1004);call(1605);expect(1,'live chunk cells');
  code.push(0xe1a00004,0xe1a0100d);call(33);
  code.push(0xe1a00004);call(32);
  const result=await run(64*1024);
  assert.equal(result?.heap.peak,0);
  assert.equal(result?.ram.used,reserved);
});

test('a local ChunkHeap can be selected, queried and closed without charging guest RAM twice',async()=>{
  const {code,load,call,expect,alloc,run}=program();
  call(665);code.push(0xe1a04000); // main allocator in r4
  load(0,0);load(1,4096);load(2,8192);load(3,4096);
  code.push(0xe58d0000,0xe58d0004);call(1363);code.push(0xe58d000c);
  call(618);code.push(0xe0400004);expect(0,'previous allocator');
  call(665);code.push(0xe59d100c,0xe0400001);expect(0,'selected allocator');
  alloc(32);call(660);expect(32,'private allocation');
  code.push(0xe59d000c,0xe1a0100d);call(1605);expect(1,'active cells');
  code.push(0xe59d0000);expect(32,'allocated bytes');
  code.push(0xe1a00004);call(618);code.push(0xe59d100c,0xe0400001);expect(0,'previous chunk');
  code.push(0xe59d000c);call(32); // RAllocator::Close
  const result=await run(64*1024);
  assert.equal(result?.heap.peak,0);
  assert.equal(result?.ram.peak,reserved+8192);
  assert.equal(result?.ram.used,reserved);
});

test('ScreenInfo and HAL share a single guest RGB565 mapping, release text respects descriptor capacity',async()=>{
  const {code,load,call,expect,run}=program();
  load(0,0x30000000);load(1,24);code.push(0xe58d0000,0xe58d1004,0xe1a0000d);
  call(1211);expect(0,'ScreenInfo');
  const base=RAM_BASE+2*page+64*1024;
  for(const [i,value] of [0x30000018,24,0,0,1,base,240,320].entries()){
    code.push(0xe59d0000+4*i);expect(value,'screen field '+i);
  }
  for(const [key,value] of [[76,16],[77,1],[78,base],[79,32],[80,480]]){
    load(0,key);code.push(0xe1a0100d);call(1,'hal.dll');expect(0,'HAL::Get');
    code.push(0xe59d0000);expect(value,'display attribute '+key);
  }
  load(0,0x30000000);load(1,2);code.push(0xe58d0000,0xe58d1004,0xe1a0000d);
  call(9,'sysutil.dll');expect(-40,'truncated version');
  code.push(0xe59d0000);expect(0x30000002,'version length');
  code.push(0xe59d0008);expect(0x00790053,'Sy');
  const result=await run(64*1024);
  assert.equal(result?.ram.used,reserved+38*page);
  assert.equal(result?.heap.used,0);
});

test('TUidType constructors discard unused arguments and RRegion starts empty',async()=>{
  for(const base of [1346,1350]){
    const {code,call,expect,run}=program();
    for(const count of [1,2,3,0]){
      code.push(0xe1a0000d,0xe3a0100b,0xe3a02016,0xe3a03021);
      call(base+(count+3)%4);
      for(let i=0;i<3;i++){
        code.push(0xe59d0000+4*i);
        expect(i<count?11*(i+1):0,'UID slot '+i);
      }
    }
    code.push(0xe1a0000d);call(base===1346?1146:1152);
    for(const [i,value] of [0,0,0,5,0].entries()){
      code.push(0xe59d0000+4*i);expect(value,'RRegion '+i);
    }
    await run(64*1024);
  }
});

test('User::AllocLC releases a raw cell and scheduler identity is thread-local',async()=>{
  const {code,load,call,expect,run}=program();
  call(427);expect(0,'no scheduler');
  code.push(0xe1a0000d);call(428);
  call(427);code.push(0xe040000d);expect(0,'installed scheduler');
  load(0,0);call(428);call(427);expect(0,'removed scheduler');
  load(0,32);call(653);call(660);expect(32,'length');
  call(203); // PopAndDestroy()
  assert.equal((await run(64*1024))?.heap.used,0);
});

test('EUSER wordmove copies a byte count across overlapping rows in either direction',async()=>{
  const {code,load,call,expect,run}=program();
  for(const [dest,src,size,words] of [
    [4,0,12,[1,1,2,3,5]],
    [0,4,12,[2,3,4,4,5]],
    [0,4,7,[2,2,3,4,5]], // EKA2 release builds move only complete words
    [0,4,0,[1,2,3,4,5]],
  ] as const){
    // Keep a guard word after the four rows. A zero-length move does nothing.
    for(let i=0;i<5;i++){
      load(0,i+1);code.push(0xe58d0000+4*i);
    }
    code.push(0xe28d0000+dest,0xe28d1000+src); // r0=sp+dest, r1=sp+src
    load(2,size);call(1956);
    code.push(0xe040000d);expect(dest,'wordmove return address minus sp');
    words.forEach((word,i)=>{
      code.push(0xe59d0000+4*i);expect(word,'wordmove row '+i);
    });
  }
  await run(64*1024);
});

test('EUSER wordmove retains ARM bounds and the byte-copy budget for unsigned lengths',async()=>{
  // mov r0,sp / add r1,sp,#4 / ldr r2,size / ldr pc,wordmove
  const run=async(size:number)=>{
    const app=exe([0xe1a0000d,0xe28d1004,0xe59f2000,0xe59ff000,size,1956],[5]);
    return probeS60(await readSis(sample({app})),await wasm);
  };
  assert.match((await run(ram)).reason!,/ARM 内存越界/);
  assert.match((await run(0xffffffff)).reason!,/内存操作超过预算/);
});

test('User::ReAlloc preserves data and pinned addresses and accounts only the live cells',async()=>{
  const {code,load,call,expect,alloc,run}=program();
  const resize=(size:number,flags:number,ordinal=656)=>{
    code.push(0xe1a00004); // r0=r4
    load(1,size);load(2,flags);call(ordinal);
  };
  alloc(16);
  code.push(0xe1a04000,0xe3a0102a,0xe5841000); // r4=cell, first word=42
  resize(32,1);
  code.push(0xe0400004);expect(0,'grow in place');
  alloc(16);code.push(0xe58d0000); // block further in-place growth
  resize(64,1);expect(0,'pinned growth rejected');
  code.push(0xe5940000);expect(42,'failed growth preserved original');
  resize(64,0,663);
  code.push(0xe1a04000,0xe5900000);expect(42,'moved bytes');
  resize(5,0);
  code.push(0xe0400004);expect(0,'shrink in place');
  code.push(0xe1a00004);call(660);expect(8,'aligned shrink');
  code.push(0xe59d0000);call(644);
  const result=await run(64*1024);
  assert.equal(result?.heap.used,8);
  assert.equal(result?.heap.peak,112);
});

test('S60 HAL and UserHal track a 40 MiB main heap, its limit and its release',async()=>{
  const heap=40*MiB;
  const {code,load,call,expect,memory,alloc,run}=program();
  memory(available);
  alloc(heap);
  code.push(0xe1a04000); // save allocation in r4
  call(660);expect(heap,'User::AllocLen');
  load(1,heap-4);
  code.push(0xe3a0002a,0xe7840001,0xe7940001); // store/load the last word
  expect(42,'last heap word');
  alloc(8);expect(0,'allocation beyond E32 heap maximum');
  memory(available-heap);
  code.push(0xe1a00004);call(644); // User::Free
  memory(available);
  assert.deepEqual(await run(heap),{
    ram:{capacity:ram,peak:reserved+heap,used:reserved},
    heap:{capacity:heap,peak:heap,used:0},
  });
});

test('S60 chunks can consume all space outside the main heap and return it on Close',async()=>{
  const heap=64*1024,space=available-heap;
  const {code,call,expect,memory,alloc,chunk,run}=program();
  alloc(13); // charged as 16 bytes
  chunk(space+1,-4);
  memory(available-16);
  chunk(space-1);
  code.push(0xe28d0028);call(1703);expect(space,'page-rounded RChunk::Size');
  memory(heap-16);
  code.push(0xe28d0028);call(120); // RHandleBase::Close
  memory(available-16);
  alloc(heap-16);
  memory(space);
  // The two allocators reached their peaks at different points in time.
  assert.deepEqual(await run(heap),{
    ram:{capacity:ram,peak:reserved+space+16,used:reserved+heap},
    heap:{capacity:heap,peak:heap,used:heap},
  });
});

test('a RAM-sized E32 heap lends idle pages to chunks and recovers them on close',async()=>{
  const heap=available+page-256;
  const {code,call,expect,memory,alloc,chunk,run}=program(heap);
  memory(heap);
  chunk(available,-4); // The E32 initial page must stay available to the main thread.
  chunk(page+1);
  code.push(0xe28d0028);call(1702);
  expect(RAM_BASE+available,'page-aligned chunk below stack');
  code.push(0xe1a0000d);call(666);
  expect(heap-2*page,'User::Available after mapping');
  code.push(0xe59d0000);expect(available-2*page,'largest contiguous main cell');
  alloc(8);expect(RAM_BASE+2*page,'main heap starts below chunk');
  memory(heap-2*page-8);
  code.push(0xe28d0028);call(120);
  code.push(0xe1a0000d);call(666);
  expect(heap-8,'User::Available after close');
  code.push(0xe59d0000);expect(heap-8,'coalesced heap');
  memory(heap-8);
  assert.deepEqual(await run(ram),{
    ram:{capacity:ram,peak:ram-heap+2*page+8,used:ram-heap+8},
    heap:{capacity:heap,peak:8,used:8},
  });
});

test('a page loan respects deferred reuse until the caller runs out of other pages',async()=>{
  const cpu=await ArmCpu.create(await wasm,MiB);
  const total=new MemoryMeter(10*page);
  const main=new ProcessHeap(cpu,RAM_BASE,RAM_BASE+10*page,total);
  const chunks=new SharedPages(main,page,total);
  await main.withDeferredReuse(async()=>{
    const high=chunks.alloc(page);
    chunks.free(high);
    const rest=chunks.alloc(8*page);
    assert.equal(rest,RAM_BASE+page);
    assert.equal(chunks.alloc(page),high);
    assert.equal(chunks.alloc(page),0);
    assert.equal(main.left,page);
    chunks.free(rest);
    chunks.free(high);
  });
  assert.equal(main.largestFreeBlock,10*page);
  assert.equal(total.snapshot().used,0);
});

test('a disconnected chunk can grow, shrink and give all pages back to a RAM-sized heap',async()=>{
  const heap=available+page-256;
  const {code,load,call,expect,run}=program(heap);
  load(0,0);code.push(0xe58d0000,0xe58d0028,0xe28d0028);
  load(1,0);load(2,0);load(3,4*page);
  call(908);expect(0,'CreateDisconnectedLocal');
  const base=RAM_BASE+2*page+available-4*page;
  for(const [op,pages] of [[1706,4],[1709,1],[1706,4]]){
    code.push(0xe28d0028);load(1,3*page);load(2,1);call(op);expect(0,'update fourth page');
    code.push(0xe28d0028);call(1702);expect(base,'stable base');
    code.push(0xe1a0000d);call(666);expect(heap-pages*page,'available');
  }
  code.push(0xe28d0028);call(120);
  code.push(0xe1a0000d);call(666);expect(heap,'all pages released');
  const result=await run(ram);
  assert.deepEqual(result?.ram,{capacity:ram,peak:ram-heap+4*page,used:ram-heap});
});

test('an E32 image with 33 MiB of BSS starts and cannot reserve the stack as heap',async()=>{
  const bss=33*MiB,occupied=2*page+bss+16384+256,heap=ram-occupied;
  const {code,load,expect,memory,alloc,chunk,run}=program(heap);
  load(1,RAM_BASE+2*page+bss-4);
  code.push(0xe5910000);expect(0,'last BSS word');
  memory(heap);
  alloc(heap);
  chunk(page,-4); // A fully allocated heap cannot lend a page to a chunk.
  alloc(8);expect(0,'allocation beyond the stack boundary');
  memory(0);
  assert.deepEqual(await run(80*MiB,bss),{
    ram:{capacity:ram,peak:ram,used:ram},
    heap:{capacity:heap,peak:heap,used:heap},
  });
});

test('HAL device overloads share the primary LCD and reject writes and other screens',async()=>{
  const {code,load,call,expect,run}=program();
  for(const [key,value] of [[31,240],[32,320],[76,16],[78,RAM_BASE+2*page+64*1024],[80,480]]){
    load(0,0);load(1,key);code.push(0xe1a0200d);
    call(4,'hal.dll');expect(0,'HAL::Get device');
    code.push(0xe59d0000);expect(value,'display '+key);
  }
  load(0,1);load(1,31);code.push(0xe1a0200d);
  call(4,'hal.dll');expect(-5,'extra screen');
  code.push(0xe59d0000);expect(480,'unchanged output');
  load(0,0);load(1,31);load(2,320);call(5,'hal.dll');expect(-5,'device set');
  await run(64*1024);
});
