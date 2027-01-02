import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {probeS60} from '../src/core/symbian/process';
import {exe,target,uid,word} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

// Original ARM/Thumb guest. Unlike a frame-lookup fixture this goes through
// E32 relocation, import binding, the WASM CPU and the process's Leave path.
// Positions in the code array below are word indices, including PREL31 sites.
function guest({service=649,rtti=206,mark=true,badLanding=false,doubleCatch=false}={}){
  const leaf=48,callbacks=52,imports=68,descriptor=76,extab=80,index=88;
  const code:number[]=[];
  const prel=(at:number,to:number)=>(4*(to-at))&0x7fffffff;
  function call(slot:number){
    code.push(0xe59fc000+4*(imports+slot-code.length-2),0xe12fff3c); // ldr ip; blx ip
  }
  function trap(){
    if(mark)call(0);
    else code.push(0xe1a00000,0xe1a00000); // no TRAP level
  }
  function push(digit:number){
    const callback=callbacks+5*(digit-1);
    code.push(0xe28f0000+4*(callback-code.length-2),0xe1a0100d); // adr r0,callback; mov r1,sp
    call(1); // CleanupStack::PushL(TCleanupItem)
  }
  code.push(0xe92d4070,0xe24dd008, // push {r4-r6,lr}; sub sp,#8
    0xe3a04009,0xe3a00000,0xe58d0000); // r4=9; [sp]=0
  trap();push(1);
  trap();push(2);push(3);
  code.push(0xe28f3001+4*(leaf-code.length-2),0xe12fff33); // adr r3,leaf+1; blx r3
  const returnSite=code.length;
  code.push(0xe3a000ff,0xe28dd008,0xe8bd8070); // normal return (no Leave)
  const landing=code.length;
  // Before entering the catch, both inner callbacks must have run and the
  // outer cleanup must still be pending. Return 255 on an order violation.
  code.push(0xe59d6000,0xe3560032,0x1a000000+((returnSite-landing-4)&0xffffff));
  call(6); // __cxa_begin_catch
  call(doubleCatch?6:3); // XLeaveException::GetReason
  code.push(0xe1a05000); // mov r5,r0
  call(7); // __cxa_end_catch
  call(4); // PopAndDestroy the outer item, which the inner TRAP must preserve
  code.push(0xe3a00000);call(5); // UnMarkCleanupStack
  code.push(0xe59d0000,0xe1800604,0xe1800805, // [sp] | r4<<12 | r5<<16
    0xe28dd008,0xe8bd8070); // restore stack and return
  assert.ok(code.length<=leaf);
  while(code.length<leaf)code.push(0);

  // Thumb leaf saves r4 and LR, changes r4, then calls the selected service.
  code.push(0x2466b510,service===586?0x46c02000:0x43c02006, // null or -7
    0x47984b00+imports+2-(leaf+3),0x46c0bd10); // ldr r3; blx r3; pop {r4,pc}
  assert.equal(code.length,callbacks);
  // Each ARM cleanup appends its digit to the shared word at its argument.
  for(const digit of [1,2,3])code.push(0xe5901000,0xe1a01201,0xe3811000+digit,0xe5801000,0xe12fff1e);
  while(code.length<imports)code.push(0);
  code.push(2060,207,service,2082,203,2061,180,183);
  assert.equal(code.length,descriptor);

  const preferred=0x8000,end=index+6;
  code.push(preferred+4*index,preferred+4*end,preferred+1,preferred+4*end);
  // PR0: pop the entry frame only if the type does not match. The protected
  // interval begins exactly at the saved return address, not at LR-2.
  code.push(0x8001aab0,(returnSite*4<<16)|5,
    0x80000000+prel(extab+2,badLanding?end:landing),rtti,0,0,0,0);
  assert.equal(code.length,index);
  code.push(prel(index,0),prel(index+1,extab),
    prel(index+2,leaf),0x80a8b0b0, // Thumb leaf pop {r4,lr}
    prel(index+4,callbacks),1); // EXIDX_CANTUNWIND

  const image=exe(code);
  const names=Buffer.from('euser.dll\0drtaeabi.dll\0');
  const u=[0,1,2,3,4,5].map(i=>4*(imports+i));
  const cpp=[4*(imports+6),4*(imports+7),4*(extab+3)];
  const namesAt=20+4*(u.length+cpp.length);
  const block=Buffer.concat([...[
    namesAt+names.length,namesAt,u.length,...u,namesAt+10,cpp.length,...cpp,
  ].map(word),names]);
  // Relocate all four absolute TExceptionDescriptor fields as code addresses.
  const reloc=Buffer.alloc(24);
  reloc.writeUInt32LE(16,0);reloc.writeUInt32LE(4,4);reloc.writeUInt32LE(16,12);
  for(let i=0;i<4;i++)reloc.writeUInt16LE(0x1000+4*(descriptor+i),16+2*i);
  image.writeUInt32LE(2,84);
  image.writeUInt32LE(image.length+reloc.length,108);
  image.writeUInt32LE(image.length,112);
  image.writeUInt32LE(4*descriptor+1,144);
  return Buffer.concat([image,reloc,block]);
}

async function launch(options:Parameters<typeof guest>[0]={}){
  return probeS60({uid,name:'EHABI',vendor:'Retro',version:'1',warnings:[],
    files:[{path:target,index:0,operation:1,bytes:guest(options)}]},await wasm);
}

test('Thumb Leave reaches the ARM catch, restores r4 and runs only inner callbacks in LIFO order',async()=>{
  const report=await launch();
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,(-7<<16)|0x9321);
  assert.deepEqual(report.trace.map(t=>t.ordinal),[2060,207,2060,207,207,649,180,2082,183,203,2061]);
});

test('LeaveIfError, LeaveIfNull and LeaveNoMemory propagate their exact reasons through GetReason',async()=>{
  for(const [service,reason] of [[593,-7],[586,-4],[599,-4]]){
    const report=await launch({service});
    assert.equal(report.exitCode,(reason<<16)|0x9321,report.reason);
  }
});

test('missing TRAP, unrelated RTTI and non-Leave failures never enter the guest catch',async()=>{
  for(const options of [{mark:false},{rtti:207},{service:669},{badLanding:true}]){
    const report=await launch(options);
    assert.equal(report.exitCode,undefined);
    assert.match(report.reason!,options.service===669?/Invariant/:options.badLanding?/异常入口越界/:/User::Leave -7/);
    assert.equal(report.trace.some(t=>t.ordinal===180),false);
  }
});

test('a caught exception cannot be passed to __cxa_begin_catch twice',async()=>{
  const report=await launch({doubleCatch:true});
  assert.equal(report.exitCode,undefined);
  assert.deepEqual(report.blocked,{library:'drtaeabi.dll',ordinal:180});
  assert.deepEqual(report.trace.slice(-2).map(t=>t.ordinal),[180,180]);
});
