import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/handset/arm';
import {Heap} from '../src/core/handset/heap';
import {Descriptors} from '../src/core/symbian/descriptors';
import {StringPools} from '../src/core/symbian/string-pools';
import {XmlFramework} from '../src/core/symbian/xml-framework';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const handler=RAM_BASE+0x100,src=RAM_BASE+0x200;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,2*1024*1024),des=new Descriptors(cpu);
  const heap=new Heap(cpu,RAM_BASE+0x10000,RAM_BASE+cpu.size);
  const alloc=(n:number)=>heap.alloc(n),free=(ptr:number)=>heap.free(ptr);
  const strings=new StringPools(cpu,des,alloc,free),stack:number[]=[],events:unknown[][]=[];
  cpu.u32(handler,handler+4);
  for(let i=0;i<=10;i++)cpu.u32(handler+4+i*4,TRAP_BASE+i*4);
  function source(value:string|Buffer){
    const data=Buffer.from(value);
    cpu.u32(src,data.length);cpu.write(src+4,data);
    return src;
  }
  function call(n:number,a:number,b=0){
    cpu.reg(0,a);cpu.reg(1,b);
    return xml.call('xmlframework.dll',n);
  }
  const ref=(n:number,a:number,b=handler)=>call(n,a,b) as number;
  const decode=(value:string)=>Buffer.from(value,'latin1').toString('utf8');
  function text(ptr:number){return decode(strings.text(cpu.u32(ptr),cpu.u32(ptr+4)));}
  const names=(ptr:number)=>[59,60,61].map(n=>text(ref(n,ptr)));
  const hooks:{onOpen?:(name:number)=>void}={};
  const xml=new XmlFramework(cpu,des,strings,alloc,free,(_,n)=>TRAP_BASE+100+n*4,
    ptr=>stack.push(ptr),code=>{throw Error('Leave '+code);},
    async (address,object,a,b,c)=>{
      assert.equal(object,handler);
      const slot=(address-TRAP_BASE)/4;
      switch(slot){
        case 0:events.push([slot,text(ref(56,a)),b]);break;
        case 1:case 10:events.push([slot,a]);break;
        case 2:{
          assert.equal(cpu.u32(b+8),36);
          const attrs=Array.from({length:cpu.u32(b)},(_,i)=>{
            const ptr=cpu.u32(b+4)+36*i;
            return [...names(ref(51,ptr)),text(ref(50,ptr)),ref(49,ptr)];
          });
          events.push([slot,...names(a),attrs,c]);
          hooks.onOpen?.(ref(61,a));
          break;
        }
        case 3:events.push([slot,...names(a),b]);break;
        case 4:events.push([slot,decode(des.read8(a)),b]);break;
        case 9:events.push([slot,decode(des.read8(a)),decode(des.read8(b)),c]);break;
        default:assert.fail('unexpected MContentHandler slot '+slot);
      }
      return 0;
    });
  function destroy(ptr:number){
    cpu.reg(0,ptr);
    assert.equal(cpu.u32(cpu.u32(ptr)+4),TRAP_BASE+104);
    assert.equal(xml.call('CXmlParser',1),ptr);
    assert.equal(xml.call('CXmlParser',1),undefined);
    assert.equal(heap.allocations.size,0);
  }
  return {call,source,events,hooks,ref,heap,cpu,strings,destroy,stack};
}

test('Xml::CParser handles fragmented UTF-8, namespaces, attributes and processing instructions through BAFL',async()=>{
  const {call,source,events,ref,heap,cpu,destroy,stack}=await setup();
  const parser=ref(41,source('text/xml'));
  assert.deepEqual(stack,[parser]);
  assert.ok(cpu.u32(ref(32,parser)));
  const before=heap.usage.used;
  const data=Buffer.from('<?xml version="1.0" encoding="UTF-8"?><?check ok?><m:曲 xmlns:m="urn:s" m:name="音&amp;乐" i="1">中<![CDATA[<>]]></m:曲>');
  assert.equal(call(34,parser),0);
  for(const byte of data)assert.equal(await call(42,parser,source(Buffer.of(byte))),0);
  assert.deepEqual(events,[
    [0,'UTF-8',0],[9,'check','ok',0],
    [2,'urn:s','m','曲',[['urn:s','m','name','音&乐',9],['','','i','1',9]],0],
    [4,'中',0],[4,'<>',0],[3,'urn:s','m','曲',0],
  ]);
  assert.equal(await call(43,parser),0);
  assert.deepEqual(events.at(-1),[1,0]);
  assert.equal(heap.usage.used,before);
  destroy(parser);
});

test('Xml::CParser rejects DTDs, malformed encodings and mismatches once per document, then accepts reuse',async()=>{
  const {events,source,call,ref,destroy}=await setup();
  assert.throws(()=>call(40,source('text/html'),handler),/Leave -17551/);
  const parser=ref(40,source('application/xml'));
  assert.equal(call(33,parser,source('text/xml')),0);
  await call(42,parser,source('<!DOCTYPE a SYSTEM "https://example.invalid/">'));
  await call(42,parser,source('<a/>'));
  await call(43,parser);
  await call(31,parser,source(Buffer.of(0xff)));
  await call(31,parser,source('<a></b>'));
  await call(31,parser,source('<b/>'));
  assert.deepEqual(events,[
    [10,-979],[10,-996],[2,'','','a',[],0],[10,-993],
    [2,'','','b',[],0],[3,'','','b',0],[1,0],
  ]);
  destroy(parser);
});

test('Xml::CParser bounds depth and input, propagates guest Leave and retains copied RStrings',async()=>{
  const {events,source,call,ref,hooks,cpu,strings,heap,destroy}=await setup();
  const parser=ref(40,source('text/xml')),before=heap.usage.used;
  await call(31,parser,source('<a>'.repeat(65)));
  assert.deepEqual(events.at(-1),[10,-996]);
  assert.equal(heap.usage.used,before);
  cpu.u32(src,1024*1024+1);
  await assert.rejects(call(42,parser,src) as Promise<number>,/Leave -17568/);
  let pool=0,token=0;
  hooks.onOpen=ptr=>{
    pool=cpu.u32(ptr);token=cpu.u32(ptr+4);
    assert.equal(strings.retain(pool,token),true);
    assert.throws(()=>call(34,parser),/Leave -14/);
    throw Error('guest Leave');
  };
  await assert.rejects(call(31,parser,source('<item a="1"/>')) as Promise<number>,/guest Leave/);
  assert.equal(strings.text(pool,token),'item');
  assert.equal(strings.release(pool,token),true);
  assert.equal(heap.usage.used,before);
  destroy(parser);
});
