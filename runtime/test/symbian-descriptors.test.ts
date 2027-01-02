import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const a=RAM_BASE+0x100, b=a+0x100, c=b+0x100, ptr=c+0x100;

async function setup(){
  const cpu=await ArmCpu.create(await wasm);
  const des=new Descriptors(cpu);
  function call(ordinal:number,...args:number[]){
    for(let i=0;i<4;i++)cpu.reg(i,args[i]??0);
    return des.call(ordinal);
  }
  return {cpu,des,call};
}

test('Find scans borrowed suffixes up to the delimiter and still bounds failed searches',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf16(a,64);des.write16(a,'零::::\0😁/末尾'.padEnd(64,'尾'));
  des.initBuf16(b,8);des.write16(b,'::\0');
  const before=des.remainingBytes;
  assert.equal(call(1809,a,b),3);
  assert.ok(before-des.remainingBytes<40);
  assert.equal(call(2104,c,a,6),c);
  assert.equal(call(1809,c,b),-1);
  assert.equal(call(1808,c,a+8+6*2,2),0);
  assert.equal(call(1808,c,0,0),0);
  assert.throws(()=>call(1808,c,a+1,1),/未对齐/);
  des.initBuf8(b,8);des.write8(b,'xyzxyz');
  assert.equal(call(1720,b,b+9,3),1);
  assert.equal(call(1721,b,b),0);
  cpu.write(ptr,[122,122]);
  des.charge(des.remainingBytes-5);
  assert.throws(()=>call(1720,b,ptr,2),/超过预算/);
});

test('Mem::Swap validates both ranges before swapping unaligned records',async()=>{
  const {cpu,call}=await setup();
  cpu.write(a,[1,2,3,4,5,6,7]);
  assert.equal(call(521,a+1,a+4,3),0);
  assert.equal(call(521,a,a,6),0);
  assert.equal(call(521,0,0,0),0);
  assert.throws(()=>call(521,a,0,3),/越界/);
  assert.throws(()=>call(521,a,a+1,3),/范围/);
  assert.deepEqual([...cpu.read(a,7)],[1,5,6,7,2,3,4]);
});

test('User casing returns a single Unicode value even when full casing expands',async()=>{
  const {call}=await setup();
  for(const [upper,lower] of [['A','a'],['Ü','ü'],['中','中'],['𐐀','𐐨']]){
    assert.equal(call(672,upper.codePointAt(0)!),lower.codePointAt(0));
    assert.equal(call(676,lower.codePointAt(0)!),upper.codePointAt(0));
  }
  assert.equal(call(672,0x130),0x69);
  assert.equal(call(676,0xdf),0xdf);
  assert.equal(call(672,0xffffffff),0xffffffff);
});

test('Fill changes lengths only for the two-argument overload and rejects overflow before writing',async()=>{
  const {des,call}=await setup();
  des.initBuf8(a,4);des.initBuf16(b,4);
  call(747,a,0x141,3);call(955,b,0x4e2d,2);
  assert.equal(des.read8(a),'AAA');
  assert.equal(des.read16(b),'中中');
  call(746,a,0x20);call(954,b,0x20);
  assert.throws(()=>call(955,b,42,5),/长度/);
  assert.equal(des.read8(a),'   ');
  assert.equal(des.read16(b),'  ');
  call(751,a);call(959,b);
  assert.equal(des.read8(a),'');
  assert.equal(des.read16(b),'');
});

test('TrimAll keeps the first inner separator and TrimLeft/Right preserve the other end',async()=>{
  const {des,call}=await setup();
  for(const [w,trim,left,right,all] of [[1,751,777,783,775],[2,959,983,989,981]] as const){
    const body=w===1?'A\t \rB\u00a0 C':'\ufeff中\t \r文\u3000 C';
    const before='\n\t ',after='\u00a0\r';
    const run=(ordinal:number,text:string)=>{
      if(w===1){des.initBuf8(a,64);des.write8(a,text);}
      else{des.initBuf16(a,64);des.write16(a,text);}
      call(ordinal,a);
      return w===1?des.read8(a):des.read16(a);
    };
    assert.equal(run(left,before+body+after),body+after);
    assert.equal(run(right,before+body+after),before+body);
    assert.equal(run(trim,before+body+after),body);
    assert.equal(run(all,before+body+after),w===1?'A\tB\u00a0C':'\ufeff中\t文\u3000C');
    assert.equal(run(all,before+after),'');
    assert.equal(run(all,''),'');
  }
});

test('Swap checks both capacities and writability before changing either descriptor',async()=>{
  const {des,call}=await setup();
  des.initBuf8(a,4);des.initBuf8(b,2);
  des.write8(a,'abc');des.write8(b,'XY');
  assert.throws(()=>call(750,b,a),/长度/);
  assert.equal(des.read8(a),'abc');
  assert.equal(des.read8(b),'XY');
  des.write8(a,'z');
  call(750,a,b);
  assert.equal(des.read8(a),'XY');
  assert.equal(des.read8(b),'z');
  des.initBuf16(a,4);des.initBuf16(b,4);des.write16(a,'中文');
  call(1170,c,a+8,2);
  assert.throws(()=>call(958,a,c),/只读/);
  call(958,a,b);
  assert.equal(des.read16(a),'');
  assert.equal(des.read16(b),'中文');
});

test('Num and AppendNum take an unsigned register pair and a stack radix',async()=>{
  const {cpu,des,call}=await setup();
  cpu.reg(13,ptr);
  for(const [w,num,append] of [[1,740,779],[2,948,985]] as const){
    const read=()=>w===1?des.read8(a):des.read16(a);
    if(w===1)des.initBuf8(a,40);else des.initBuf16(a,40);
    cpu.u32(ptr,10);
    call(num,a,123,0xffffffff,0xffffffff);
    assert.equal(read(),'18446744073709551615');
    cpu.u32(ptr,16);
    call(append,a,123,0x123abc,0x80000000);
    assert.equal(read(),'184467440737095516158000000000123abc');
    cpu.u32(ptr,2);
    assert.throws(()=>call(append,a,0,0,1),/长度/);
    assert.equal(read(),'184467440737095516158000000000123abc');
    cpu.u32(ptr,0);
    assert.throws(()=>call(num,a),/进制/);
  }
});

test('MatchF and LocateF return original byte and UTF-16 offsets after folding',async()=>{
  const {des,call}=await setup();
  des.initBuf8(a,16);des.initBuf8(b,16);
  des.write8(a,'FÉ.eXe');des.write8(b,'*.e?E');
  assert.equal(call(1731,a,b),2);
  assert.equal(call(1734,a,101),1);
  assert.equal(call(1716,a,69),5);
  des.initBuf16(a,32);des.initBuf16(b,16);
  des.write16(a,'İ中文📁.SiSx');des.write16(b,'*.si?X');
  assert.equal(call(1820,a,b),5);
  assert.equal(call(1823,a,115),6);
  assert.equal(call(1804,a,83),8);
  des.write16(b,'*.sis');
  assert.equal(call(1820,a,b),-1);
  des.write16(a,'');des.write16(b,'*');
  assert.equal(call(1820,a,b),0);
  assert.equal(call(1823,a,65),-1);
});

test('TRealFormat Num and AppendNum respect stack arguments, rounding, grouping and width',async()=>{
  const {cpu,des,call}=await setup();
  const bits=new DataView(new ArrayBuffer(8));
  cpu.reg(13,ptr);cpu.u32(ptr,b);
  function number(ordinal:number,value:number){
    bits.setFloat64(0,value,true);
    return call(ordinal,a,0xdeadbeef,bits.getUint32(0,true),bits.getUint32(4,true));
  }
  for(const [w,num,append] of [[1,741,780],[2,949,986]] as const){
    const read=()=>w===1?des.read8(a):des.read16(a);
    if(w===1)des.initBuf8(a,48);else des.initBuf16(a,48);
    const off=w===1?0:3;
    assert.equal(call(164+off,b,16,2),b);
    assert.deepEqual([0,4,8,12,16,20].map(n=>cpu.u32(b+n)),[1,16,2,46,44,1]);
    assert.equal(number(num,-1234.125),9);
    assert.equal(read(),'-1,234.13');
    cpu.u32(b+12,44);cpu.u32(b+16,32);
    assert.equal(number(append,999.999),17);
    assert.equal(read(),'-1,234.13'+'1 000,00');
    cpu.u32(b,1|0x08000000);
    assert.equal(number(num,1234.5),7);
    assert.equal(read(),'1234,50');
    call(165+off,b);
    assert.deepEqual([0,4,8].map(n=>cpu.u32(b+n)),[3,20,0]);
    assert.equal(number(num,1.25e-6),8);
    assert.equal(read(),'1.25E-06');
    call(163+off,b,8);
    assert.equal(number(num,12.3456789),8);
    assert.equal(read(),'12.34568');
    cpu.u32(b,2);cpu.u32(b+8,1);
    assert.equal(number(num,9.99),7);
    assert.equal(read(),'1.0E+01');
    assert.equal(number(num,Infinity),-9);
    assert.equal(read(),'Inf');
    assert.equal(number(num,NaN),-6);
    assert.equal(read(),'NaN');
    call(164+off,b,4,2);
    assert.equal(number(num,42.5),-9);
    assert.equal(read(),'Inf');
    call(164+off,b,49,3);
    assert.equal(number(append,1),-2);
    assert.equal(read(),'Inf');
    assert.equal(number(num,1),-2);
    assert.equal(read(),'');
  }
});

test('TLex exposes all four e32std.h pointers, skips tokens and preserves internal marks',async()=>{
  const {cpu,des,call}=await setup();
  for(const [w,delta] of [[1,0],[2,206]] as const){
    const text=(w===1?'\t ':'\u3000 ')+'UC6\r\n-42';
    const data=b+8;
    if(w===1){des.initBuf8(b,16);des.write8(b,text);}
    else{des.initBuf16(b,16);des.write16(b,text);}
    cpu.fill(a,255,20);
    call(813+delta,a);
    assert.deepEqual([...cpu.read(a,16)],Array(16).fill(0));
    assert.equal(cpu.u32(a+16),0xffffffff);
    call(810+delta,a,b);
    assert.deepEqual([0,4,8,12].map(n=>cpu.u32(a+n)),[data,data,data+text.length*w,data]);
    call(791+delta,a);assert.equal(cpu.u32(a),data);
    call(792+delta,a,c);assert.equal(cpu.u32(c),data+2*w);
    call(791+delta,a);assert.equal(cpu.u32(a),data+5*w);
    call(812+delta,a);assert.equal(cpu.u32(a),data+7*w);
    assert.equal(call(804+delta,a,c),0);
    assert.equal(cpu.u32(c)|0,-42);
    assert.equal(cpu.u32(a),cpu.u32(a+8));
    assert.equal(cpu.u32(a+4),data);
    assert.equal(cpu.u32(a+12),data);
    call(791+delta,a);assert.equal(cpu.u32(a),cpu.u32(a+8));
    cpu.u32(a,data-1);
    assert.throws(()=>call(812+delta,a),/游标/);
  }
});

test('TLex Peek/Get preserve embedded NUL and walk one code unit at a time',async()=>{
  const {cpu,des,call}=await setup();
  for(const [w,delta,peek] of [[1,0,1642],[2,206,1743]] as const){
    const text=w===1?'ÿ\0A':'中\0𐐀';
    if(w===1){des.initBuf8(b,8);des.write8(b,text);}
    else{des.initBuf16(b,8);des.write16(b,text);}
    call(814+delta,a);
    assert.equal(call(peek,a),0);
    assert.equal(call(793+delta,a),0);
    call(810+delta,a,b);
    assert.throws(()=>call(808+delta,a),/游标/);
    for(let i=0;i<text.length;i++){
      assert.equal(call(peek,a),text.charCodeAt(i));
      assert.equal(call(peek+1,a),i);
      assert.equal(call(793+delta,a),text.charCodeAt(i));
      assert.equal(call(peek+1,a),i+1);
    }
    assert.equal(call(peek,a),0);
    assert.equal(call(793+delta,a),0);
    call(795+delta,a);
    assert.equal(call(peek+1,a),text.length);
    assert.throws(()=>call(794+delta,a,1),/游标/);
    call(808+delta,a);
    assert.equal(call(peek,a),text.charCodeAt(text.length-1));
    call(794+delta,a,1-text.length);
    call(795+delta,a);
    assert.equal(cpu.u32(a),b+8+w);
    assert.equal(cpu.u32(a+12),b+8);
  }
});

test('TLex returns borrowed token and remainder descriptors, preserving the internal mark',async()=>{
  const {cpu,des,call}=await setup();
  for(const [w,delta,token] of [[1,0,1636],[2,206,1737]] as const){
    const text=w===1?'  UC\ttext ':'  UC\t影音 ';
    const data=b+8,read=()=>w===1?des.read8(c):des.read16(c);
    if(w===1){des.initBuf8(b,16);des.write8(b,text);}
    else{des.initBuf16(b,16);des.write16(b,text);}
    call(810+delta,a,b);
    call(789+delta,a,2,ptr); // SkipAndMark updates an external mark.
    const mark=cpu.u32(ptr);
    assert.equal(mark,data+w*2);
    call(794+delta,a,2);
    assert.equal(call(token+2,a,mark),2);
    assert.equal(call(token+3,a,mark),2);
    assert.equal(call(token,c,a,mark),c);
    assert.equal(cpu.u32(c+4),mark);
    assert.equal(read(),'UC');
    call(token+1,c,a);
    assert.equal(read(),'  UC');
    call(token+4,c,a,mark);
    assert.equal(read(),text.slice(2));
    call(token+5,c,a);
    assert.equal(read(),text);
    call(token+8,c,a);
    assert.equal(read(),text.slice(4));
    call(790+delta,a,mark);
    assert.equal(cpu.u32(a),mark);
    for(const expected of ['UC',text.slice(5,-1),'']){
      assert.equal(call(811+delta,c,a),c);
      assert.equal(read(),expected);
      assert.equal(cpu.u32(a+12),data);
    }
    assert.equal(cpu.u32(a),cpu.u32(a+8));
    for(const bad of [data-w,data+text.length*w+1]){
      assert.throws(()=>call(790+delta,a,bad),/标记/);
      assert.throws(()=>call(token,c,a,bad),/标记/);
      assert.throws(()=>call(token+2,a,bad),/标记/);
    }
    assert.throws(()=>call(789+delta,a,1,ptr),/游标/);
    assert.equal(cpu.u32(ptr),mark);
    if(w===2)assert.throws(()=>call(token+3,a,data+1),/标记/);
  }
});

test('TLex integers honor result width, radix and caller bounds without partial writes',async()=>{
  const {cpu,des,call}=await setup();
  for(const [w,delta] of [[1,0],[2,206]] as const){
    const parse=(n:number,text:string,base=10,limit=0)=>{
      if(w===1){des.initBuf8(b,32);des.write8(b,text);}
      else{des.initBuf16(b,32);des.write16(b,text);}
      call(810+delta,a,b);
      cpu.fill(c,0x77,12);
      const status=call(n+delta,a,c,base,limit);
      if(status){
        assert.equal(cpu.u32(a),b+8);
        assert.ok(cpu.read(c,12).every(x=>x===0x77));
      }
      return status;
    };
    assert.equal(parse(798,'-128'),0);
    assert.equal(cpu.u32(c),0x77777780);
    assert.equal(parse(798,'128'),-9);
    assert.equal(parse(803,'ff!',16),0);
    assert.equal(cpu.u32(c),0x777777ff);
    assert.equal(cpu.u32(a),b+8+w*2);
    assert.equal(parse(803,'100',16),-9);
    assert.equal(parse(806,'-32768'),0);
    assert.equal(cpu.u32(c),0x77778000);
    assert.equal(parse(807,'FFFF',16),0);
    assert.equal(cpu.u32(c),0x7777ffff);
    assert.equal(parse(807,'65536'),-9);
    assert.equal(parse(787,'-100',99),0);
    assert.equal(cpu.u32(c)|0,-100);
    assert.equal(parse(787,'100',99),-9);
    assert.equal(parse(788,'1010',2,10),0);
    assert.equal(cpu.u32(c),10);
    assert.equal(parse(788,'1011',2,10),-9);
    assert.equal(parse(788,'2',2,10),-2);
    assert.equal(parse(788,'1',0,10),-6);
    assert.equal(parse(797,'FFFFFFFFFFFFFFFF',16),0);
    assert.equal(cpu.u32(c),0xffffffff);
    assert.equal(cpu.u32(c+4),0xffffffff);
    assert.equal(cpu.u32(c+8),0x77777777);
    assert.equal(parse(797,'10000000000000000',16),-9);
    cpu.u32(ptr,1);cpu.u32(ptr+4,1);
    assert.equal(parse(785,'100000001',16,ptr),0);
    assert.equal(cpu.u32(c+4),1);
    assert.equal(parse(785,'100000002',16,ptr),-9);
    assert.equal(parse(786,'-4294967298',ptr),0);
    assert.equal(cpu.u32(c+4)|0,-2);
    assert.equal(parse(786,'-4294967299',ptr),-9);
  }
});

test('TLex returns a code unit offset and reads signed 64-bit timestamps without rounding',async()=>{
  const {cpu,des,call}=await setup();
  for(const [delta,offset] of [[0,1643],[206,1744]] as const){
    const parse=(text:string)=>{
      if(delta){des.initBuf16(b,32);des.write16(b,text);}
      else{des.initBuf8(b,32);des.write8(b,text);}
      call(810+delta,a,b);
      cpu.fill(c,0xff,8);
      const status=call(796+delta,a,c);
      const value=(BigInt(cpu.u32(c+4)|0)<<32n)+BigInt(cpu.u32(c));
      return [status,call(offset,a),value];
    };
    assert.deepEqual(parse('63966888000000001\n'),[0,17,63966888000000001n]);
    assert.deepEqual(parse('+9223372036854775807!'),[0,20,(1n<<63n)-1n]);
    assert.deepEqual(parse('-9223372036854775808'),[0,20,-(1n<<63n)]);
    for(const text of ['9223372036854775808','-9223372036854775809'])
      assert.deepEqual(parse(text),[-9,0,-1n]);
    assert.deepEqual(parse('-'),[-2,0,-1n]);
    cpu.u32(a,cpu.u32(a+8)+1);
    assert.throws(()=>call(offset,a),/游标/);
  }
});

test('TLex Val handles signed decimals, alternate points, partial exponents and float range errors',async()=>{
  const {cpu,des,call}=await setup();
  for(const [w,delta] of [[1,0],[2,206]] as const){
    const parse=(text:string,ordinal=799,point=0)=>{
      if(w===1){des.initBuf8(b,64);des.write8(b,text);}
      else{des.initBuf16(b,64);des.write16(b,text);}
      call(810+delta,a,b);
      cpu.fill(c,0x55,8);
      const result=call(ordinal+delta,a,c,point);
      const bytes=cpu.read(c,8),bits=new DataView(bytes.buffer,bytes.byteOffset);
      return [result,(cpu.u32(a)-(b+8))/w,ordinal>=801?bits.getFloat32(0,true):bits.getFloat64(0,true)];
    };
    assert.deepEqual(parse('-12.50E-2!'),[0,9,-0.125]);
    assert.deepEqual(parse('+.5e+bad'),[0,3,0.5]);
    assert.deepEqual(parse('3,125',800,44),[0,5,3.125]);
    assert.deepEqual(parse('1,75',802,44),[0,4,1.75]);
    assert.equal(cpu.u32(c+4),0x55555555);
    assert.deepEqual(parse('0.000000000000000000000025e24'),[0,29,25]);
    assert.deepEqual(parse('9e999'),[-9,5,Infinity]);
    assert.deepEqual(parse('1e-99',801),[-10,5,0]);
    for(const bad of ['','+','-.',' 3','x1']){
      assert.deepEqual(parse(bad).slice(0,2),[-2,0]);
      assert.deepEqual([...cpu.read(c,8)],Array(8).fill(0x55));
    }
  }
});

test('ZeroTerminate writes exactly one spare unit and preserves descriptor length and embedded NULs',async()=>{
  const {cpu,des,call}=await setup();
  for(const [width,terminate,ptrZ,text] of [[1,734,749,'A\0\xff'],[2,942,957,'中\0📱']] as const){
    cpu.fill(a,0xa5,64);
    const capacity=text.length+1;
    if(width===1){des.initBuf8(a,capacity);des.write8(a,text);}
    else{des.initBuf16(a,capacity);des.write16(a,text);}
    const data=a+8,end=data+text.length*width;
    const before=cpu.read(a,end-a).slice();
    for(const ordinal of [terminate,ptrZ]){
      cpu.fill(end,0xa5,2*width);
      assert.equal(call(ordinal,a),ordinal===terminate?0:data);
      assert.deepEqual(cpu.read(a,end-a),before);
      assert.deepEqual(cpu.read(end,width),new Uint8Array(width));
      assert.deepEqual(cpu.read(end+width,width),new Uint8Array(width).fill(0xa5));
      assert.equal(width===1?des.read8(a):des.read16(a),text);
      assert.equal(cpu.u32(a+4),capacity);
    }
  }
});

test('ZeroTerminate and PtrZ honor writable aliases, reject full buffers and never grow the backing HBufC',async()=>{
  const {cpu,call}=await setup();
  for(const [width,terminate,ptrZ,alias,readOnly] of [[1,734,749,817,1033],[2,942,957,1028,1170]] as const){
    for(const length of [0,2]){
      cpu.fill(ptr,0x55,24);
      cpu.u32(ptr,length);
      const end=ptr+4+length*width;
      call(alias,a,ptr,length);
      const original=cpu.read(ptr,24).slice();
      for(const ordinal of [terminate,ptrZ]){
        assert.throws(()=>call(ordinal,a),/长度/);
        assert.deepEqual(cpu.read(ptr,24),original);
        assert.equal(cpu.u32(a),0x40000000|length);
      }
      call(alias,a,ptr,length+1);
      assert.equal(call(terminate,a),0);
      assert.equal(cpu.u32(ptr),length);
      assert.equal(cpu.u32(a),0x40000000|length);
      assert.deepEqual(cpu.read(end,width),new Uint8Array(width));
      assert.equal(call(ptrZ,a),ptr+4);
      call(readOnly,b,ptr+4,length);
      assert.throws(()=>call(terminate,b),/只读/);
    }
  }
});

test('CHARCONV ASCII counts only replacements in the converted prefix',async()=>{
  const {des,cpu}=await setup();
  des.initBuf16(a,8);des.write16(a,'A中\0尾');des.initBuf8(b,3);
  assert.equal(des.ascii(b,a,true,ptr),1);
  assert.equal(des.read8(b),'A?\0');
  assert.equal(cpu.u32(ptr),1);
  des.write8(b,'a\xff');
  assert.equal(des.ascii(a,b,false),0);
  assert.equal(des.read16(a),'a\ufffd');
  des.write16(a,'a😄');
  assert.equal(des.toUtf8(b,a,ptr),2);
  assert.equal(cpu.u32(ptr),0);
});

test('CHARCONV preserves UTF-8 boundaries and returns unread bytes or UTF-16 units',async()=>{
  const {des}=await setup();
  const text='中\0😄',raw=Buffer.from(text).toString('latin1');
  des.initBuf8(a,16);des.write8(a,raw);
  des.initBuf16(b,3);
  assert.equal(des.fromUtf8(b,a),4);
  assert.equal(des.read16(b),'中\0');
  des.initBuf16(b,4);
  assert.equal(des.fromUtf8(b,a),0);
  assert.equal(des.read16(b),text);
  des.initBuf8(c,7);
  assert.equal(des.toUtf8(c,b),2);
  assert.equal(des.read8(c),raw.slice(0,4));
  des.initBuf8(c,8);
  assert.equal(des.toUtf8(c,b),0);
  assert.equal(des.read8(c),raw);
  des.write8(a,raw.slice(0,-1));
  assert.equal(des.fromUtf8(b,a),3);
  des.write8(a,'\xf0\x9f');
  assert.equal(des.fromUtf8(b,a),-20);
  des.write8(a,'\xe4\x21\x21');
  assert.equal(des.fromUtf8(b,a),-20);
});

test('EUSER builds a TPtrC8 and widens bytes without UTF-8 conversion',async()=>{
  const {cpu,des,call}=await setup();
  cpu.write(ptr,[0x41,0xe9,0,0xff]);
  assert.equal(call(595,ptr),2);
  assert.equal(call(1033,a,ptr,4),a);
  assert.equal(cpu.u32(a),0x10000004);
  assert.equal(cpu.u32(a+4),ptr);
  assert.equal(des.read8(a),'Aé\0ÿ');
  for(const constructor of [81,85]){
    assert.equal(call(constructor,b,6),b);
    assert.equal(cpu.u32(b),0x30000000);
    assert.equal(cpu.u32(b+4),6);
    call(952,b,a);
    assert.equal(des.read16(b),'Aé\0ÿ');
    cpu.u16(b+16,0xff);
    assert.equal(call(957,b),b+8);
    assert.equal(cpu.u16(b+16),0);
    assert.equal(cpu.u32(b),0x30000004);
    assert.equal(call(596,b+8),2);
    assert.equal(call(1806,b,1),b+10);
    assert.equal(call(1807,b),b+8);
  }
  assert.throws(()=>des.write8(a,'x'),/只读/);
  assert.equal(call(0xffffffff),undefined);
});

test('EUSER preserves UTF-16 code units, inline literals and pointer aliases',async()=>{
  const {cpu,des,call}=await setup();
  const text='\ufeff你好🍐\ud800';
  des.initBuf16(a,16);
  des.write16(a,text);
  assert.equal(cpu.u32(a),0x30000006);
  assert.equal(call(596,call(957,a)!),text.length);
  call(1169,b,a+8);
  assert.equal(des.read16(b),text);
  call(1170,c,a+8,4);
  assert.equal(des.read16(c),text.slice(0,4));
  call(124,ptr,b,16);
  assert.equal(cpu.u32(ptr),6);
  assert.equal(des.read16(ptr),text);
  call(1028,c,ptr,16);
  assert.equal(cpu.u32(c),0x40000006);
  des.write16(c,'新值');
  assert.equal(des.read16(ptr),'新值');
  assert.equal(cpu.u32(ptr),2);
  call(1027,c,a+8,4,16);
  des.write16(c,'旧字');
  assert.equal(des.read16(b),'旧字'+text.slice(2));
  assert.equal(cpu.u32(c),0x20000002);
  assert.equal(cpu.u32(a),0x30000006);
  call(1172,c);
  assert.equal(des.read16(c),'');
  assert.equal(call(1807,c),0);
});

test('TBuf8, TPtr8, PtrZ, signed numeric formatting and descriptor edits',async()=>{
  const {cpu,des,call}=await setup();
  cpu.fill(ptr,255,32);
  call(815,a,ptr,32);
  assert.deepEqual([0,4,8].map(n=>cpu.u32(a+n)),[0x20000000,32,ptr]);
  des.write8(a,'abc');
  call(758,a,68);
  assert.equal(call(749,a),ptr);
  assert.deepEqual([...cpu.read(ptr,6)],[97,98,99,68,0,255]);
  call(1468,b,10);
  call(778,b,0xaaaa,0xfffffffe,0xffffffff);
  assert.equal(des.read8(b),'-2');
  call(760,a,b);
  assert.equal(des.read8(a),'abcD-2');
  call(2109,c,a,2,2);
  assert.equal(des.read8(c),'cD');
  call(768,a,0,c);
  assert.equal(des.read8(a),'cDabcD-2');
  call(765,a,2,99);
  assert.equal(des.read8(a),'cD');
  des.initBuf16(c,6);
  des.write16(c,'xé中');
  call(745,a,c);
  assert.deepEqual([...cpu.read(ptr,3)],[120,233,1]);
  call(755,a,5);
  assert.equal(des.read8(a),'\0'.repeat(5));
  call(752,a);
  assert.equal(des.read8(a),'');
});

test('Locate and Compare use bounded unsigned code units, including NUL and empty views',async()=>{
  const {cpu,des,call}=await setup();
  for(const [width,locate,reverse,compare,view] of [[1,1729,1715,1733,1033],[2,1818,1803,1822,1170]]){
    const unit=width===1?0xff:0xd800;
    const text=String.fromCharCode(unit,0,unit);
    if(width===1){
      des.initBuf8(a,8);des.initBuf8(b,8);des.write8(a,text);des.write8(b,'\xff\0\x80');
    }else{
      des.initBuf16(a,8);des.initBuf16(b,8);des.write16(a,text);des.write16(b,'\ud800\0\u00ff');
    }
    assert.equal(call(locate,a,unit),0);
    assert.equal(call(locate,a,0),1);
    assert.equal(call(reverse,a,unit),2);
    assert.equal(call(locate,a,0x1ff),-1);
    assert.equal(call(compare,a,b),1);
    assert.equal(call(compare,b,a),-1);
    call(view,c,a+8,2);
    assert.equal(call(compare,c,a),-1);
    assert.equal(call(reverse,c,unit),0);
    call(view,c,0,0);
    assert.equal(call(locate,c,0),-1);
    assert.equal(call(compare,c,c),0);
    cpu.u32(c,0x10000001);
    assert.throws(()=>call(compare,c,a),/越界/);
  }
});

test('TDesC slices use hidden result storage and preserve exact comparisons',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf16(a,32);
  des.write16(a,'Test');
  call(2104,b,a,2);
  assert.equal(cpu.u32(b+4),a+12);
  assert.equal(des.read16(b),'st');
  call(2106,c,a,99);
  assert.equal(call(1822,c,a),0);
  call(2107,c,a,2);
  assert.equal(call(1822,c,b),0);
  call(2105,c,a,1,2);
  assert.equal(call(1809,a,c),1);
  assert.equal(call(1818,a,0x54),0);
  call(968,a,a);
  assert.equal(des.read16(a),'TestTest');
  call(972,a,0,4);
  call(990,a);
  assert.equal(des.read16(a),'TEST');
  call(960,a);
  assert.equal(des.read16(a),'');
});

test('EUSER file matching and fixed-width number conversion',async()=>{
  const {des,call}=await setup();
  des.initBuf16(a,32);
  des.initBuf16(b,32);
  des.write16(a,'file.txt');
  for(const [pattern,expected] of [['*.txt',4],['*i?e*',1],['fi*e.*t',0],['*',0],['file',-1],['**f?le.z*',-1]] as const){
    des.write16(b,pattern);
    assert.equal(call(1816,a,b),expected);
  }
  call(941,a,0x123abc,16,8);
  assert.equal(des.read16(a),'00123abc');
  call(946,a,0xdeaf,16,2);
  assert.equal(des.read16(a),'00123abcDE');
  assert.throws(()=>call(941,a,0x123abc,16,0xffffffff),/长度/);
});

test('EUSER TDes16::Format consumes AAPCS register words before stack words',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf16(a,100);
  des.initBuf16(b,100);
  des.write16(b,'%c:\\private\\%x\\Import\\app.bin');
  assert.equal(call(973,a,b,67,0xa0000bcd),a);
  assert.equal(des.read16(a),'C:\\private\\a0000bcd\\Import\\app.bin');
  cpu.reg(13,ptr);
  cpu.u32(ptr,0x80000000);
  cpu.u32(ptr+4,0xffffffff);
  cpu.u32(ptr+8,0x4e2d);
  des.write16(b,'%% %08x %X %d %u %c');
  call(973,a,b,0xabc,0xcafe);
  assert.equal(des.read16(a),'% 00000abc CAFE -2147483648 4294967295 中');
  des.write16(b,' %s');
  des.initBuf16(c,10);
  des.write16(c,'文字\0尾');
  call(936,a,b,c+8);
  assert.ok(des.read16(a).endsWith(' 文字'));
});

test('TDes8 formatting distinguishes descriptors from zero-terminated strings and pads to exact widths',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf8(a,64);
  des.initBuf8(b,64);
  des.initBuf8(c,12);
  des.write8(c,'AB\0CD');
  des.write8(b,'%S/%s/%%');
  call(767,a,b,c,c+8);
  assert.equal(des.read8(a),'AB\0CD/AB/%');
  des.write8(b,'%-5s/%=~5s/%+_4d/%3S');
  cpu.reg(13,ptr);
  cpu.u32(ptr,9);
  cpu.u32(ptr+4,c);
  call(767,a,b,c+8,c+8);
  assert.equal(des.read8(a),'AB   /~AB~~/___9/AB\0');
  des.write8(b,' %0*X');
  call(728,a,b,5,0xab);
  assert.ok(des.read8(a).endsWith(' 000AB'));
  des.write8(b,'[%S]');
  const before=des.read8(a);
  call(767,a,b,a);
  assert.equal(des.read8(a),'['+before+']');
});

function real(value:number){
  const bits=new DataView(new ArrayBuffer(8));
  bits.setFloat64(0,value,true);
  return [bits.getUint32(0,true),bits.getUint32(4,true)];
}

test('TDes::Format %g consumes aligned TReal arguments and grows narrow fields',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf8(a,64);
  des.initBuf8(b,64);
  des.write8(b,'%g');
  // UC 8.5 formats zero on exit. r2/r3 hold the double, not a pointer.
  assert.equal(call(767,a,b,0,0),a);
  assert.equal(des.read8(a),'0');
  call(767,a,b,...real(-12.34567));
  assert.equal(des.read8(a),'-12.34567');
  cpu.reg(13,ptr);
  des.write8(b,'%u:%2g/%u');
  [...real(1.25e-6),42].forEach((word,i)=>cpu.u32(ptr+i*4,word));
  call(767,a,b,7,0xdeadbeef);
  assert.equal(des.read8(a),'7:1.25E-06/42');
  des.initBuf16(a,64);
  des.initBuf16(b,64);
  des.write16(b,'%8g %g');
  // A va_list starting on an odd word skips padding before its first TReal.
  [0xdeadbeef,...real(2.5),...real(1e123)].forEach((word,i)=>cpu.u32(ptr+4+i*4,word));
  call(933,a,b,ptr+4);
  assert.equal(des.read16(a),'     2.5 1E+123');
  des.initBuf16(a,4);
  des.write16(a,'keep');
  des.write16(b,'%g');
  assert.throws(()=>call(973,a,b,...real(12345)),/输出长度/);
  assert.equal(des.read16(a),'keep');
});

test('TDes precision handles UC and QQ size, speed and percentage fields',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf8(a,100);
  des.initBuf8(b,64);
  for(const [pattern,value,expected] of [
    ['%.1fk',0,'0.0k'],['%.2fKB',12.125,'12.13KB'],['%.2lf%%',95.875,'95.88%'],
    ['%4.2fK/s',123.25,'123.25K/s'],['%8.2f',-1.25,'   -1.25'],['%.3f Kb',1.5,'1.500 Kb'],
    ['%.0f',12.5,'13'],['%f',1234.5,'1,234.500000'],['%.1e',9.99,'1.0E+01'],
    ['%.2e',1e-105,'1.00E-105'],['%.2g',1.2345,'1.2345'],
  ] as const){
    des.write8(b,pattern);
    call(767,a,b,...real(value));
    assert.equal(des.read8(a),expected,pattern);
  }
  des.initBuf16(a,96);
  des.initBuf16(b,64);
  des.initBuf16(c,8);
  des.write16(c,'流量');
  des.write16(b,'%.1fM %S, %.1fM %S');
  cpu.reg(13,ptr);
  [c,0xdeadbeef,...real(2.875),c].forEach((v,i)=>cpu.u32(ptr+4*i,v));
  call(973,a,b,...real(1.5));
  assert.equal(des.read16(a),'1.5M 流量, 2.9M 流量');
});

test('dynamic Format precision consumes TInt before aligned values and respects string lengths',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf8(a,96);
  des.initBuf8(b,64);
  des.initBuf8(c,12);
  des.write8(c,'AB\0CD');
  des.write8(b,'%.3s/%6.2S');
  call(767,a,b,c+8,c);
  assert.equal(des.read8(a),'AB\0/    AB');
  des.write8(b,'/%.*S/%.*s/%.0s');
  [99,c,3,c+8,0].forEach((v,i)=>cpu.u32(ptr+4*i,v));
  call(736,a,b,ptr,0);
  assert.equal(des.read8(a),'AB\0/    AB/AB\0CD/AB\0/');
  const end=RAM_BASE+cpu.size;
  cpu.write(end-2,[88,89]);
  des.write8(b,'%.2s');
  call(767,a,b,end-2);
  assert.equal(des.read8(a),'XY');
  cpu.reg(13,ptr);
  des.write8(b,' %.*f/%u');
  [...real(-2.25),66].forEach((v,i)=>cpu.u32(ptr+i*4,v));
  call(728,a,b,2,0xdeadbeef);
  assert.equal(des.read8(a),'XY -2.25/66');
  des.initBuf16(a,96);
  des.initBuf16(b,64);
  des.initBuf16(c,8);
  des.write16(c,'单位');
  des.write16(b,'%*.*f%.*S');
  [8,2,0xdeadbeef,...real(1.125),1,c].forEach((v,i)=>cpu.u32(ptr+4+i*4,v));
  call(933,a,b,ptr+4);
  assert.equal(des.read16(a),'    1.13单');
  des.write16(b,'/%.*f');
  [0xffffffff,...real(0.5)].forEach((v,i)=>cpu.u32(ptr+4+i*4,v));
  call(944,a,b,ptr+4,0);
  assert.equal(des.read16(a),'    1.13单/0.500000');
});

test('TDes integer selectors consume precision and align long values without losing the next argument',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf16(a,100);
  des.initBuf16(b,64);
  des.write16(b,'%.*Ld/%lX/%U/%o/%B/%I/%C');
  cpu.reg(13,ptr);
  [0xfffffffe,0xffffffff,0x0123abcd,1,42,8,6,0xfffffffd,0x6587].forEach((v,i)=>cpu.u32(ptr+4*i,v));
  call(973,a,b,4,0xdeadbeef);
  assert.equal(des.read16(a),'-2/10123ABCD/42/10/110/-3/文');
});

test('EUSER FormatList and AppendFormatList load words via guest va_list',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf16(a,64);
  des.initBuf16(b,64);
  des.write16(a,'Log ');
  des.write16(b,'Phone UID: %x');
  cpu.u32(ptr,0x200000a1);
  call(944,a,b,ptr,c);
  assert.equal(des.read16(a),'Log Phone UID: 200000a1');
  des.write16(b,'%X %d');
  cpu.u32(ptr+4,0xffffffff);
  call(933,a,b,ptr);
  assert.equal(des.read16(a),'200000A1 -1');
  assert.throws(()=>call(933,a,b,ptr+1),/参数未对齐/);
  des.initBuf8(a,12);
  des.initBuf8(b,16);
  des.write8(b,'%X');
  call(725,a,b,ptr);
  assert.throws(()=>call(736,a,b,ptr,c),/溢出回调/);
  assert.equal(des.read8(a),'200000A1');
  des.write8(b,'%d');
  call(736,a,b,ptr+4,0);
  assert.equal(des.read8(a),'200000A1-1');
});

test('Format rejects unsupported selectors and output overflow before writing',async()=>{
  const {cpu,des,call}=await setup();
  des.initBuf16(a,5);
  des.write16(a,'keep');
  des.initBuf16(b,100);
  for(const [pattern,reason] of [
    ['%n',/不支持的格式 %n/],['bad%',/缺少转换符/],['%0d',/缺少字段宽度/],
    ['%999999999d',/输出长度/],['%*x',/输出长度/],['%u',/输出长度/],
    ['12345%%',/输出长度/],
    ['%.',/精度/],['%.f',/精度/],['%.2',/缺少转换符/],['%.2n',/不支持的格式 %\.2n/],
    ['%.999999999999S',/精度/],['%.999999f',/精度/],['%.6f',/输出长度/],
  ] as const){
    des.write16(b,pattern);
    assert.throws(()=>call(973,a,b,0xffffffff),reason);
    assert.equal(des.read16(a),'keep');
  }
  des.write16(b,'%.*f');
  assert.throws(()=>call(973,a,b,0x7fffffff),/精度/);
  assert.throws(()=>call(973,a,b,0xfffffffe),/精度/);
  assert.equal(des.read16(a),'keep');
  des.write16(b,'xx');
  assert.throws(()=>call(936,a,b),/输出长度/);
  assert.equal(des.read16(a),'keep');
  cpu.reg(13,ptr);
  des.initBuf16(a,64);
  des.write16(b,'%d'.repeat(41));
  assert.throws(()=>call(973,a,b),/转换项超过/);
});

test('descriptor overflow and malformed data are rejected without truncating or overrunning RAM',async()=>{
  const {cpu,des,call}=await setup();
  const end=RAM_BASE+cpu.size;
  des.initBuf8(a,2);
  des.write8(a,'ok');
  cpu.write(a+10,[0x7f]);
  assert.throws(()=>call(749,a),/长度/);
  assert.throws(()=>call(782,a,0xffffffff),/长度/);
  assert.throws(()=>des.write8(a,'long'),/长度/);
  assert.equal(des.read8(a),'ok');
  assert.equal(cpu.read(a+10,1)[0],0x7f);
  assert.throws(()=>call(1170,b,ptr+1,1),/对齐/);
  assert.throws(()=>call(1033,b,end-2,3),/越界/);
  assert.throws(()=>call(816,b,ptr,3,2),/长度/);
  assert.throws(()=>call(1718,a,2),/长度/);
  cpu.u32(b,0xf0000000);
  assert.throws(()=>des.read16(b),/类型/);
  cpu.u16(end-2,0x4141);
  assert.throws(()=>call(595,end-2),/结束符/);
  assert.throws(()=>call(596,end-2),/结束符/);
  assert.throws(()=>des.initBuf16(end-8,1),/越界/);
  assert.equal(cpu.u16(end-2),0x4141);
});

test('TLex::Assign accepts NUL terminated 8 and 16 bit input with in-place cursors',async()=>{
  const {call,cpu}=await setup();
  for(const [n,width] of [[809,1],[1015,2]]){
    cpu.write(ptr,Buffer.from('  7\0tail',width===1?'ascii':'utf16le'));
    assert.equal(call(n,a,ptr),a);
    assert.deepEqual([0,4,8,12].map(offset=>cpu.u32(a+offset)),[ptr,ptr,ptr+3*width,ptr]);
    call(width===1?812:1018,a);
    assert.equal(cpu.u32(a),ptr+2*width);
  }
});
