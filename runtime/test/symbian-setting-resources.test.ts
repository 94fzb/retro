import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {SettingLists} from '../src/core/symbian/settings';
import {OptionsMenu,readMenuBar,readMenuPane} from '../src/core/symbian/menus';
import {readSettingButtons,readSettingList,readSettingPopup,readSettingTexts,readSettingValues}
  from '../src/core/symbian/setting-resources';

// Synthetic, uncompressed resource records. Deliberately return an unaligned
// view: padding depends on the position in the record, not the backing store.
class RecordBuilder {
  private bytes:number[]=[];
  byte(n:number){this.bytes.push(n&255);return this;}
  word(n:number){return this.byte(n).byte(n>>>8);}
  link(n:number){return this.word(n).word(n>>>16);}
  text(value:string){
    this.byte(value.length);
    if(value.length&&(this.bytes.length&1))this.byte(0xab);
    for(let i=0;i<value.length;i++)this.word(value.charCodeAt(i));
    return this;
  }
  data(){return Uint8Array.of(0,...this.bytes).subarray(1);}
}

function bar(...panes:number[]){
  const r=new RecordBuilder().word(panes.length);
  for(const id of panes)r.link(id).text('选项').link(0).text('').word(-1).word(-1).link(0);
  return r.link(0).data();
}
function pane(...items:[number,string,number?,number?][]){
  const r=new RecordBuilder().word(items.length);
  for(const [command,label,cascade=0,flags=0] of items)
    r.link(command).link(cascade).link(flags).text(label).text('').text('').word(-1).word(-1).link(0);
  return r.link(0).data();
}

test('menu initialization edits the guest pane, hides dimmed commands and restores parent selection',async()=>{
  const root=0xe0001002,child=0xe0001003;
  const resources=new Map([[1,bar(root)],[root,pane([1,'无效'],[2,'打开'],[0,'目录',child])],
    [child,pane([3,'占位'],[4,'占位'])]]);
  const menu=new OptionsMenu(id=>resources.get(id)!);
  const calls:number[]=[];
  const initialize=async(id:number)=>{
    calls.push(id);
    if(id===root)assert.equal(menu.setDimmed(1,true),0);
    else{
      assert.equal(menu.deleteRange(1,2),undefined);
      assert.equal(menu.deleteRange(0,1),0);
      assert.equal(menu.add(-9,0,128,'动态'),0);
    }
  };
  assert.equal(await menu.open(0,initialize),false);
  assert.equal(await menu.open(1,initialize),true);
  assert.equal(menu.setDimmed(2,true),undefined);
  assert.deepEqual(menu.frame?.rows.map(r=>r.label),['打开','目录  ›']);
  await menu.key('ArrowUp',initialize);
  await menu.key('ArrowRight',initialize);
  assert.equal(menu.frame?.rows[0].label,'✓ 动态');
  await menu.key('SoftRight',initialize);
  assert.equal(menu.frame?.selected,1);
  await menu.key('Enter',initialize);
  assert.equal(await menu.key('SoftLeft',initialize),-9);
  assert.deepEqual(calls,[root,child,child]);
  assert.equal(menu.frame,undefined);
});

test('menu links reject truncation and cycles, cancellation never sends a guest command',async()=>{
  const titles=bar(2,3),items=pane([0,'循环',2]);
  for(const [read,data] of [[readMenuBar,titles],[readMenuPane,items]] as const){
    for(let i=0;i<data.length;i++)assert.throws(()=>read(data.slice(0,i)));
    assert.throws(()=>read(Uint8Array.of(...data,0)));
  }
  const menu=new OptionsMenu(id=>id===1?titles:items);
  const init=async()=>{};
  await menu.open(1,init);
  await assert.rejects(menu.key('Enter',async()=>{throw Error('Leave');}),/Leave/);
  assert.equal(menu.initializing,false);
  await menu.key('Enter',init);
  await assert.rejects(menu.key('Enter',init),/嵌套/);
  await menu.key('ArrowLeft',init);
  assert.equal(await menu.key('SoftRight',init),undefined);
  assert.equal(menu.frame,undefined);
});

const list=new RecordBuilder().word(3).text('偏好').word(5).word(2)
  .word(9).text('颜色').link(0xe0001002).word(-1).link(0).link(0xe0001003)
  .text('').text('*').link(0)
  .word(0).text('').link(0).word(17).link(0xe0001004).link(0)
  .text('未填').text('').link(0).data();
const popup=new RecordBuilder().word(1).link(0xe0001005).link(0xe0001006).link(0).data();
const values=new RecordBuilder().word(2).word(1).text('深').word(0).text('浅').data();
const labels=new RecordBuilder().word(2).text('深色 🌒').text('').data();
const buttons=new RecordBuilder().link(1).word(80).link(0).word(2)
  .byte(0).word(7).text('确定').text('').word(-1).word(-1)
  .byte(0).word(8).text('返回').text('').word(-1).word(-1).data();

test('Avkon list preserves resource order, signed type, high resource IDs and optional text',()=>{
  assert.deepEqual(readSettingList(list),{flags:3,title:'偏好',ordinal:5,items:[
    {id:9,name:'颜色',page:0xe0001002,type:-1,editor:0,associated:0xe0001003,emptyText:'',compulsoryText:'*'},
    {id:0,name:'',page:0,type:17,editor:0xe0001004,associated:0,emptyText:'未填',compulsoryText:''},
  ]});
  assert.deepEqual(readSettingList(new RecordBuilder().word(0).text('').word(1).word(0).data()),
    {flags:0,title:'',ordinal:1,items:[]});
});

test('popup links and enumerated values are distinct from the optional selection-page labels',()=>{
  assert.deepEqual(readSettingPopup(popup),{flags:1,enumerated:0xe0001005,popup:0xe0001006});
  const single=new RecordBuilder().word(0).link(7).link(0).link(0).data();
  assert.deepEqual(readSettingPopup(single),{flags:0,enumerated:7,popup:0});
  assert.deepEqual(readSettingValues(values),[{value:1,text:'深'},{value:0,text:'浅'}]);
  assert.deepEqual(readSettingTexts(labels),['深色 🌒','']);
  assert.deepEqual(readSettingValues(new RecordBuilder().word(1).word(-3).text('').data()),
    [{value:-3,text:''}]);
});

test('ordinary CBA buttons read left, right, middle commands and consume bitmap fields',()=>{
  assert.equal(buttons.length,39);
  assert.deepEqual(readSettingButtons(buttons),[{id:7,text:'确定'},{id:8,text:'返回'}]);
  const three=new RecordBuilder().link(3).word(80).link(99).word(3)
    .byte(0).word(-7).text('').text('ui.mbm').word(1).word(2)
    .byte(0).word(22).text('').text('').word(-1).word(-1)
    .byte(0).word(23).text('选择').text('').word(-1).word(-1);
  assert.deepEqual(readSettingButtons(three.data()),[{id:-7,text:''},{id:22,text:''},{id:23,text:'选择'}]);
});

test('enhanced CBA, nonzero button versions and excessive commands are rejected',()=>{
  const enhanced=buttons.slice();
  enhanced[0]|=8;
  assert.throws(()=>readSettingButtons(enhanced),/增强/);
  for(const version of [1,0x10,0x20,255]){
    const other=buttons.slice();
    other[25]=version;
    assert.throws(()=>readSettingButtons(other),/版本/);
  }
  const four=new RecordBuilder().link(1).word(80).link(0).word(4);
  for(let i=0;i<4;i++)four.byte(0).word(i).text('').text('').word(-1).word(-1);
  assert.throws(()=>readSettingButtons(four.data()),/数量/);
});

test('every reader rejects truncation and trailing bytes without reading outside its view',()=>{
  for(const [read,data] of [[readSettingList,list],[readSettingPopup,popup],[readSettingValues,values],
    [readSettingTexts,labels],[readSettingButtons,buttons]] as const){
    for(let end=0;end<data.length;end++)assert.throws(()=>read(data.subarray(0,end)),/S60 设置/);
    assert.throws(()=>read(Uint8Array.of(...data,0)),/多余/);
  }
});

test('invalid alignment, invalid UTF-16, negative counts and excess work are rejected',()=>{
  const unpadded=list.slice();
  unpadded[3]=0;
  assert.throws(()=>readSettingList(unpadded),/对齐/);
  assert.throws(()=>readSettingTexts(Uint8Array.of(1,0,1,0xab,0,0xd8)),/编码/);
  assert.throws(()=>readSettingValues(Uint8Array.of(255,255)),/数量/);
  const tooMany=new Uint8Array(2+1025);
  tooMany.set([1,4]);
  assert.throws(()=>readSettingTexts(tooMany),/数量/);
  assert.throws(()=>readSettingList(new Uint8Array(65536)),/过长/);
});

for(const [binary,enumerated,ctor] of [[2365,2728,'C1'],[2366,2729,'C2']] as const)
test(ctor+' setting items bind guest values, skip hidden rows and separate edit, cancel and StoreL',async()=>{
  const cpu=await ArmCpu.create(await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url)));
  const list=RAM_BASE+256,view=list+128,table=view+128,event=table+256;
  const pointers=[event+128,event+256,event+384];
  const bindings=[event+400,event+404,event+408];
  cpu.u32(list,table);cpu.u32(view,table);
  for(const slot of [49,46,7])cpu.u32(table+4*slot,slot);
  const builder=new RecordBuilder().word(1).text('外观').word(1).word(3);
  for(const [index,text] of ['不显示','夜间模式','颜色'].entries()){
    builder.word(index).text(text).link(0).word(-1).link(0).link(3).text('').text('').link(0);
  }
  const resources=new Map([[1,builder.data()],[2,buttons],[3,popup],[0xe0001005,values],[0xe0001006,labels]]);
  const freed:number[]=[],commands:number[]=[],edits:number[]=[];
  let heap=event+512;
  const settings=new SettingLists(cpu,id=>resources.get(id)!,n=>{const ptr=heap;heap+=n;return ptr;},
    p=>freed.push(p),(_name,slot)=>0xf0000000+slot*4);
  const invoke=async(slot:number,self:number,index:number)=>{
    if(slot===7){assert.equal(self,view);commands.push(index);return 0;}
    assert.equal(self,list);
    if(slot===46){edits.push(index);return settings.call(1420,list,index,0)!;}
    assert.equal(slot,49);
    const ptr=pointers[index];
    assert.equal(settings.call(index===2?enumerated:binary,ptr,index,bindings[index]),ptr);
    if(!index)settings.call(856,ptr,1,0);
    return ptr;
  };
  const press=(key:number)=>{cpu.u32(event,key);return settings.offer(list,event,1,invoke);};
  settings.create(list,view);
  assert.equal(await settings.construct(list,1,2,invoke),0);
  const array=settings.call(3145,list,0,0)!;
  assert.equal(cpu.u32(settings.at(array,0)!),pointers[0]);
  assert.throws(()=>settings.at(array,3),/越界/);
  assert.deepEqual(settings.model(list)?.rows,[{label:'1. 夜间模式',value:'浅'},{label:'2. 颜色',value:'浅'}]);
  await press(0xf845);
  assert.deepEqual(edits,[1]);
  assert.equal(settings.model(list)?.rows[0].value,'深');
  assert.equal(cpu.u32(bindings[1]),0);
  settings.call(2363,pointers[1],0,0);
  assert.equal(cpu.u32(bindings[1]),1);
  await press(0xf80a);await press(0xf845);
  assert.deepEqual(edits,[1,2]);
  assert.deepEqual(settings.model(list)?.popup,{labels:['深色 🌒',''],selected:1});
  settings.choose(list,'ArrowUp');settings.choose(list,'SoftRight');
  assert.equal(settings.awaitingChoice(list),false);
  assert.equal(settings.model(list)?.rows[1].value,'浅');
  await press(0xf845);
  settings.choose(list,'ArrowDown');settings.choose(list,'Enter');
  assert.equal(settings.model(list)?.rows[1].value,'深');
  assert.equal(cpu.u32(bindings[2]),0);
  settings.call(1408,list,0,0);
  assert.deepEqual(bindings.map(ptr=>cpu.u32(ptr)),[0,1,1]);
  await press(0xf842);await press(0xf843);
  assert.deepEqual(commands,[7,8]);
  assert.equal(settings.destroy(list),true);
  assert.equal(settings.destroy(list),false);
  assert.deepEqual(freed,[...pointers,array]);
  assert.equal(settings.model(list),undefined);
  assert.equal(settings.at(array,0),undefined);
});
