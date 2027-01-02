import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/handset/heap';
import {auditS60,summarizeAudits,type S60Audit} from '../src/core/symbian/coverage';
import {inspectPackages} from '../tools/inspect-symbian';
import {auditCoverage} from '../tools/symbian-coverage';
import {SymbianDrives} from '../src/core/symbian/drives';
import {linkS60,S60_RAM_SIZE} from '../src/core/symbian/linker';
import {services,hasHandler} from '../src/core/symbian/services';
import {exe,sample,uid} from './fixtures/symbian';

const root='C:\\sys\\bin\\',main=root+'main.exe';
function volume(files:Record<string,Buffer>){
  return new SymbianDrives({uid,name:'Test',version:'1',vendor:'Retro',warnings:[],
    files:Object.entries(files).map(([name,bytes],index)=>({index,bytes,operation:1,path:root+name}))});
}

// Infinite loop at entry. Static inspection only needs the slots that follow.
function program(library:string,...ordinals:number[]){
  return exe([0xeafffffe,...ordinals],ordinals.map((_,i)=>i+1),library);
}

function dll(library:string,...ordinals:number[]){
  // First dependency follows the single-page EXE. One export at its entry.
  const bytes=exe([0xeafffffe,RAM_BASE+8192,...ordinals],ordinals.map((_,i)=>i+2),library);
  bytes.writeUInt32LE(0x10000079,0);
  bytes.writeUInt32LE(0x00010002,24);
  bytes.writeUInt32LE(0x1200002b,44);
  bytes.writeUInt32LE(160,88);
  bytes.writeUInt32LE(1,92);
  return bytes;
}

test('only reachable DLLs are bound, including a local DLL with a system service name',async()=>{
  const files={
    'main.exe':program('EUSER{00010001}[f123abcd].DLL',1,1),
    'EuSeR.dll':dll('HAL.dll',1,65535,1),
    'installer.exe':program('setup.dll',42),
    'unused.dll':Buffer.alloc(5),
  };
  const drives=volume(files);
  const report=auditS60(drives,main);
  assert.deepEqual(report,{
    exe:main,bundled:[root+'euser.dll'],linked:1,
    libraries:[{library:'hal.dll',identities:['hal.dll'],known:true,handled:[1],metadata:[],missing:[65535]}],
    totals:{libraries:1,unknownLibraries:0,imports:2,handled:1,metadata:0,missing:1},
  });
  const cpu=await ArmCpu.create(await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url)),S60_RAM_SIZE);
  const link=linkS60(cpu,drives,main);
  assert.equal(report.linked,link.linked);
  assert.deepEqual([...link.modules.keys()],[...report.bundled,main]);
  assert.deepEqual(link.calls.map(c=>[c.library,c.ordinal]),[['hal.dll',1],['hal.dll',65535]]);
  assert.deepEqual(drives.read(main),new Uint8Array(files['main.exe']));
  assert.deepEqual(auditS60(drives,root+'installer.exe').libraries,[
    {library:'setup.dll',identities:['setup.dll'],known:false,handled:[],metadata:[],missing:[42]},
  ]);
});

test('dynamic lookup exposes implemented functions, never traps for missing optional services',()=>{
  const link=linkS60(undefined,volume({'main.exe':program('missing.dll',17)}),main);
  assert.equal(link.library('missing.dll'),undefined);
  assert.equal(link.library('euser.dll',0x11111111),undefined);
  const lookup=link.library('Z:\\sys\\bin\\EUSER.DLL',0x100039e5)!;
  assert.equal(lookup(65535),0);
  assert.equal(lookup(0),0);
  assert.equal(link.calls.length,1);
  const address=lookup(641);
  assert.ok(address);
  assert.equal(lookup(641),address);
  assert.equal(link.calls.length,2);
  assert.equal(link.calls[1].ordinal,641);
});

test('versioned RLibrary probes bind system identities without requiring a static import',()=>{
  const link=linkS60(undefined,volume({'main.exe':program('euser.dll',1310)}),main);
  const name='Z:AKNSKINS.DLL',id=0x10005a26;
  for(const bad of ['C:\\downloads\\aknskins','E:aknskins','../aknskins','Z:\\sys\\bin\\..\\aknskins'])
    assert.equal(link.openLibrary(bad,id),undefined);
  for(const version of [0x90000,0xa0001,0xb0000])
    assert.equal(link.openLibrary(name,id,undefined,version),undefined);
  assert.equal(link.openLibrary(name,id+1),undefined);
  assert.equal(link.openLibrary(name,id,undefined,0xa0000,123),undefined);
  for(const version of [0xa0000,0xfffffffe,0xffffffff]){
    const lookup=link.openLibrary(name,id,undefined,version);
    assert.ok(typeof lookup==='function');
    assert.equal(lookup(65535),0);
    assert.ok(lookup(65));
    assert.equal(lookup(65),link.library('aknskins')!(65));
  }
  assert.equal(link.calls.length,2);
  assert.equal(link.calls[1].identity,'aknskins{000a0000}[10005a26].dll');
});

test('RLibrary loads package DLLs into reserved pages and reuses the mapped module by identity',async()=>{
  const base=RAM_BASE+0x20000;
  const game=dll('engine.dll',1),engine=dll('hal.dll',1);
  game.writeUInt32LE(base,160);
  engine.writeUInt32LE(base+4096,160);
  const files=volume({'main.exe':program('euser.dll',1308),'Game.sgl.DLL':game,'engine.dll':engine});
  const cpu=await ArmCpu.create(await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url)),1024*1024);
  const link=linkS60(cpu,files,main),heap=new Heap(cpu,base,base+8192);
  const space={reserve:(n:number)=>heap.alloc(n),release:(p:number)=>heap.free(p)};
  assert.ok(link.heapEnd<=base);
  cpu.u32(link.heapStart,42);
  assert.equal(link.library('game.sgl.dll'),undefined);
  for(const name of ['C:\\work\\game.sgl.dll','Z:game.sgl','E:\\sys\\bin\\game.sgl','../game.sgl'])
    assert.equal(link.openLibrary(name,uid,space),undefined);
  assert.equal(link.openLibrary('game.sgl.dll',uid+1,space),undefined);
  assert.equal(link.openLibrary('game.sgl.dll',uid,space,0x10003),undefined);
  assert.equal(link.openLibrary('game.sgl.dll',uid,space,0x10002,1),undefined);
  assert.equal(heap.left,8192);
  assert.equal(link.modules.size,1);
  const lookup=link.openLibrary('Game.sgl.dll',uid,space,0x10001);
  assert.ok(typeof lookup==='function');
  assert.equal(lookup(1),base);
  assert.equal(link.openLibrary('game.sgl.dll',uid,space,0x20000),undefined);
  assert.equal(lookup(2),0);
  assert.equal(cpu.u32(base+8),base+4096);
  assert.equal(cpu.u32(link.heapStart),42);
  assert.equal(link.linked,1);
  assert.equal(heap.left,0);
  assert.equal(link.library('engine',uid)!(1),base+4096);
  const again=link.openLibrary('c:\\sys\\bin\\GAME.SGL',0,space);
  assert.ok(typeof again==='function');
  assert.equal(again(1),base);
  assert.equal(link.modules.size,3);
});

test('RLibrary rolls back module allocations, dependencies and traps on a failed optional load',async()=>{
  const base=RAM_BASE+0x20000;
  const wrong=dll('engine.dll',2),engine=dll('hal.dll',1),valid=dll('engine.dll',1);
  wrong.writeUInt32LE(base,160);valid.writeUInt32LE(base,160);
  engine.writeUInt32LE(base+4096,160);
  const files=volume({'main.exe':program('euser.dll',1308),'bad.dll':wrong,'ok.dll':valid,'engine.dll':engine});
  const cpu=await ArmCpu.create(await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url)),1024*1024);
  const link=linkS60(cpu,files,main),heap=new Heap(cpu,base,base+8192);
  const space={reserve:(n:number)=>heap.alloc(n),release:(p:number)=>heap.free(p)};
  assert.equal(link.openLibrary('bad',uid,space),-20);
  assert.equal(link.modules.size,1);
  assert.equal(link.calls.length,1);
  assert.equal(link.library('engine'),undefined);
  assert.equal(heap.left,8192);
  const busy=heap.alloc(8192);
  assert.equal(link.openLibrary('ok',uid,space),-4);
  assert.equal(heap.left,0);
  heap.free(busy);
  assert.equal(typeof link.openLibrary('ok',uid,space),'function');
  assert.equal(link.calls.length,2);
});

test('static resolution enforces identity, export, recursion and virtual memory checks',()=>{
  function audit(imported:string,ordinal=1,dep='hal.dll'){
    return auditS60(volume({'main.exe':program(imported,ordinal),'x.dll':dll(dep,1)}),main);
  }
  assert.throws(()=>audit('x{00010003}.dll'),/身份或版本/);
  assert.throws(()=>audit('x[abcdef12].dll'),/身份或版本/);
  assert.throws(()=>audit('x.dll',2),/缺少导出/);
  assert.throws(()=>audit('x.dll',1,'X.DLL'),/循环 DLL/);
  assert.throws(()=>auditS60(volume({}),main),/未找到/);
  const oversized=exe([0xeafffffe]);
  oversized.writeUInt32LE(S60_RAM_SIZE,68);
  assert.throws(()=>auditS60(volume({'main.exe':oversized}),main),/装载空间/);
});

test('exception data exports are distinct from callable and missing services, unioned by DLL and ordinal',()=>{
  const report=(name:string,...ns:number[])=>auditS60(volume({'main.exe':program(name,...ns)}),main);
  const a=report('DRTAEABI{000a0000}.dll',206,207,180,206,65535);
  const b=report('drtaeabi.dll',135,206,180);
  const c=report('unused.dll',206);
  assert.deepEqual(summarizeAudits([a,b,c]),{
    packages:3,
    libraries:[
      {library:'drtaeabi.dll',identities:['drtaeabi.dll','drtaeabi{000a0000}.dll'],
        known:true,handled:[135,180],metadata:[206,207],missing:[65535]},
      {library:'unused.dll',identities:['unused.dll'],known:false,handled:[],metadata:[],missing:[206]},
    ],
    totals:{libraries:2,unknownLibraries:1,imports:6,handled:2,metadata:2,missing:2},
  });
  assert.deepEqual(a.libraries[0].handled,[180]);
  assert.equal(hasHandler('drtaeabi.dll',180),true);
  assert.equal(hasHandler('drtaeabi.dll',206),false);
  assert.equal(hasHandler('unknown.dll',180),false);
  for(const [library,ordinals] of [
    ['euser.dll',[1871,1881,1884,1900,1901,1910,1950,2001,2002]],['avkon.dll',[3432,3797]],
    ['gdi.dll',[262,274]],['commsdat.dll',[156]],
    ['sdpagent.dll',[15,16]],['sdpdatabase.dll',[161,164]],['remconcoreapi.dll',[140,141,142,143]],
  ] as const){
    assert.deepEqual(report(library,...ordinals).libraries[0].metadata,ordinals);
    for(const n of ordinals)assert.equal(hasHandler(library,n),false);
  }
  assert.equal(report('hal.dll',65535).totals.unknownLibraries,0);
  assert.deepEqual(auditS60(volume({'main.exe':exe([0xeafffffe])}),main).libraries,[]);
});

test('inventories have canonical DLL names and disjoint nonzero ordinal ranges',()=>{
  for(const [name,spec] of Object.entries(services)){
    assert.match(name,/^[a-z0-9_.-]+\.dll$/);
    const seen=new Set<number>();
    for(const part of spec.split(' ')){
      assert.match(part,/^[1-9]\d*(-[1-9]\d*)?$/);
      const [first,last=first]=part.split('-').map(Number);
      assert.ok(first<=last&&last<=65535);
      for(let i=first;i<=last;i++){
        assert.ok(!seen.has(i),name+' #'+i);
        seen.add(i);
      }
    }
  }
  const calls=[53,149,159,220,246,424,548,678,855,928,1088,1106,1179,1420,1679,1807,1956,2064,2104,2129];
  const report=auditS60(volume({'main.exe':program('EUSER.dll',...calls)}),main);
  assert.deepEqual(report.libraries[0].handled,calls);
});

function dependency(name:string,...ns:number[]){
  return auditS60(volume({'main.exe':program(name,...ns)}),main);
}
function combine(...audits:S60Audit[]):S60Audit{
  return {...audits[0],...summarizeAudits(audits)};
}

test('static 90% coverage finds a shared dependency optimum beyond the greedy first choice',()=>{
  // Removing the hub alone frees none of its eight DLLs. Removing both
  // users of the six-DLL bundle wins even though the hub has higher weight.
  const spokes=Array.from({length:8},(_,i)=>dependency('spoke'+i+'.dll',7));
  const bundle=combine(...Array.from({length:6},(_,i)=>dependency('bundle'+i+'.dll',1)));
  const base=combine(dependency('hal.dll',1,65535),dependency('euser.dll',641),
    dependency('drtaeabi.dll',206),dependency('other.dll',1,2));
  const inputs=[undefined,combine(...spokes),...spokes,bundle,bundle,dependency('OTHER.dll',2,3),
    ...Array<S60Audit>(8).fill(base)];
  const coverage=auditCoverage(inputs)!;
  assert.equal(coverage.samples,20);
  assert.equal(coverage.selected,18);
  assert.deepEqual(coverage.failed,[1]);
  assert.deepEqual(coverage.excluded,[11,12]);
  assert.equal(coverage.exact,true);
  assert.deepEqual(coverage.totals,{libraries:11,newLibraries:9,partialLibraries:1,coveredLibraries:1,missing:12});
  assert.deepEqual(coverage.libraries.partial,['hal.dll']);
  assert.deepEqual(coverage.libraries.covered,['euser.dll']);
  assert.deepEqual(coverage.libraries.new,['other.dll',...spokes.map(x=>x.libraries[0].library)]);
});

test('static coverage rounds up sample count and resolves ties by input order',()=>{
  const rows=Array.from({length:11},(_,i)=>dependency('input'+i+'.dll',1));
  assert.equal(auditCoverage([undefined]),null);
  assert.deepEqual(auditCoverage(rows.slice(0,9))!.excluded,[]);
  const coverage=auditCoverage(rows)!;
  assert.equal(coverage.selected,10);
  assert.equal(coverage.exact,true);
  assert.deepEqual(coverage.excluded,[1]);
  assert.ok(!coverage.libraries.new.includes('input0.dll'));
});

test('a large ambiguous coverage search returns a stable feasible estimate within its budget',()=>{
  // Each DLL is shared by neighbours around the ring. No proper subset
  // reaches the fractional bound, which would require an exhaustive search.
  const ring=Array.from({length:100},(_,i)=>dependency('edge'+i+'.dll',1));
  const rows=ring.map((part,i)=>combine(part,ring[(i+1)%ring.length]));
  const result=auditCoverage(rows)!;
  assert.equal(result.exact,false);
  assert.equal(result.selected,90);
  assert.deepEqual(result.excluded,[1,2,3,4,5,6,7,8,9,10]);
  assert.equal(result.totals.libraries,91);
  assert.deepEqual(auditCoverage(rows),result);
});

test('CLI audit reports each package, continues after invalid inputs and deduplicates totals',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'s60-audit-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'first.sis'),other=join(dir,'second.sisx');
  await writeFile(file,sample({app:program('test.dll',1,2)}));
  await writeFile(other,sample({app:program('TEST.DLL',2,3)}));
  const lines:string[]=[],errors:string[]=[];
  const run=(...args:string[])=>inspectPackages(['--audit',...args],s=>lines.push(s),s=>errors.push(s));
  assert.equal(await run('--exe','COUNTER.exe',file),0);
  assert.equal(JSON.parse(lines.pop()!).audit.totals.missing,2);
  assert.equal(await run(file,join(dir,'missing.sis'),other),1);
  const [first,failed,last,summary]=lines.map(line=>JSON.parse(line));
  assert.deepEqual(first.audit.libraries[0].missing,[1,2]);
  assert.match(failed.error,/读取失败/);
  assert.deepEqual(last.audit.libraries[0].missing,[2,3]);
  assert.equal(summary.auditSummary.packages,2);
  assert.equal(summary.auditSummary.failed,1);
  assert.equal(summary.auditSummary.totals.missing,3);
  assert.ok(!('coverage' in summary.auditSummary));
  assert.equal(await run('--coverage',file,join(dir,'missing.sis'),other),1);
  const {coverage}=JSON.parse(lines.pop()!).auditSummary;
  assert.deepEqual(coverage.failed,[2]);
  assert.equal(coverage.samples,2);
  assert.equal(coverage.totals.missing,3);
  assert.equal(await run('--coverage',file),0);
  assert.equal(JSON.parse(lines.pop()!).auditSummary.coverage.selected,1);
  assert.equal(await inspectPackages(['--coverage',file],s=>lines.push(s),s=>errors.push(s)),2);
  assert.equal(await run('--probe',file),2);
  assert.match(errors[0],/用法/);
});
