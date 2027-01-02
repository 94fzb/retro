import assert from 'node:assert/strict';
import test from 'node:test';
import {readFile} from 'node:fs/promises';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';
import {availableCharacterSets,convertCharacters,detectCharacterSet} from '../src/core/symbian/character-conversion';
import {FixedArrays} from '../src/core/symbian/fixed-arrays';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const a=RAM_BASE+0x100,b=a+0x100,c=b+0x100,d=c+0x100,sp=d+0x100,conv=sp+0x100;
async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const des=new Descriptors(cpu),converters=new Map([[conv,0]]);
  cpu.reg(13,sp);
  function args(values:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,values[i]??0);
    for(let i=4;i<values.length;i++)cpu.u32(sp+4*(i-4),values[i]);
  }
  function call(n:number,...values:number[]){args(values);return des.call(n);}
  let heap=conv+32;
  function convert(n:number,...values:number[]){
    args(values);
    return convertCharacters(cpu,des,n,converters,size=>{
      const addr=heap;heap+=(size+3)&~3;return addr;
    },code=>{throw Error('Leave '+code);});
  }
  return {cpu,des,call,convert};
}

test('Symbian Unicode categories, ASCII-only digit tests and single character case and fold mappings',async()=>{
  const {cpu,call}=await setup();
  const char=(n:number,text:string)=>{cpu.u32(a,text.codePointAt(0)!);return call(n,a);};
  assert.equal(char(1607,'\ue000'),0);
  assert.equal(char(1608,'d'),1);
  assert.equal(char(1609,'('),1);
  assert.equal(char(1610,'中'),0x10);
  assert.equal(char(1610,'\u2009'),0x70);
  assert.equal(char(1610,'\udc00'),0xf0);
  assert.equal(char(1612,'İ'),105);
  assert.equal(char(1613,'ǆ'),0x1c5);
  assert.equal(char(1614,'ß'),0xdf);
  assert.equal(char(1615,'中'),1);
  assert.equal(char(1615,'٣'),0);
  assert.equal(char(1617,'。'),1);
  for(const [ch,value] of [['Ⅽ',100],['➕',-1],['３',3],['٤',4],['四',4],['½',-2]] as const)
    assert.equal(char(1618,ch),value);
  assert.equal(char(1621,'Ⅽ'),0);
  assert.equal(char(1622,'４'),0);
  assert.equal(char(1623,' '),0);
  assert.equal(char(1624,'é'),1);
  assert.equal(char(1625,' '),1);
  assert.equal(char(1626,'\ufeff'),0);
  assert.equal(char(1626,'\u2028'),1);
  assert.equal(char(1627,'ǅ'),1);
  assert.equal(char(1628,'É'),1);
  assert.equal(char(1630,'\t'),1);
  assert.equal(call(642,0xc9),101);
  assert.equal(call(643,0xc9,1),233);
  assert.equal(call(643,0x3042,16),0x30a2);
  assert.equal(call(655,0x3000),32);
});

test('CompareC handles levels; collated search returns original descriptor offsets',async()=>{
  const {des,call}=await setup();
  des.initBuf16(a,40);des.initBuf16(b,40);
  des.write16(a,'café');des.write16(b,'Cafe');
  assert.notEqual(call(1824,a,b),0);
  assert.equal(call(1825,a,b,0),0);
  assert.notEqual(call(1825,a,b,1),0);
  des.write16(b,'Cafe\u0301');
  assert.equal(call(1825,a,b,1),0);
  assert.notEqual(call(1825,a,b,2),0);
  assert.equal(call(1825,a,b,3,0x200),undefined);
  des.write16(a,'a\u0301/CAFÉ');des.write16(b,'café');
  assert.equal(call(1813,a,b),3);
  assert.equal(call(1811,a,b+8,4),3);
  assert.equal(call(1814,a,b+8,4),3);
  des.write16(b,'cafe');
  assert.equal(call(1813,a,b),-1);
  assert.equal(call(1812,a,b+8,4,0),3);
  des.write16(b,'*caf?');
  assert.equal(call(1819,a,b),3);
  des.write16(a,'A');des.write16(b,'a');
  assert.equal(call(523,a+8,1,b+8,1),-32);
  assert.notEqual(call(525,a+8,1,b+8,1),0);
  assert.equal(call(526,a+8,1,b+8,1,1,0),0);
  assert.equal(call(528,a+8,1,b+8,1),0);
  des.initBuf8(a,32);des.initBuf8(b,32);
  des.write8(a,'CAFÉ');des.write8(b,'cafe');
  for(const n of [524,527])assert.equal(call(n,a+8,4,b+8,4),0);
  assert.equal(call(1735,a,b),0);
  for(const n of [1723,1725])assert.equal(call(n,a,b+8,4),0);
  assert.equal(call(1724,a,b),0);
  des.write8(b,'*fé');
  assert.equal(call(1730,a,b),2);
});

test('TDes8/16 mutable slices have separate lengths and cannot grow past the selected text',async()=>{
  const {cpu,des,call}=await setup();
  for(const [w,mid,append] of [[1,1632,723],[2,1711,931]] as const){
    const read=(p:number)=>w===1?des.read8(p):des.read16(p);
    if(w===1){des.initBuf8(a,24);des.write8(a,'abcdef');}
    else{des.initBuf16(a,24);des.write16(a,'abcdef');}
    call(mid,b,a,2);assert.equal(read(b),'cdef');
    call(mid+2,b,a,50);assert.equal(read(b),'abcdef');
    call(mid+3,b,a,2);assert.equal(read(b),'ef');
    call(mid+1,b,a,1,3);
    assert.equal(cpu.u32(b+4),3);
    if(w===1)des.setLength8(b,1);else des.setLength16(b,1);
    call(append,b,42,2);
    assert.equal(read(b),'b**');assert.equal(read(a),'ab**ef');
    assert.throws(()=>call(append,b,42,1),/长度/);
    assert.throws(()=>call(mid+1,b,a,5,2),/长度/);
  }
});

test('Descriptor repeat, uppercase 64-bit hex, copy transformations and heap assignment',async()=>{
  const {cpu,des,call}=await setup();
  cpu.u32(sp,16);
  for(const [w,repeat,num,append,assign] of [[1,769,757,726,901],[2,975,965,934,1126]] as const){
    const read=(p:number)=>w===1?des.read8(p):des.read16(p);
    if(w===1){des.initBuf8(a,32);des.write8(a,'12345');des.initBuf8(b,32);des.write8(b,'áB');}
    else{des.initBuf16(a,32);des.write16(a,'12345');des.initBuf16(b,32);des.write16(b,'áB');}
    call(repeat,a,b+8,2);assert.equal(read(a),'áBáBá');
    call(repeat+1,a,b);assert.equal(read(a),'áBáBá');
    call(repeat,a,0,0);assert.equal(read(a),'áBáBá');
    call(w===1?724:932,a);assert.equal(read(a),'Ábábá');
    call(w===1?764:971,a,b);assert.equal(read(a),'ÁB');
    call(w===1?753:961,a,b);assert.equal(read(a),'ab');
    call(num,a,0,0xabc,1);call(append,a,0,15,0);assert.equal(read(a),'100000ABCF');
    des.assignHeap(assign,c,a,4+10*w);assert.equal(read(c),read(a));
    assert.throws(()=>des.assignHeap(assign,c,a,4+9*w),/长度/);
    cpu.fill(b+8+2*w,0,w);
    des.assignHeap(assign-1,c,b+8,4+2*w);assert.equal(read(c),'áB');
  }
});

test('CnvUtfConverter allocating conversions own their data and leave on truncated UTF-8 or lone surrogates',async()=>{
  const {des,convert}=await setup();
  des.initBuf16(a,40);des.initBuf8(b,40);
  const value='\ufeff文本\0𐐀';
  des.write16(a,value);
  const encoded=convert(6,a)!;
  des.write16(a,'other');
  const decoded=convert(8,encoded)!;
  assert.equal(des.read16(decoded),value);
  des.write8(b,'\xc2');
  assert.throws(()=>convert(8,b),/Leave -20/);
  des.write16(a,'\ud800');
  assert.throws(()=>convert(6,a),/Leave -20/);
  des.write16(a,'');
  assert.equal(des.read16(convert(8,convert(6,a)!)!),'');
});

test('CHARCONV name and MIB mapping, Latin-1 versus CP1252, partial output and error offsets',async()=>{
  const {cpu,des,convert}=await setup();
  des.initBuf8(a,40);des.initBuf16(b,40);
  des.write8(a,'Utf_8');
  assert.equal(convert(25,conv,a),0x1000582d);
  assert.equal(convert(21,conv,0x1000582d),106);
  assert.equal(convert(23,conv,106),0x1000582d);
  assert.equal(des.read8(convert(24,conv,0x1000582d)!), 'UTF-8');
  des.write8(a,'unknown');
  assert.equal(convert(25,conv,a),0);
  assert.equal(convert(24,conv,0),0);
  assert.equal(convert(16,conv,0x10287038),1);
  assert.equal(convert(33,conv,b,a,c),undefined);
  des.write8(a,'A\x80');
  assert.equal(convert(16,conv,0x10003b10),0);
  assert.equal(convert(33,conv,b,a,c),0);assert.equal(des.read16(b),'A\x80');
  assert.equal(convert(16,conv,0x100012b6),0);
  assert.equal(convert(35,conv,b,a,c,d,d+4),0);
  assert.equal(des.read16(b),'A€');
  assert.equal(cpu.u32(c),0);assert.equal(cpu.u32(d),0);assert.equal(cpu.u32(d+4),0xffffffff);
  des.initBuf8(a,3);des.write16(b,'€中x文');
  assert.equal(convert(39,conv,a,b,d,d+4),1);
  assert.equal(des.read8(a),'\x80?x');
  assert.equal(cpu.u32(d),1);assert.equal(cpu.u32(d+4),1);
  assert.equal(convert(16,conv,0x10004cc6),0);
  assert.equal(convert(34,conv,b,a,c,d),0);assert.equal(cpu.u32(d),1);
});

test('CHARCONV detection uses installed CArrayFix entries and accepts truncated multibyte samples',async()=>{
  const {cpu,des,convert}=await setup();
  let heap=conv+1024;
  const released:number[]=[];
  const fixed=new FixedArrays(cpu,size=>{const ptr=heap;heap+=size;return ptr;},p=>released.push(p),
    code=>assert.fail('Leave '+code),(_,n)=>n,des);
  const sets=availableCharacterSets(cpu,fixed),records=fixed.records(sets,12)!;
  const uids:number[]=[];
  for(let i=0;i<records.count;i++){
    const row=records.data+i*12,uid=cpu.u32(row);
    uids.push(uid);
    assert.equal(cpu.u32(row+4),0);
    assert.equal(convert(16,conv,uid),0);
    assert.equal(des.read16(cpu.u32(row+8)),des.read8(convert(24,conv,uid)!));
  }
  assert.equal(uids.includes(0x10287038),false);
  for(const order of [1,0]){
    assert.equal(convert(22,conv,order),0);
    assert.equal(cpu.u32(conv+12),order);
  }
  assert.equal(convert(22,conv,2),undefined);
  des.initBuf8(a,128);
  function detect(sample:Uint8Array){
    assert.ok(des.writeBytes(a,[sample]));
    cpu.reg(0,b);cpu.reg(1,c);cpu.reg(2,sets);cpu.reg(3,a);
    assert.equal(detectCharacterSet(cpu,des,fixed),0);
    return cpu.u32(c);
  }
  const text=new TextEncoder().encode('\ufeff这是中文。').slice(0,-1);
  assert.equal(detect(text),0x1000582d);
  assert.equal(cpu.u32(b),100);
  assert.equal(detect(Uint8Array.of(0xd6,0xd0,0xce,0xc4)),0x10000fbe);
  assert.equal(detect(Uint8Array.of(0x81,0x40)),0x10003ecb);
  assert.equal(detect(Uint8Array.of(65,66)),0x10004cc6);
  assert.equal(detect(Uint8Array.of(65,0)),0);
  cpu.reg(0,sets);cpu.reg(1,uids.indexOf(0x1000582d));
  assert.equal(fixed.call(247),0);
  assert.notEqual(detect(text),0x1000582d);
  cpu.reg(0,sets);assert.equal(fixed.call(256),0);
  assert.deepEqual(released,[records.data,sets]);
  assert.equal(detectCharacterSet(cpu,des,fixed),undefined);
});

test('GBK conversion preserves NUL, leaves whole pairs unread and reports byte and UTF-16 offsets',async()=>{
  const {cpu,des,convert}=await setup();
  des.initBuf8(a,32);des.initBuf16(b,32);
  des.write8(a,'cp936');
  assert.equal(convert(25,conv,a),0x10003ecb);
  assert.equal(convert(16,conv,0x10003ecb),0);
  des.write8(a,'A\0\xd6\xd0\x81\x40');
  assert.equal(convert(35,conv,b,a,c,d,d+4),0);
  assert.equal(des.read16(b),'A\0中丂');
  assert.equal(cpu.u32(c),0);assert.equal(cpu.u32(d),0);assert.equal(cpu.u32(d+4),0xffffffff);
  des.initBuf8(a,5);
  assert.equal(convert(36,conv,a,b),1);
  assert.equal(des.read8(a),'A\0\xd6\xd0');
  des.initBuf16(b,2);
  assert.equal(convert(33,conv,b,a,c),2);
  assert.equal(des.read16(b),'A\0');
  des.write8(a,'A\xd6');
  assert.equal(convert(33,conv,b,a,c),1);assert.equal(des.read16(b),'A');
  des.write8(a,'\xd6');assert.equal(convert(33,conv,b,a,c),-20);
  des.write8(a,'\xd6\xd0\x81\x7f');
  assert.equal(convert(35,conv,b,a,c,d,d+4),0);
  assert.equal(des.read16(b),'中\ufffd');
  assert.equal(cpu.u32(d),1);assert.equal(cpu.u32(d+4),2);
  assert.equal(convert(39,conv,a,b,d,d+4),0);
  assert.equal(des.read8(a),'\xd6\xd0\xa3\xbf');
  assert.equal(cpu.u32(d),1);assert.equal(cpu.u32(d+4),1);
});

test('GB2312 excludes GBK-only pairs and uses GB2312 symbol mappings',async()=>{
  const {cpu,des,convert}=await setup();
  des.initBuf8(a,32);des.initBuf16(b,32);
  assert.equal(convert(16,conv,0x10000fbe),0);
  des.write8(a,'\xd6\xd0\x81\x40\xa1\xa4\xa1\xaa');
  assert.equal(convert(34,conv,b,a,c,d),0);
  assert.equal(des.read16(b),'中\ufffd・―');
  assert.equal(cpu.u32(d),1);
  des.write16(b,'中丂・―');
  assert.equal(convert(38,conv,a,b,d),0);
  assert.equal(des.read8(a),'\xd6\xd0\xa3\xbf\xa1\xa4\xa1\xaa');
  assert.equal(cpu.u32(d),1);
});
