import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {AvkonQueries} from '../src/core/symbian/avkon-query';
import {ColumnLists} from '../src/core/symbian/column-list';
import {Descriptors} from '../src/core/symbian/descriptors';
import {DescriptorArrays} from '../src/core/symbian/descriptor-arrays';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';
import {GraphicLists} from '../src/core/symbian/graphic-lists';
import {SystemPanel} from '../src/core/symbian/system-panel';
import {word} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const scratch=RAM_BASE+0x100;
const u16=(n:number)=>Buffer.of(n,n>>8);
function dialog(title:string,content:string,buttons:number,layout:number|'message'=2){
  const heading=!!title||layout==='message';
  const parts=[word(0x2241),Buffer.of(0),word(0),word(buttons),u16(heading?2:1)];
  const text=(s:string)=>{
    parts.push(Buffer.of(s.length));
    if(s&&(Buffer.concat(parts).length&1))parts.push(Buffer.of(0xab));
    parts.push(Buffer.from(s,'utf16le'));
  };
  const line=(type:number,id:number)=>parts.push(u16(type),Buffer.of(0),u16(id),word(0));
  const icon=Buffer.concat([Buffer.of(0),word(0xffffffff),word(0)]);
  const footer=Buffer.concat([u16(0),u16(0xffff),u16(0),Buffer.of(0)]);
  if(heading){
    line(0x166f,1);text(title);parts.push(icon,word(0),footer);
  }
  if(layout==='message'){
    line(0x1679,2);text(content);
    return Buffer.concat([...parts,footer,word(0)]);
  }
  line(0x1669,2);parts.push(u16(layout));text(content);
  return Buffer.concat([...parts,icon,footer,word(0)]);
}

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const alloc=(n:number)=>heap.alloc(n),free=(p:number)=>heap.free(p,0);
  const virtual=(_:string,n:number)=>n;
  const args=(a=0,b=0,c=0,d=0)=>[a,b,c,d].forEach((v,i)=>cpu.reg(i,v));
  const panel=new SystemPanel(),seen:string[]=[];
  const show=panel.show.bind(panel);
  panel.show=(m,actions)=>{seen.push(m.title,m.content,actions!.left,actions!.right);show(m,actions);};
  const resources=[dialog('标题','确定删除吗？',1),dialog('','',2),dialog('','密码',1,3),
    dialog('','',2,'message'),dialog('消息','测试信息',1,'message')];
  const queries=new AvkonQueries(cpu,des,alloc,free,virtual,id=>resources[id],id=>id===1?
    [{position:0,id:3005,label:'是'},{position:2,id:3006,label:'否'}]:[{position:0,id:-2,label:'确定'}]);
  let wait=async()=>0;
  const answer=(fn:()=>Promise<number>)=>{wait=fn;};
  const call=(n:number,...values:number[])=>{args(...values);return queries.call(n,panel,wait);};
  des.initBuf16(scratch,40);
  return {cpu,des,heap,alloc,free,virtual,args,panel,seen,queries,call,answer};
}

test('CAknQueryDialog consumes only explicit softkey presses and maps cancellation before deleting itself',async()=>{
  const {cpu,heap,panel,seen,queries,call,answer}=await setup();
  for(const [key,expected] of [['SoftRight',0],['SoftLeft',3005]] as const){
    seen.length=0;
    const q=call(806) as number;
    answer(async()=>{
      assert.deepEqual(seen,['标题','确定删除吗？','是','否']);
      panel.input([{key,down:false}]);
      assert(panel.active&&queries.has(q));
      panel.input([{key,down:true}]);
      return 0;
    });
    assert.equal(await call(cpu.u32(cpu.u32(q)+45*4),q,0),expected);
    assert(!queries.has(q)&&!panel.active&&!heap.allocations.has(q));
  }
});

test('direct CAknQueryDialog construction, PrepareLC, SetPromptL and RunLD honor guest ownership',async()=>{
  const {cpu,des,alloc,heap,panel,seen,queries,call,answer}=await setup();
  const ptr=alloc(192);
  assert.equal(call(816,ptr),ptr);
  assert.equal(await call(809,ptr),undefined);
  assert.equal(call(35,ptr,2),undefined);
  assert.equal(call(cpu.u32(cpu.u32(ptr)+46*4),ptr,0),0);
  assert.equal(call(35,ptr,0),undefined);
  des.write16(scratch,'暂停并退出吗？');
  call(777,ptr,scratch);
  answer(async()=>{panel.input([{key:'SoftLeft',down:true}]);return 0;});
  assert.equal(await call(809,ptr),3005);
  assert.deepEqual(seen,['标题','暂停并退出吗？','是','否']);
  assert(!queries.has(ptr)&&!heap.allocations.has(ptr));
  assert.equal(call(819,scratch),scratch);
  assert.equal(call(821,scratch),scratch);
  assert(!queries.has(scratch));
});

test('CAknQueryDialog copies caller text, rejects password layouts, and closes on interruption',async()=>{
  const {cpu,des,panel,seen,queries,call,answer}=await setup();
  const q=call(806) as number;
  des.write16(scratch,'消息');
  call(783,q,scratch);
  des.write16(scratch,'加载失败');
  call(777,q,scratch);
  des.write16(scratch,'替换');
  answer(async()=>{
    panel.input([{key:'SoftRight',down:true}]);
    assert(panel.active);
    panel.input([{key:'Enter',down:true}]);
    return 0;
  });
  assert.equal(await call(810,q,1),-2);
  assert.deepEqual(seen,['消息','加载失败','确定','']);
  const invalid=call(806) as number;
  assert.equal(await call(811,invalid,2),undefined);
  assert(!panel.active);
  assert.equal(call(cpu.u32(cpu.u32(invalid)+4),invalid),0);
  const interrupted=call(806) as number;
  answer(async()=>{throw Error('stop');});
  await assert.rejects(async()=>call(812,interrupted,1,scratch),/stop/);
  assert(!panel.active&&!queries.has(interrupted));
  assert.deepEqual(seen.slice(-4),['提示','替换','确定','']);
});

test('CAknMessageQueryDialog prepares a heading, copies TPtrC text and waits for an enabled key before RunLD returns',async()=>{
  const {cpu,heap,des,alloc,panel,seen,queries,call,answer}=await setup();
  const q=alloc(220);
  assert.equal(queries.handles(1969,q),true);
  assert.equal(call(1969,q),q);
  const method=(slot:number)=>cpu.u32(cpu.u32(q)+slot*4);
  assert.equal(call(method(77),q),0);
  assert.equal(call(method(46),q,0),undefined);
  assert.equal(call(method(46),q,3),0);
  const pane=call(method(77),q) as number;
  assert(pane&&queries.handles(1592,pane));
  assert.equal(call(3064,q),pane);
  des.write16(scratch,'提示');
  assert.equal(call(1592,pane,2,scratch+8),undefined);
  assert.equal(call(1592,pane,0x10000002,scratch+8),0);
  des.write16(scratch,'缺少配置文件');
  assert.equal(call(1952,q,scratch),0);
  des.write16(scratch,'其他内容');
  answer(async()=>{
    assert.deepEqual(seen,['提示','缺少配置文件','确定','']);
    panel.input([{key:'SoftRight',down:true}]);
    assert(panel.active);
    panel.input([{key:'Enter',down:true}]);
    return 0;
  });
  assert.equal(await call(method(47),q),-2);
  assert(!queries.has(q)&&!queries.handles(1592,pane));
  assert(!heap.allocations.has(q)&&!heap.allocations.has(pane));
});

test('message query uses resource defaults, NewL copies its text, and pointer-transfer variants remain unsupported',async()=>{
  const {cpu,heap,alloc,des,panel,seen,queries,call,answer}=await setup();
  answer(async()=>{panel.input([{key:'SoftRight',down:true}]);return 0;});
  const ptr=alloc(220);
  assert.equal(call(1964,ptr),ptr);
  assert.equal(await call(811,ptr,4),0);
  assert.deepEqual(seen.splice(0),['消息','测试信息','是','否']);
  des.write16(scratch,'已完成');
  const q=call(1962,scratch) as number;
  des.write16(scratch,'情况');
  assert.equal(call(1949,q,scratch),0);
  assert.equal(call(1950,q,scratch),undefined);
  assert.equal(call(1946,q,scratch),undefined);
  assert.equal(await call(811,q,4),0);
  assert.deepEqual(seen.splice(0),['情况','已完成','是','否']);
  const owned=alloc(220);
  assert.equal(call(1975,owned),owned);
  assert.equal(call(1947,owned,scratch),0);
  assert.equal(call(1951,owned,scratch),0);
  assert.equal(call(35,owned,3),0);
  const pane=call(3062,owned) as number;
  assert.equal(call(cpu.u32(cpu.u32(owned)),owned),owned);
  assert(!queries.has(owned)&&heap.allocations.has(owned)&&!heap.allocations.has(pane));
  const normal=call(806) as number;
  assert.equal(call(1952,normal,scratch),undefined);
  assert.equal(await call(811,normal,4),undefined);
  assert.equal(call(820,normal),0);
  const deletion=call(1962,scratch) as number;
  assert.equal(call(cpu.u32(cpu.u32(deletion)+4),deletion),0);
  assert(!heap.allocations.has(deletion));
});

test('standalone text model exposes both vtables, owns the default array and releases a borrowed one intact',async()=>{
  const {cpu,des,heap,alloc,free,virtual,args}=await setup();
  const fail=(n:number):never=>{throw Error('Leave '+n);};
  const arrays=new DescriptorArrays(cpu,des,alloc,free,virtual,fail);
  const columns=new ColumnLists(cpu,new FixedArrays(cpu,alloc,free,fail,virtual),alloc,free,virtual,fail,async()=>0);
  const lists=new GraphicLists(cpu,des,columns,alloc,free,virtual,()=>0,arrays);
  const invoke=async(n:number,...values:number[])=>{
    args(...values);
    return arrays.call('MDesC16Array',n)!;
  };
  const call=(n:number,...values:number[])=>{args(...values);return lists.call('eikcoctl.dll',n,invoke);};
  const model=alloc(16),other=model+4,out=alloc(8);
  const slot=(self:number,i:number)=>cpu.u32(cpu.u32(self)+4*i);
  assert.equal(call(608,model),model);
  assert.equal(call(slot(model,6),model,0,0),0);
  const items=call(1339,model) as number;
  assert.equal(call(slot(other,3),other),items);
  des.write16(scratch,'书籍');
  args(items-24,scratch);
  assert.equal(arrays.call('bafl.dll',43),0);
  assert.equal(await call(slot(model,3),model),1);
  assert.equal(await call(slot(other,2),other),1);
  assert.equal(await call(slot(other,5),out,other,0),out);
  assert.equal(des.read16(out),'书籍');
  const replacement=arrays.createTextItems();
  assert.equal(await call(605,model,replacement),0);
  assert.ok(!heap.allocations.has(items-24));
  assert.equal(call(606,model,1),0);
  assert.equal(call(1342,model),1);
  assert.equal(await call(slot(other,1),other),0);
  assert.ok(!heap.allocations.has(model)&&heap.allocations.has(replacement-24));
  assert.equal(call(1339,model),undefined);
});

test('a derived CEikTextListBox owns its initial array and keeps the first field of a plain row',async()=>{
  const {cpu,des,heap,alloc,free,virtual,args}=await setup();
  const fail=(n:number):never=>{throw Error('Leave '+n);};
  const arrays=new DescriptorArrays(cpu,des,alloc,free,virtual,fail);
  const columns=new ColumnLists(cpu,new FixedArrays(cpu,alloc,free,fail,virtual),alloc,free,virtual,fail,async()=>0);
  const controls:number[]=[],list=alloc(128),parent=alloc(128);
  const lists=new GraphicLists(cpu,des,columns,alloc,free,virtual,n=>{controls.push(n);return 0;},arrays);
  const invoke=async(n:number,...values:number[])=>{
    args(...values);
    if(n===221)return (await columns.call(n))!;
    return arrays.call('MDesC16Array',n)!;
  };
  const call=(n:number,...values:number[])=>{args(...values);return lists.call('eikcoctl.dll',n,invoke);};
  assert.equal(call(397,list),list);
  assert.equal(call(40,list,parent),0);
  assert.equal(call(389,list,parent,0),0);
  assert.deepEqual(controls,[64,39]);
  const model=call(1270,list) as number,items=call(1339,model) as number;
  assert.ok(heap.allocations.has(items-24));
  assert.equal(call(58,list),0);
  assert.equal(lists.frame(parent,()=>true),undefined);
  assert.equal(await call(17,list,30),0);
  assert.equal(call(1141,list),30);
  assert.equal(call(17,list,-1),undefined);
  des.write16(scratch,'单词\tword');
  args(items-24,scratch);
  assert.equal(arrays.call('bafl.dll',43),0);
  for(const n of [7,8,25,35,1160,1161,1165,1177])assert.equal(await call(n,list),0);
  assert.equal(lists.frame(parent,()=>true)?.rows[0].label,'单词\tword');
  assert.equal(call(1140,list,0),1);
  assert.equal(call(1140,list,1),0);
  assert.equal(call(1144,list),0);
  assert.equal(call(1148,list),0);
  assert.equal(call(1166,list),0);
  assert.equal(call(1153,list,0),0);
  assert.equal(await call(400,list),list);
  assert.ok(heap.allocations.has(list)&&!heap.allocations.has(items-24)&&!heap.allocations.has(model));
  assert.equal(lists.frame(parent,()=>true),undefined);
});

test('graphic list view separates empty text from real rows and reports Enter to its guest observer once',async()=>{
  const {cpu,des,alloc,free,virtual,args}=await setup();
  const fail=(n:number):never=>{throw Error('Leave '+n);};
  const arrays=new FixedArrays(cpu,alloc,free,fail,virtual);
  const columns=new ColumnLists(cpu,arrays,alloc,free,virtual,fail,async()=>0);
  const lists=new GraphicLists(cpu,des,columns,alloc,free,virtual,()=>0);
  const list=alloc(128),items=alloc(24),observer=alloc(8),event=alloc(16);
  cpu.u32(items,items+4);cpu.u32(items+12,9000);cpu.u32(items+16,9001);
  cpu.u32(observer,observer+4);cpu.u32(observer+4,9002);
  const events:number[][]=[];
  const invoke=async(n:number,...values:number[])=>{
    if(n===9000)return 6;
    if(n===9001){
      const row='Row '+values[2];
      cpu.u32(values[0],0x10000000|row.length);cpu.u32(values[0]+4,scratch+8);
      des.write16(scratch,row);
    }else if(n===9002)events.push(values);
    else assert.fail('unknown callback');
    return 0;
  };
  const service=(l:string,n:number,...values:number[])=>{args(...values);return lists.call(l,n,invoke);};
  const call=(n:number,...values:number[])=>service('eikcoctl.dll',n,...values);
  service('avkon.dll',2584,list);
  const view=call(1178,list) as number,model=service('eikctl.dll',455,list) as number;
  call(32,list,observer);
  des.write16(scratch,'No items');
  call(210,view,scratch);
  assert.equal(lists.frame(list,()=>true)?.rows[0].label,'No items');
  cpu.u32(event,0xf845);
  assert.equal(await call(15,list,event,1),0);
  await call(605,model,items);
  await call(212,view,5);
  assert.equal(call(1213,view),5);
  assert.equal(call(1205,view),1);
  assert.equal(call(1209,view,0),0);
  assert.equal(call(1212,view),5);
  assert.equal(lists.frame(list,()=>true)?.rows[4].label,'Row 5');
  assert.equal(await call(15,list,event,1),1);
  cpu.u32(event+12,1);
  await call(15,list,event,1);
  await call(39,list,3);
  call(32,list,0);await call(39,list,3);
  assert.deepEqual(events,[[observer,list,0],[observer,list,3]]);
});
