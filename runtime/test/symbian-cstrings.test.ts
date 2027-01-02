import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {Descriptors} from '../src/core/symbian/descriptors';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const stack=RAM_BASE+0x100,src=stack+0x200,dst=src+0x200,format=dst+0x200;

async function setup(){
  const cpu=await ArmCpu.create(await wasm,2*1024*1024);
  const des=new Descriptors(cpu);
  const end=RAM_BASE+cpu.size;
  cpu.reg(13,stack);
  function write(p:number,value:string,w:1|2=1){
    cpu.write(p,Buffer.from(value+'\0',w===1?'latin1':'utf16le'));
  }
  function read(p:number,n:number,w:1|2=1){
    return Buffer.from(cpu.read(p,n*w)).toString(w===1?'latin1':'utf16le');
  }
  function sprintf(template:string,...args:number[]){
    write(format,template);
    cpu.reg(0,dst);cpu.reg(1,format);
    args.forEach((v,i)=>i<2?cpu.reg(i+2,v):cpu.u32(stack+(i-2)*4,v));
    return des.sprintf(dst,format);
  }
  return {cpu,des,end,write,read,sprintf};
}

test('ESTLIB substring and character searches return byte addresses before the first terminator',async()=>{
  const {des,write}=await setup();
  write(src,'ab\xffab\0ignore');
  write(dst,'\xffa');
  assert.equal(des.findString(src,dst,'substring'),src+2);
  assert.equal(des.findString(src,97,'first'),src);
  assert.equal(des.findString(src,97,'last'),src+3);
  assert.equal(des.findString(src,-1,'last'),src+2);
  assert.equal(des.findString(src,0,'first'),src+5);
  write(dst,'ignore');
  assert.equal(des.findString(src,dst,'substring'),0);
  write(dst,'');
  assert.equal(des.findString(src,dst,'substring'),src);
});

test('ESTLIB sprintf consumes r2, r3 and stack words, preserving signs, widths and raw bytes',async()=>{
  const {cpu,write,read,sprintf}=await setup();
  write(src,'\x80\xff\0ignore');
  cpu.fill(dst,0x7f,128);
  const result=sprintf('%% %05d %2li %lu %08lx %X %4s %c%c!',-12,0x80000000,-1,0xabc,0xfeed,src,0x141,0);
  const expected='% -0012 -2147483648 4294967295 00000abc FEED   \x80\xff A\0!';
  assert.equal(result,expected.length);
  assert.equal(read(dst,result+2),expected+'\0\x7f');
  assert.equal(sprintf(''),0);
  assert.equal(read(dst,1),'\0');
});

test('ESTLIB and Open C reserve a sign column before padding signed fields',async()=>{
  const {read,sprintf}=await setup();
  const length=sprintf('% d/%d % 05i % +05ld %-04d % u % +lld',3,5,-4,7,8,9,42,0);
  assert.equal(read(dst,length),' 3/5 -0004 +0007 8    9 +42');
});

test('ESTLIB sprintf aligns signed and unsigned 64-bit arguments in register pairs and on stack',async()=>{
  const {read,sprintf}=await setup();
  const length=sprintf('%lld %d %llX %llu',-1,-1,7,123,0xcdef,-1,-1,-1);
  assert.equal(read(dst,length),'-1 7 FFFFFFFF0000CDEF 18446744073709551615');
});

test('sprintf rejects unsupported selectors, large results and overlong argument lists before touching output',async()=>{
  const {cpu,des,end,write,read,sprintf}=await setup();
  write(dst,'keep');
  write(src,'text');
  for(const pattern of ['%', '%f', '%n', '%llld', '%ls', '%lc', '%100000d'])
    assert.throws(()=>sprintf(pattern,src),/不支持/);
  assert.throws(()=>sprintf('%d'.repeat(65)),/参数过多/);
  assert.throws(()=>sprintf('x'.repeat(65537)),/模板过长/);
  const exactlyOneMiB='%99999u'.repeat(10)+'%48586u';
  for(const suffix of ['x','%%','%u'])
    assert.throws(()=>sprintf(exactlyOneMiB+suffix),/输出过长/);
  assert.equal(read(dst,5),'keep\0');
  write(format,'abc');
  cpu.fill(end-3,0x7f,3);
  assert.throws(()=>des.sprintf(end-3,format),/越界/);
  assert.equal(read(end-3,3),'\x7f'.repeat(3));
});

test('strcpy, strcat, wcscpy and wcscat copy complete code units through the first NUL only',async()=>{
  const {cpu,des,write,read}=await setup();
  for(const [w,value,extra] of [[1,'A\x80\xff','!'],[2,'\ufeff中文🙂','\ud800']] as const){
    cpu.fill(dst,0x7f,64);
    write(src,value+'\0ignored',w);
    assert.equal(des.copyString(dst,src,w),dst);
    assert.equal(read(dst,value.length+1,w),value+'\0');
    write(src,extra,w);
    assert.equal(des.copyString(dst,src,w,true),dst);
    const expected=value+extra+'\0';
    assert.equal(read(dst,expected.length,w),expected);
    assert.equal(cpu.read(dst+expected.length*w,1)[0],0x7f);
    write(src,'',w);
    assert.equal(des.copyString(dst,src,w),dst);
    assert.equal(read(dst,1,w),'\0');
  }
});

test('strncat terminates whereas strncpy pads short input and leaves a full destination unterminated',async()=>{
  const {cpu,des,end,write,read}=await setup();
  cpu.write(end-3,[65,66,67]); // exactly three readable bytes, no NUL
  cpu.fill(dst,0x7f,16);
  write(dst,'X');
  assert.equal(des.copyString(dst,end-3,1,true,3),dst);
  assert.equal(read(dst,6),'XABC\0\x7f');
  assert.equal(des.copyString(dst,end,1,true,0),dst);
  assert.equal(read(dst,6),'XABC\0\x7f');
  assert.equal(des.copyPadded(dst,end-3,3),dst);
  assert.equal(read(dst,4),'ABCC');
  assert.equal(des.copyPadded(dst,end,0),dst);
  assert.equal(read(dst,4),'ABCC');
  write(src,'Q\0tail');
  assert.equal(des.copyPadded(dst,src,5),dst);
  assert.equal(read(dst,6),'Q\0\0\0\0\x7f');
  assert.equal(des.copyString(dst,src,1,true,8),dst);
  assert.equal(read(dst,3),'QQ\0');
});

test('strcmp and wcscmp order unsigned bytes or UTF-16 units and ignore data after NUL',async()=>{
  const {des,write}=await setup();
  for(const [w,a,b] of [[1,'\x7f','\x80'],[1,'','a'],[2,'文','文字'],[2,'🙂','\ue000']] as const){
    write(src,a,w);write(dst,b,w);
    assert.ok(des.compareStrings(src,dst,w)<0);
    assert.ok(des.compareStrings(dst,src,w)>0);
    write(dst,a+'\0tail',w);
    assert.equal(des.compareStrings(src,dst,w),0);
  }
});

test('C strings reject unaligned, unterminated or short buffers without writing partial copies',async()=>{
  const {cpu,des,end,write,read}=await setup();
  write(src,'ABC');write(dst,'keep');
  cpu.fill(end-3,0x41,3);
  assert.throws(()=>des.copyString(dst,end-3,1),/结束符/);
  assert.throws(()=>des.copyPadded(dst,end-3,4),/结束符/);
  assert.throws(()=>des.compareStrings(src,end-2,2),/结束符/);
  assert.throws(()=>des.copyString(end-3,src,1),/越界/);
  assert.throws(()=>des.copyPadded(end-3,src,4),/越界/);
  write(src,'中',2);
  assert.throws(()=>des.copyString(dst+1,src,2),/对齐/);
  assert.throws(()=>des.copyString(dst,src+1,2),/对齐/);
  assert.equal(read(dst,5),'keep\0');
  assert.equal(read(end-3,3),'AAA');
});
