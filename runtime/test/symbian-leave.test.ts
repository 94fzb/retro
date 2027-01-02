import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import type {LoadedE32} from '../src/core/symbian/e32-loader';
import type {S60Link} from '../src/core/symbian/linker';
import {findLeaveHandler} from '../src/core/symbian/unwind';
import {dynamicCast} from '../src/core/symbian/rtti';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const base=RAM_BASE+0x1000, codeSize=0x1000, start=RAM_BASE+0x8000, top=start+0x1000, sp=start+0x100;
const descriptor=base+0x40, index=base+0x600, middle=base+0x700, handler=base+0x800;
const leaf=base+0x100, caller=base+0x200, outer=base+0x300, pad=outer+0x80;
const leaveType=TRAP_BASE+4, catchAll=0xffffffff;
const prel31=(place:number,target:number)=>(target-place)&0x7fffffff;
const registers=(cpu:ArmCpu)=>Uint32Array.from({length:17},(_,i)=>cpu.reg(i));

// Synthetic E32 image with a relocated TExceptionDescriptor and ARM EHABI
// compact entries. No code is executed. All PREL31 references are relative to
// their own word, including backwards references to code and landing pads.
async function fixture() {
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const image:LoadedE32['image'] & {exceptionDescriptor?:number}={
    kind:'exe',uid1:0x1000007a,uid2:0x100039ce,uid3:0xe0000001,sid:0xe0000001,
    vendorId:0,moduleVersion:0x10000,flags:0x1200002a,cpu:'ARMv5',abi:'EABI',compression:'none',
    entryPoint:0x20,codeBase:0x8000,dataBase:0x400000,codeOffset:156,codeSize,dataOffset:0,
    dataSize:0,bssSize:0,stackSize:top-start,heapMin:4096,heapMax:65536,importFormat:'elf',
    imports:[],exceptionDescriptor:(descriptor-base)|1,
  };
  const loaded:LoadedE32={image,entry:base+image.entryPoint,code:cpu.read(base,codeSize),
    data:new Uint8Array(),exports:[]};
  const link:Pick<S60Link,'modules'|'calls'>={
    modules:new Map([['C:\\sys\\bin\\example.exe',loaded]]),
    calls:[
      {library:'euser.dll',identity:'euser.dll',ordinal:206},
      {library:'drtaeabi.dll',identity:'drtaeabi{000a0000}.dll',ordinal:206},
      {library:'drtaeabi.dll',identity:'drtaeabi{000a0000}.dll',ordinal:207},
      {library:'drtaeabi.dll',identity:'drtaeabi{000a0000}.dll',ordinal:123},
    ],
  };
  function words(ptr:number,...values:number[]) {
    values.forEach((value,i)=>cpu.u32(ptr+i*4,value));
  }
  function catchEntry(pr:0|1|2,type:number,landing:number) {
    // PR0 has three inline instruction bytes. PR1 below has one continuation
    // word. PR2 uses 32-bit scope members instead of two little-endian halves.
    const ops=pr===0 ? [0x80a8b0b0] : pr===1 ? [0x810100a8,0xb0b0b0b0] : [0x8200a8b0];
    const scope=pr===2 ? [0x41,0x10] : [0x00100041]; // catch [outer+16,outer+80)
    const target=handler+4*(ops.length+scope.length);
    const reference=type===catchAll ? 0 : 0x80000000;
    words(handler,...ops,...scope,reference|prel31(target,landing),type,0);
    image.imports=type===leaveType ?
      [{name:'drtaeabi{000a0000}.dll',ordinals:[206],offsets:[target+4-base]}] : [];
    return target;
  }

  words(descriptor,index,index+32,base|1,base+codeSize);
  words(index,
    prel31(index,leaf),0x8001a8b0, // PR0: vsp += 8, pop {r4,lr}, finish
    prel31(index+8,caller),prel31(index+12,middle),
    prel31(index+16,outer),prel31(index+20,handler),
    prel31(index+24,base+0x400),1); // EXIDX_CANTUNWIND sentinel
  // PR1: vsp += 4, pop {r5,r11,pc}. The register mask spans two words.
  words(middle,0x81010088,0x82b0b0b0,0);
  catchEntry(2,leaveType,pad);
  words(sp,0,0,0x44444444,caller+0x35,0,0x55555555,0xbbbbbbbb,outer+0x34);
  cpu.reg(4,4);cpu.reg(5,5);cpu.reg(6,6);cpu.reg(11,11);
  cpu.reg(13,sp);cpu.reg(14,leaf+0x34);cpu.branch(TRAP_BASE+12);

  function find() {
    const before=registers(cpu);
    const stack=cpu.read(start,top-start).slice(),code=loaded.code.slice();
    try { return findLeaveHandler(cpu,link,start,top); }
    finally {
      assert.deepEqual(registers(cpu),before);
      assert.deepEqual(cpu.read(start,top-start),stack);
      assert.deepEqual(loaded.code,code);
    }
  }
  // Unsupported frames may signal a diagnostic error or report no handler.
  // A failed immutability assertion must never be mistaken for a diagnostic.
  function noHandler(reason:string) {
    let found;
    try { found=find(); }
    catch (error) {
      if (!(error instanceof Error) || error instanceof assert.AssertionError) throw error;
    }
    assert.equal(found,undefined,reason);
  }
  return {cpu,image,words,catchEntry,find,noHandler,link};
}

test('EABI dynamic_cast follows a public virtual base and verifies both offset-to-top words',async()=>{
  const {cpu,words,link}=await fixture();
  const object=start+2048,root=base+0x820,child=root+32,unrelated=root+64;
  const primary=root+128,secondary=primary+64;
  const vt=(ordinal:number)=>TRAP_BASE+8+4*(link.calls.push({library:'drtaeabi.dll',identity:'drtaeabi.dll',ordinal})-1);
  const baseType=vt(123),vmi=vt(128),single=vt(127);
  cpu.write(root+256,Buffer.from('1A\0'+'1B\0'+'1C\0'));
  words(root,baseType,root+256);
  words(child,vmi,root+259,0,1,root,(-12<<8)|3);
  words(unrelated,baseType,root+262);
  words(primary-12,16,0,child,handler);
  words(secondary-8,-16,child,handler);
  words(object,primary,0,0,0,secondary);
  const cast=(to=child)=>dynamicCast(cpu,link,object+16,root,to);
  assert.equal(cast(),object);
  assert.equal(cast(unrelated),0);
  assert.equal(dynamicCast(cpu,link,0,root,child),0);
  assert.equal(dynamicCast(cpu,link,object+16,unrelated,child),undefined);
  for(const [where,bad] of [[secondary-8,-12],[primary-4,root],[primary-12,32],
    [child+20,(-12<<8)|1],[child+20,(-4<<8)|3],[child+12,0xffffffff],[root,TRAP_BASE+8],
    [root+4,object],[child+16,child],[object,0]]){
    const saved=cpu.u32(where);cpu.u32(where,bad);
    assert.equal(cast(),undefined);
    cpu.u32(where,saved);
  }
  words(child,single,root+259,root);
  assert.equal(dynamicCast(cpu,link,object,root,child),object);
  words(child+8,child);
  assert.equal(dynamicCast(cpu,link,object,root,child),undefined);
});

test('EABI dynamic_cast recognizes imported CBase type_info without dereferencing a trap',async()=>{
  const {cpu,words,link}=await fixture();
  const symbol=(library:string,ordinal:number)=>
    TRAP_BASE+4*(link.calls.push({library,identity:library,ordinal})-1);
  const cbase=symbol('euser.dll',2132),single=symbol('drtaeabi.dll',127)+8;
  const object=start+2048,item=base+0x820,child=item+32,table=item+128;
  cpu.write(item+256,Buffer.from('4Item\0'+'5Child\0'));
  words(item,single,item+256,cbase);
  words(child,single,item+262,item);
  words(table-8,0,child,handler);
  words(object,table);
  const cast=()=>dynamicCast(cpu,link,object,item,child);
  assert.equal(cast(),object);
  assert.equal(dynamicCast(cpu,link,object,cbase,child),object);
  assert.equal(dynamicCast(cpu,link,object,item,cbase),object);
  for(const invalid of [symbol('other.dll',2132),symbol('euser.dll',2129),cbase+1,TRAP_BASE+65536]){
    words(item+8,invalid);
    assert.equal(cast(),undefined);
  }
});

test('EABI dynamic_cast walks a wide public interface table, including the last offset-to-top check',async()=>{
  const {cpu,words,link}=await fixture();
  const vt=(ordinal:number)=>TRAP_BASE+8+4*(link.calls.push({library:'drtaeabi.dll',identity:'drtaeabi.dll',ordinal})-1);
  const vmi=vt(128),leaf=vt(123),object=start+2048,type=base+0x80,count=94;
  words(type,vmi,base+0x710,0,count);
  cpu.write(base+0x710,Buffer.from('5Group\0'));
  const info=base+0x400,table=base+0x800;
  for(let i=0;i<count;i++){
    const offset=i*4,name=base+0xd00+6*i;
    cpu.write(name,Buffer.from('3B'+String(i).padStart(2,'0')+'\0'));
    words(type+16+8*i,info+8*i,(offset<<8)|2);
    words(info+8*i,leaf,name);
    words(table+i*12,-offset,type,handler);
    words(object+offset,table+i*12+8);
  }
  const last=count-1;
  const cast=()=>dynamicCast(cpu,link,object+last*4,info+last*8,info+8);
  assert.equal(cast(),object+4);
  words(table+last*12,0);
  assert.equal(cast(),undefined);
});

test('Leave unwinds ARM and Thumb frames into a PR2 XLeaveException reference catch',async()=>{
  const {find}=await fixture();
  const result=find();
  assert.ok(result);
  assert.equal(result.landing,pad);
  assert.ok(result.registers instanceof Uint32Array);
  assert.equal(result.registers[13],sp+32);
  assert.equal(result.registers[4],0x44444444);
  assert.equal(result.registers[5],0x55555555);
  assert.equal(result.registers[11],0xbbbbbbbb);
  assert.equal(result.registers[6],6);
});

test('GCCE can place its exception tables beyond the covered text region but not its landing pads',async()=>{
  const {words,find,noHandler,catchEntry}=await fixture();
  words(descriptor+12,base+0x500);
  assert.equal(find()?.landing,pad);
  catchEntry(2,leaveType,base+0x530);
  noHandler('landing in the metadata area');
  words(descriptor+12,index+4);
  noHandler('partial index overlap');
});

test('GCCE generic LSDA accepts imported and local XLeaveException RTTI and returns the selector',async()=>{
  const {cpu,words,find,noHandler}=await fixture();
  const lsda=handler+8,rtti=base+0x900,name=rtti+8;
  cpu.reg(14,outer+0x34);
  words(handler,prel31(handler,leaf),0x00a8b0b0);
  // Omitted LPStart, absolute RTTI at +16. A single five-byte call site
  // covers [outer+16,outer+80) and lands at outer+128 via action #1.
  words(lsda,0x011100ff,0x80401005,0x00010101,0,leaveType);
  words(rtti,TRAP_BASE+12+8,name);
  cpu.read(name,18).set(new TextEncoder().encode('15XLeaveException\0'));
  for(const type of [0,leaveType,rtti]){
    words(lsda+16,type);
    const found=find();
    assert.equal(found?.landing,pad);
    assert.equal(found?.registers[1],1);
  }
  words(name,0);
  noHandler('unrelated local class');
  words(lsda+8,0x7f010101);
  noHandler('cyclic action');
  words(lsda+16,leaveType);
  words(lsda+8,0x0001017f);
  noHandler('matching handler outside text');
  words(lsda+8,0x00010101);
  words(lsda+4,0x80808005,0x80808080);
  noHandler('overlong ULEB');
});

test('PR0 and PR1 short catch scopes preserve Thumb landing bit and the matching frame',async()=>{
  for (const pr of [0,1] as const) {
    const {cpu,catchEntry,find}=await fixture();
    cpu.reg(14,outer+0x35);
    catchEntry(pr,pr===0 ? catchAll : leaveType,pad+1);
    const result=find();
    assert.ok(result);
    assert.equal(result.landing,pad+1);
    assert.equal(result.registers[13],sp);
    assert.equal(result.registers[4],4);
  }
});

test('Leave ignores unrelated RTTI, out-of-scope and absent handlers',async()=>{
  const {cpu,catchEntry,noHandler,image,words}=await fixture();
  cpu.reg(14,outer+0x34);
  words(sp,0,base+0x410);
  for (const type of [TRAP_BASE,TRAP_BASE+8,0xfffffffe]) {
    catchEntry(0,type,pad);
    noHandler('mismatched or terminating catch '+type);
  }
  catchEntry(0,catchAll,pad);
  cpu.reg(14,outer+0x70);
  noHandler('return address outside scope');
  cpu.reg(14,base+0x410);
  noHandler('EXIDX_CANTUNWIND');
  cpu.reg(14,outer+0x34);
  image.exceptionDescriptor=descriptor-base;
  noHandler('missing descriptor flag');
  delete image.exceptionDescriptor;
  noHandler('no descriptor');
});

test('Leave rejects invalid tables, escaping stack restores, unsupported frames and cycles',async()=>{
  const malformed:[string,(f:Awaited<ReturnType<typeof fixture>>)=>void][]=[
    ['truncated exception descriptor',({image})=>{image.exceptionDescriptor=(codeSize-8)|1;}],
    ['index extends into unmapped code',({words})=>words(descriptor,index,base+codeSize+8)],
    ['truncated exception record',({words})=>words(index+20,prel31(index+20,base+codeSize-4))],
    ['out-of-image handler',({catchEntry})=>catchEntry(2,catchAll,top)],
    ['vsp below stack',({cpu})=>cpu.reg(13,start-8)],
    ['pop beyond stack',({cpu})=>cpu.reg(13,top-8)],
    ['unsupported compact format',({words})=>words(handler,0x8300a8b0)],
    ['refuse to unwind',({words})=>words(index+4,0x808000b0)],
    ['finish with unchanged LR and SP',({words})=>words(index+4,0x80b0b0b0)],
    ['unimplemented cleanup landing',({words})=>words(handler,0x80a8b0b0,0x00100040,prel31(handler+8,pad),0)],
  ];
  for (const [reason,damage] of malformed) {
    const f=await fixture();
    damage(f);
    const range=f.cpu.range.bind(f.cpu);
    let reads=0;
    f.cpu.range=(ptr,n=1)=>{
      assert.ok(++reads<8192,'unbounded lookup: '+reason);
      assert.ok((ptr>=base && ptr+n<=base+codeSize) || (ptr>=start && ptr+n<=top),
        'read outside the mapped image or stack: '+reason);
      return range(ptr,n);
    };
    f.noHandler(reason);
  }
});
