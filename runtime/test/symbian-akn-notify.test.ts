import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {AknNotify} from '../src/core/symbian/akn-notify';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SystemPanel} from '../src/core/symbian/system-panel';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const a=RAM_BASE+0x100,b=a+0x100,status=b+0x100,sp=status+0x80;
const pending=0x80000001;

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const des=new Descriptors(cpu),panel=new SystemPanel();
  let heap=sp+128;
  const frees:number[]=[],cleanup:number[]=[];
  const notify=new AknNotify(cpu,des,panel,()=>10,size=>{
    const p=heap;heap+=size;return p;
  },p=>frees.push(p),(_lib,slot)=>0xf0000000+slot,p=>cleanup.push(p),
  code=>{throw Error('Leave '+code);},id=>{
    if(id===0x08cc0012)return [{id:-2,position:0},{id:0,position:2}];
    if(id===0x08cc0014)return [{id:-2,position:0},{id:-1,position:2}];
    if(id===0x08cc001d)return [{id:3001,position:2}];
    if(id===0x08cc0024)return [{id:3005,position:0},{id:3006,position:2}];
  });
  cpu.reg(13,sp);
  des.initBuf16(a,64);des.write16(a,'标题');
  des.initBuf16(b,64);des.write16(b,'内容');
  cpu.u32(status+4,1);
  function call(n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.u32(sp,args[4]??0);
    return notify.call(n);
  }
  return {cpu,panel,notify,frees,cleanup,call};
}

test('AknNotify NewLC registers cleanup and CBase virtual destruction; notices dismiss only by matching ID',async()=>{
  const {cpu,panel,call,cleanup,frees}=await setup();
  const a1=call(9)!,a2=call(8)!;
  assert.deepEqual(cleanup,[a1]);
  assert.equal(cpu.u32(cpu.u32(a1)+4),0xf000000d);
  const first=call(11,a1,1,b)!,second=call(11,a2,2,b)!;
  assert.notEqual(first,second);
  assert.equal(panel.noticeVisible(200000),true);
  call(2,a1,first);assert(panel.noticeVisible(200000));
  call(2,a1,second);assert(!panel.noticeVisible(200000));
  const third=call(11,a1,3,b)!;
  panel.infoPrint('Different owner',11);
  call(2,a1,third);assert(panel.noticeVisible(200000));
  assert.throws(()=>call(11,a1,12,b),/Leave -6/);
  call(13,a1);call(14,a2);
  assert.deepEqual(frees,[a1]);
  assert.equal(call(11,a1,1,b),undefined);
});

test('AknGlobalMsgQuery preserves active flags, waits for keydown, and accepts the current CBA',async()=>{
  const {cpu,panel,notify,call}=await setup();
  const msg=call(74)!;
  assert.equal(call(70,msg,status,b,0,a),0);
  assert(panel.active);
  assert(notify.waiting(status));assert(notify.waiting(status+8,status));
  assert.equal(cpu.u32(status),pending);
  assert.equal(cpu.u32(status+4),3);
  panel.input([{key:'Enter',down:false},{key:'ArrowDown',down:true}]);
  assert.equal(cpu.u32(status),pending);
  assert.throws(()=>call(70,msg,status,b,0,a),/Leave -14/);
  panel.input([{key:'Enter',down:true}]);
  assert.equal(cpu.u32(status)|0,-2);
  assert.equal(cpu.u32(status+4),1);
  assert(!panel.active);assert(!notify.waiting(status));
  call(70,msg,status,b,0,a);
  call(73,msg,0x08cc001d);
  panel.input([{key:'Enter',down:true}]);assert.equal(cpu.u32(status),pending);
  panel.input([{key:'SoftRight',down:true}]);assert.equal(cpu.u32(status),3001);
  call(70,msg,status,b,0,a);call(71,msg);
  assert.equal(cpu.u32(status)|0,-1);
  assert(!panel.active);
});

test('AknGlobalConfirmationQuery never auto-accepts prompts; replacement, cancellation and destruction complete once',async()=>{
  const {cpu,panel,call}=await setup();
  const query=call(119)!,msg=call(75)!;
  call(116,query,status,b);
  call(70,msg,status+8,b,0,a);
  assert.equal(cpu.u32(status+8)|0,-14);
  assert.equal(cpu.u32(status),pending);
  panel.input([{key:'SoftRight',down:true}]);assert.equal(cpu.u32(status),3006);
  call(116,query,status,b);panel.input([{key:'SoftLeft',down:true}]);assert.equal(cpu.u32(status),3005);
  call(116,query,status,b);call(118,query,0x08cc0014);call(117,query);
  assert.equal(cpu.u32(status)|0,-1);
  call(116,query,status,b,0x12345678);
  assert.equal(cpu.u32(status)|0,-6);assert(!panel.active);
  call(116,query,status,b);panel.alert('第一行','第二行');
  assert.equal(cpu.u32(status)|0,-1);assert(panel.active);
  panel.input([{key:'Enter',down:true}]);assert(!panel.active);
  call(116,query,status,b);call(121,query);assert(!panel.active);
  cpu.u32(status,42);panel.input([{key:'Enter',down:true}]);assert.equal(cpu.u32(status),42);
});

test('AknGlobalNote asynchronous and soft notification paths are guest-local and cancellable',async()=>{
  const {cpu,panel,call}=await setup();
  const note=call(8)!,soft=call(55)!;
  call(4,note,0x08cc0014);
  const id=call(12,note,status,2,b)!;
  assert(panel.active);
  call(2,note,id+1);assert(panel.active);
  call(2,note,id);assert(!panel.active);assert.equal(cpu.u32(status)|0,-1);
  call(47,soft,10,2);assert(panel.noticeVisible(100));
  call(46,soft,11,a);call(51,soft,10);assert(panel.noticeVisible(100));
  call(48,soft,11,0,0);assert(!panel.noticeVisible(100));
  assert.throws(()=>call(47,soft,20,10),/Leave -6/);
});
