import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test,{type TestContext} from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {EText} from '../src/core/symbian/etext';
import {SendUi,type MessagePreview} from '../src/core/symbian/send-ui';
import {SystemPanel} from '../src/core/symbian/system-panel';
import {TextFormats} from '../src/core/symbian/text-formats';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const sms=0x1000102c,stack=RAM_BASE+128;
const preview={title:'短信预览',note:'离线预览，消息未发送'};

async function fixture(){
  const cpu=await ArmCpu.create(await wasm,1024*1024),des=new Descriptors(cpu);
  cpu.reg(13,stack);
  let next=RAM_BASE+256;
  const cleanup:number[]=[],freed=new Set<number>(),shown:MessagePreview[]=[];
  const allocate=(size:number)=>{const p=next;next+=Math.ceil(size/4)*4;cpu.fill(p,0,size);return p;};
  const free=(ptr:number)=>{assert.ok(!freed.has(ptr));freed.add(ptr);};
  const traps:[string,number][]=[];
  const virtual=(lib:string,n:number)=>traps.push([lib,n]);
  const formats=new TextFormats(cpu,allocate,free,virtual);
  const text=new EText(cpu,des,allocate,free,virtual);
  const send=new SendUi(cpu,des,allocate,free,virtual,p=>cleanup.push(p),p=>text.text(p),m=>shown.push(m));
  function call(lib:string,n:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    cpu.u32(stack,args[4]??0);
    return send.call(lib,n)??formats.call(lib,n)??text.call(lib,n);
  }
  function slot(ptr:number,i:number,...args:number[]){
    const [lib,n]=traps[cpu.u32(cpu.u32(ptr)+4*i)-1];
    return call(lib,n,ptr,...args);
  }
  function value(s:string){
    const p=allocate(8+s.length*2);
    des.initBuf16(p,s.length);
    des.write16(p,s);
    return p;
  }
  function richText(s:string){
    const para=call('etext.dll',122) as number,character=call('etext.dll',117) as number;
    const rich=call('etext.dll',178,para,character,1,256,1) as number;
    assert.ok(rich);
    assert.equal(slot(rich,9,0,value(s)),0);
    return rich;
  }
  const ui=(n:number,...args:number[])=>call('sendui.dll',n,...args);
  return {cpu,ui,slot,richText,des,value,shown,cleanup,freed};
}

test('TSendingCapabilities initializes and compares exactly three signed integer fields',async()=>{
  const {cpu,ui,shown}=await fixture();
  const a=stack+8,b=a+12;
  const fields=(p:number)=>[0,4,8].map(offset=>cpu.u32(p+offset)|0);
  cpu.fill(a,255,28);
  assert.equal(ui(40,a),a);
  assert.deepEqual(fields(a),[0,0,0]);
  assert.deepEqual(fields(b),[-1,-1,-1]);
  assert.equal(ui(42,b),b);
  assert.equal(ui(72,a,b),1);
  assert.equal(ui(39,a,-1,300,6),a);
  assert.deepEqual(fields(a),[-1,300,6]);
  assert.equal(ui(41,b,-1,300,6),b);
  assert.equal(ui(73,a,b),0);
  for(const offset of [0,4,8]){
    cpu.u32(b+offset,9);
    assert.equal(ui(72,a,b),0);
    assert.equal(ui(73,a,b),1);
    cpu.u32(b+offset,cpu.u32(a+offset));
  }
  assert.equal(cpu.u32(b+12),0xffffffff);
  assert.deepEqual(shown,[]);
});

test('SendUi keeps the original CRichText and recipient snapshots after guest edits and destruction',async()=>{
  const {ui,slot,richText,des,value,shown,cleanup,freed}=await fixture();
  const service=ui(51) as number,msg=ui(11) as number;
  assert.deepEqual(cleanup,[service,msg]);
  assert.equal(ui(45,service),0);
  const body='测试🌍\u2029下一段',rich=richText(body);
  assert.equal(ui(3,msg,rich),0);
  assert.equal(slot(rich,9,0,value('改写')),0);
  assert.equal(slot(rich,1),rich);
  assert.equal(ui(3,msg,rich),undefined);
  const alias=value('小甲'),subject=value('主题'),addr=value('10002'),empty=value('');
  assert.equal(ui(2,msg,subject),0);
  assert.equal(ui(5,msg,value('10001'),alias),0);
  assert.equal(ui(5,msg,addr,empty),0);
  assert.equal(ui(4,msg,value('10003'),empty),0);
  assert.equal(ui(7,msg,value('10004'),empty),0);
  for(const ptr of [alias,subject,addr])des.write16(ptr,'');
  assert.deepEqual(shown,[]);
  assert.equal(ui(49,service,sms,msg),0);
  assert.equal(slot(msg,1),msg);
  assert.equal(ui(49,service,sms,msg),undefined);
  assert.equal(ui(14,msg),undefined);
  assert.equal(slot(service,1),service);
  assert.equal(ui(49,service,sms,0),undefined);
  assert.deepEqual([...freed],[rich,msg,service]);
  assert.deepEqual(shown,[{...preview,content:'收件人：小甲、10002\n主题\n'+body}]);
});

test('a message without recipients can be previewed, cleared and replaced with a blank editor',async()=>{
  const {ui,slot,richText,value,cleanup,shown,freed}=await fixture();
  const service=ui(50) as number,msg=ui(10) as number;
  assert.deepEqual(cleanup,[]);
  ui(3,msg,richText('仅有正文'));
  ui(49,service,sms,msg);
  assert.equal(ui(5,msg,value(''),value('')),0);
  assert.equal(ui(5,msg,value(''),value('')),0);
  ui(49,service,sms,msg);
  ui(2,msg,value('主题'));
  ui(3,msg,0);
  ui(49,service,sms,msg);
  ui(2,msg,0);
  ui(49,service,sms,msg);
  ui(49,service,0,0);
  assert.deepEqual(shown,[{...preview,content:'仅有正文'},{...preview,content:'仅有正文'},{...preview,content:'主题'},
    {...preview,content:''},{...preview,title:'消息预览',content:''}]);
  assert.equal(slot(msg,0),msg);
  assert.equal(ui(3,msg,0),undefined);
  assert.equal(slot(service,0),service);
  assert.equal(ui(45,service),undefined);
  assert.equal(freed.size,0);
});

test('message limits keep previous data intact and deleting destructors release object capacity',async()=>{
  const {ui,richText,value,shown,freed}=await fixture();
  const service=ui(50) as number,msg=ui(10) as number;
  const addr=value('1'),empty=value(''),long=value('甲'.repeat(257));
  assert.throws(()=>ui(5,msg,long,empty),/地址过长/);
  assert.throws(()=>ui(5,msg,addr,long),/地址过长/);
  for(let i=0;i<64;i++)assert.equal(ui(5,msg,addr,empty),0);
  assert.throws(()=>ui(5,msg,addr,empty),/收件人过多/);
  const body='乙'.repeat(65536),subject='丙'.repeat(1024);
  ui(2,msg,value(subject+'丁'));
  ui(3,msg,richText(body));
  assert.throws(()=>ui(3,msg,richText(body+'丁')),/正文过长/);
  ui(49,service,sms,msg);
  assert.equal(shown[0].content,['收件人：'+Array(64).fill('1').join('、'),subject,body].join('\n'));
  for(let i=0;i<126;i++)ui(10);
  assert.throws(()=>ui(50),/消息对象过多/);
  assert.equal(ui(14,msg),msg);
  assert.equal(ui(52,service),service);
  assert.deepEqual([...freed],[msg,service]);
  assert.ok(ui(10));
  assert.ok(ui(50));
});

function canvasFixture(t:TestContext,enabled=true){
  const prior=Object.getOwnPropertyDescriptor(globalThis,'OffscreenCanvas');
  const labels:string[]=[];
  class Canvas {
    getContext(){return this;}
    measureText(){return {width:16};}
    createLinearGradient(){return {addColorStop(){}};}
    fillRect(){}
    fillText(text:string){labels.push(text);}
    getImageData(){return {data:new Uint8ClampedArray(240*320*4)};}
  }
  Object.defineProperty(globalThis,'OffscreenCanvas',{configurable:true,value:enabled?Canvas:undefined});
  t.after(()=>{
    if(prior)Object.defineProperty(globalThis,'OffscreenCanvas',prior);
    else Reflect.deleteProperty(globalThis,'OffscreenCanvas');
  });
  const panel=new SystemPanel();
  function rows(){
    labels.length=0;
    const frame=panel.frame();
    assert.ok(frame);
    assert.deepEqual([frame.width,frame.height,frame.rgba.length],[240,320,240*320*4]);
    assert.equal(labels[0],preview.title);
    assert.deepEqual(labels.slice(-3),[preview.note,'确定','返回']);
    return labels.slice(1,-3);
  }
  return {panel,rows};
}

test('the LCD preview cleans controls, wraps intact glyphs and scrolls only on key presses',t=>{
  const {panel,rows}=canvasFixture(t);
  const down={key:'ArrowDown',down:true} as const,up={key:'ArrowUp',down:true} as const;
  const first='甲'.repeat(12)+'🌍',tail=Array.from({length:8},(_,i)=>String(i));
  const lines=[first,'乙','丙','丁','戊','己',...tail];
  const content=first+'乙\r\n丙\r丁\u2028戊\u2029\u0000己\u202e\u2069\n'+tail.join('\n');
  panel.show({...preview,content});
  assert.equal(panel.active,true);
  assert.deepEqual(rows(),lines.slice(0,10));
  assert.equal(panel.frame(),undefined);
  panel.input([up,{...down,down:false},{key:'2',down:true}]);
  assert.equal(panel.frame(),undefined);
  panel.input([down]);
  assert.deepEqual(rows(),lines.slice(1,11));
  panel.input(Array(20).fill(down));
  assert.deepEqual(rows(),lines.slice(-10));
  panel.input([down]);
  assert.equal(panel.frame(),undefined);
  panel.input([up]);
  assert.deepEqual(rows(),lines.slice(-11,-1));
  panel.show({...preview,content});
  assert.deepEqual(rows(),lines.slice(0,10));
  panel.show({...preview,content:'甲'.repeat(4096)+'隐藏'});
  panel.input(Array(400).fill(down));
  assert.deepEqual(rows().slice(-2),['甲','…']);
  panel.input([up,{key:'SoftRight',down:true}]);
  assert.equal(panel.active,false);
  assert.equal(panel.frame(),undefined);
});

test('both softkeys and the centre key dismiss a preview even without an LCD canvas',t=>{
  const {panel}=canvasFixture(t,false);
  for(const key of ['SoftLeft','SoftRight','Enter'] as const){
    panel.show({...preview,content:'正文'});
    panel.input([{key,down:false}]);
    assert.equal(panel.active,true);
    assert.equal(panel.frame(),undefined);
    panel.input([{key,down:true}]);
    assert.equal(panel.active,false);
    panel.input([{key:'ArrowDown',down:true}]);
    assert.equal(panel.frame(),undefined);
  }
});
