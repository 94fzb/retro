import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/mrp/cpu';
import {formatTime,parseTime,setTime as setTimeText,timeCall} from '../src/core/symbian/time';
import {Descriptors} from '../src/core/symbian/descriptors';
import {hasHandler} from '../src/core/symbian/services';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const date=RAM_BASE+0x100,time=date+32,out=time+16,stack=out+64;
const epoch=62168256000000000n;
const words=(value:bigint)=>[Number(value&0xffffffffn),Number(value>>32n)];

async function setup(){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  cpu.reg(13,stack);
  function call(ordinal:number,...args:number[]){
    args.forEach((word,i)=>i<4?cpu.reg(i,word):cpu.u32(stack+(i-4)*4,word));
    return timeCall(cpu,ordinal);
  }
  function setTime(value:bigint){
    const [lo,hi]=words(value);
    cpu.u32(time,lo);cpu.u32(time+4,hi);
  }
  const read=(p:number)=>BigInt(cpu.u32(p))|(BigInt(cpu.u32(p+4)|0)<<32n);
  const fields=(p:number)=>Array.from({length:7},(_,i)=>cpu.u32(p+4*i));
  return {cpu,call,setTime,read,fields};
}

test('TTime shares the injected wall clock, independent of active timers',async()=>{
  const {cpu,read}=await setup();
  const clock={wallMs:()=>123456789,monotonicMs:()=>42};
  cpu.reg(0,time);
  timeCall(cpu,855,clock);
  assert.equal(read(time),epoch+123456789000n);
  const utc=read(time),offset=timeCall(cpu,2087,clock)!;
  assert.ok(hasHandler('euser.dll',2087));
  assert.equal(read(time),utc);
  timeCall(cpu,859,clock);
  assert.equal(read(time),epoch+BigInt(123456789-new Date(123456789).getTimezoneOffset()*60000)*1000n);
  assert.equal(read(time)-utc,BigInt(offset)*1000000n);
});

test('TDateTime clock setters keep unrelated fields intact and reject invalid components',async()=>{
  const {call,fields}=await setup();
  assert.equal(call(1476,date,2026,11,27,0,0,0,0),0);
  for(const [ordinal,max] of [[1478,23],[1481,59],[1482,59],[1474,999999]]){
    assert.ok(hasHandler('euser.dll',ordinal));
    assert.equal(call(ordinal,date,max),0);
    assert.equal(call(ordinal,date,max+1),-2);
    assert.equal(call(ordinal,date,-1),-2);
  }
  assert.deepEqual(fields(date),[2026,11,27,23,59,59,999999]);
});

test('TTime::Set and descriptor constructors accept zero-based date fields and optional components',async()=>{
  for(const n of [857,860,862])assert.ok(hasHandler('euser.dll',n));
  const {cpu,read}=await setup();
  const des=new Descriptors(cpu);
  des.initBuf16(out,64);
  cpu.reg(0,time);cpu.reg(1,out);
  // UC Browser's base date and abbreviated cases from e32test/datetime/t_time.cpp.
  for(const [text,value] of [
    ['20000101:000000.000000',epoch+BigInt(Date.UTC(2000,1,2))*1000n],
    ['20240128:235959.1234',epoch+BigInt(Date.UTC(2024,1,29,23,59,59))*1000n+1234n],
    ['19901129:',epoch+BigInt(Date.UTC(1990,11,30))*1000n],
    ['19960730:.123456',epoch+BigInt(Date.UTC(1996,7,31))*1000n+123456n],
    [':105614.',39374000000n],[':054531',20731000000n],['010203.4',3723000004n],
    ['.999999',999999n],['.',0n],[':.',0n],[':',0n],
  ] as const){
    des.write16(out,text);
    for(const n of [857,860,862]){
      assert.equal(setTimeText(cpu,des,n),n===857?0:time,text);
      assert.equal(read(time),value,text);
    }
  }
});

test('TTime::Set preserves the old value on errors while invalid constructors panic USER 113',async()=>{
  const {cpu,setTime,read}=await setup();
  const des=new Descriptors(cpu);
  des.initBuf16(out,64);
  cpu.reg(0,time);cpu.reg(1,out);
  setTime(epoch);
  for(const text of ['','104520','19900101.105630:1234','19900101:105630.1234567',
    '19910130:023210.1234','20231200:','20230031:',':240000',':006000',':000060',
    '20230000:1234','20230000:123456.1234567','000000:','-0010000:','.xyz']){
    des.write16(out,text);
    assert.equal(setTimeText(cpu,des,857),-2,text);
    for(const n of [860,862])assert.throws(()=>setTimeText(cpu,des,n),/USER 113/,text);
    assert.equal(read(time),epoch,text);
  }
});

test('TTime::Parse round-trips UC Browser timestamps and reports which components were present',async()=>{
  assert.ok(hasHandler('euser.dll',858));
  const {cpu,read}=await setup();
  const des=new Descriptors(cpu),format=out+128;
  des.initBuf16(out,48);des.initBuf16(format,64);
  cpu.reg(0,time);cpu.reg(1,out);cpu.reg(2,0);
  const saved='2026-12-29 01:46:40';
  des.write16(out,saved);
  assert.equal(parseTime(cpu,des),3);
  assert.equal(read(time),epoch+BigInt(Date.UTC(2026,11,29,1,46,40))*1000n);
  cpu.reg(2,format);
  des.write16(format,'%D%M%Y%/0%1%/1%2%/2%3%/3 %:0%H%:1%T%:2%S');
  assert.equal(formatTime(cpu,des),0);
  assert.equal(des.read16(out),saved);
  cpu.reg(2,0);
  des.write16(out,'2024/2/29');
  assert.equal(parseTime(cpu,des),2);
  assert.equal(read(time),epoch+BigInt(Date.UTC(2024,1,29))*1000n);
  des.write16(out,' 23 : 34 : 45.56 ');
  assert.equal(parseTime(cpu,des),1);
  assert.equal(read(time),84885000056n);
  des.write16(out,'01:02 2/29');
  assert.equal(parseTime(cpu,des),3);
  assert.equal(read(time),59n*86400000000n+3720000000n);
});

test('TTime::Parse expands short years and leaves the output intact on malformed dates',async()=>{
  const {cpu,read}=await setup();
  const des=new Descriptors(cpu);
  des.initBuf16(out,300);
  cpu.reg(0,time);cpu.reg(1,out);
  const clock={wallMs:()=>Date.UTC(1999,5,1),monotonicMs:()=>0};
  for(const [year,offset,full] of [[19,0,1919],[19,20,2019],[20,20,1920]]){
    cpu.reg(2,offset);
    des.write16(out,year+'-05-06');
    assert.equal(parseTime(cpu,des,clock),2);
    assert.equal(read(time),epoch+BigInt(Date.UTC(full,4,6))*1000n);
  }
  const saved=read(time);
  cpu.reg(2,0);
  for(const text of ['','bad','10','23:34:','1/2 3/4','1:2 3:4','1'.repeat(257),
    '2026-12-29 01:46:40x']){
    des.write16(out,text);
    assert.equal(parseTime(cpu,des),-6,text);
    assert.equal(read(time),saved);
  }
  for(const text of ['2026-02-29','2026-00-01','2026-01-00','2026-04-31 12:00',
    '24:01','01:60','01:02:60','23:34:45.1234567']){
    des.write16(out,text);
    assert.equal(parseTime(cpu,des),-2,text);
    assert.equal(read(time),saved);
  }
});

test('TTime::FormatL honors locale date placeholders, fixed order, and subsecond precision',async()=>{
  assert.ok(hasHandler('euser.dll',1678));
  const {cpu,setTime}=await setup();
  const des=new Descriptors(cpu),format=out+320;
  des.initBuf16(format,128);des.initBuf16(out,128);
  cpu.reg(0,time);cpu.reg(1,out);cpu.reg(2,format);
  const render=(text:string)=>{
    des.write16(format,text);
    assert.equal(formatTime(cpu,des),0);
    return des.read16(out);
  };
  setTime(epoch+BigInt(Date.UTC(2024,1,9,13,4,5))*1000n+12345n);
  // UC Browser 8.5 and 9.2 use the SDK's standard localized template.
  assert.equal(render('%D%M%Y%/0%1%/1%2%/2%3%/3 %:0%H%:1%T%:2%S'),'2024-02-09 13:04:05');
  assert.equal(render('%F%*D/%*M/%*Y %I:%T:%S%.%*C3 %% %C'),'9/2/24 1:04:05.012 % 012345');
  assert.equal(render('%*M%*D%4月%5日 %E %*E %-A%I%+A%B'),'2月9日 星期五 周五 下午1');
  setTime(epoch+BigInt(Date.UTC(2021,0,1))*1000n);
  assert.equal(render('%F%Y %W %Z %I %J'),'2021 53 001 12 00');
  setTime(0n);
  assert.equal(render('%F%Y/%M/%D %E'),'0000/01/01 星期一');
});

test('TTime::FormatL reports Leave codes for invalid directives and short output buffers',async()=>{
  const {cpu,setTime}=await setup();
  const des=new Descriptors(cpu),format=out+64;
  des.initBuf16(format,128);des.initBuf16(out,4);
  cpu.reg(0,time);cpu.reg(1,out);cpu.reg(2,format);
  setTime(epoch);
  des.write16(format,'%F%Y');
  assert.equal(formatTime(cpu,des),0);
  assert.equal(des.read16(out),'1970');
  for(const text of ['%/4','%:','%+Y','%*C7','%']){
    des.write16(format,text);
    assert.equal(formatTime(cpu,des),-2);
  }
  des.write16(format,'%F%Y%M');
  assert.equal(formatTime(cpu,des),-9);
  assert.equal(des.read16(out),'1970');
});

test('TTime interval arithmetic preserves the source and uses signed guest arguments',async()=>{
  const {call,read,setTime}=await setup();
  setTime(epoch+1n);
  for(const [n,delta] of [[1683,86400000000n],[1684,3600000000n],[1687,60000000n],
    [1688,1000000n],[1689,1n],[1690,1n]] as const){
    const value=n===1689?-4294967298n:-2n;
    assert.equal(call(n,out,time,...words(value)),out);
    assert.equal(read(out),epoch+1n-value*delta);
    call(n+8,out,out,...words(value));
    assert.equal(read(out),epoch+1n);
    const op=n-1683+865;
    const args=n===1689?[0,...words(value)]:[Number(value)];
    call(op,out,...args);
    assert.equal(read(out),epoch+1n-value*delta);
    call(op+8,out,...args);
    assert.equal(read(out),epoch+1n);
    assert.equal(read(time),epoch+1n);
  }
});

test('TDateTime uses zero-based months and days and TTime round-trips exact microseconds',async()=>{
  const {call,read,fields}=await setup();
  for(const [parts,unixUs] of [
    [[1600,0,0,0,0,0,0],-11676096000000000n],
    [[1969,11,30,23,59,59,999999],-1n],
    [[1970,0,0,0,0,0,0],0n],
    [[2000,1,28,12,34,56,123456],951827696123456n],
    [[9999,11,30,23,59,59,999999],253402300799999999n],
  ] as const){
    assert.equal(call(1476,date,...parts),0);
    assert.deepEqual(fields(date),parts);
    for(const ordinal of [861,863,864]){
      assert.equal(call(ordinal,time,date),time);
      assert.equal(read(time),epoch+unixUs);
    }
    assert.equal(call(1679,out,time),out);
    assert.deepEqual(fields(out),parts);
  }
});

test('TDateTime checks calendar rules and rejects invalid fields without normalizing or overwriting',async()=>{
  const {call,fields,cpu,setTime,read}=await setup();
  const valid=[2024,1,28,12,34,56,789];
  assert.equal(call(1476,date,...valid),0);
  for(const [field,bad] of [[0,1599],[0,10000],[0,1900],[0,2100],[1,12],[2,-1],[2,29],
    [3,24],[4,60],[5,60],[6,1000000]]){
    const parts=[...valid];parts[field]=bad;
    assert.equal(call(1476,date,...parts),-6);
    assert.deepEqual(fields(date),valid);
  }
  assert.equal(call(1476,date,2024,3,30,0,0,0,0),-6); // 31 April
  cpu.u32(date,1900);
  setTime(epoch);
  assert.throws(()=>call(861,time,date),/日期/);
  assert.equal(read(time),epoch);
  for(const value of [-1n,epoch+253402300800000000n]){
    setTime(value);
    assert.throws(()=>call(1679,out,time),/日期/);
  }
  assert.equal(call(0xffff,date),undefined);
});

test('TTime uses a Julian four-year cycle from year zero until the Gregorian transition',async()=>{
  const {call,fields,setTime,read}=await setup();
  for(const [value,parts] of [
    [0n,[0,0,0,0,0,0,0]],
    [59n*86400000000n,[0,1,28,0,0,0,0]],
    [(375n*1461n+59n)*86400000000n,[1500,1,28,0,0,0,0]],
    [epoch-11676096000000001n,[1599,11,30,23,59,59,999999]],
  ] as const){
    setTime(value);
    assert.equal(call(1679,out,time),out);
    assert.deepEqual(fields(out),parts);
    assert.equal(call(861,time,out),time);
    assert.equal(read(time),value);
  }
});

test('TTime calendar queries use zero-based weekdays and month days, one-based year days and EABI anniversaries',async()=>{
  const {call,setTime,read}=await setup();
  const at=(year:number,month:number,day:number)=>epoch+BigInt(Date.UTC(year,month-1,day))*1000n;
  for(const ordinal of [1666,1667,1668,1669,1672])assert.ok(hasHandler('euser.dll',ordinal));
  for(const [date,expected] of [
    [0n,[0,1,31,0]],[epoch,[3,1,31,0]],
    [at(2000,2,29)+86399999999n,[1,60,29,28]],
    [at(1900,2,28),[2,59,28,27]],[at(2024,12,31),[1,366,31,30]],
  ] as const){
    setTime(date);
    assert.deepEqual([1666,1668,1669,1672].map(n=>call(n,time)),expected);
    assert.equal(read(time),date);
  }
  setTime(at(2025,3,1));
  assert.equal(call(1667,time,0xdeadbeef,...words(at(2024,2,29))),2);
  assert.equal(call(1667,time,0xdeadbeef,...words(at(2005,12,31))),61);
  setTime(-1n);
  assert.equal(call(1666,time),6);
});

test('DaysFrom returns whole days in r0, aligned on r2:r3 with no intermediate 64-bit overflow',async()=>{
  assert.ok(hasHandler('euser.dll',1680));
  const {cpu,call,setTime,read}=await setup();
  const day=86400000000n,min=-(1n<<63n),max=(1n<<63n)-1n;
  cpu.u32(stack,0xdeadbeef);
  for(const [a,b,days] of [
    [epoch,epoch+1n,0],[epoch,epoch-day+1n,0],[epoch,epoch-2n*day,2],
    [epoch,epoch+2n*day+1n,-2],[max,min,213503982],[min,max,-213503982],
  ] as const){
    setTime(a);
    assert.equal(call(1680,time,0xdeadbeef,...words(b)),days);
    assert.equal(read(time),a);
  }
});

test('SecondsFrom and MinutesFrom align their TTime argument on r2:r3 and write signed whole units via SP',async()=>{
  const {cpu,call,setTime}=await setup();
  setTime(epoch);
  for(const [ordinal,unit] of [[1670,60000000n],[1671,1000000n]] as const){
    for(const count of [-2147483648n,-2n,0n,3n,2147483647n]){
      const delta=count*unit+(count<0n?1n-unit:unit-1n);
      assert.equal(call(ordinal,time,0xdeadbeef,...words(epoch-delta),out),0);
      assert.equal(cpu.u32(out)|0,Number(count));
    }
    for(const count of [-2147483649n,2147483648n]){
      cpu.u32(out,123);
      assert.equal(call(ordinal,time,0,...words(epoch-count*unit),out),-9);
      assert.equal(cpu.u32(out),123);
    }
  }
});

test('TTime subtraction propagates carries and signs and rejects overflow or short output buffers atomically',async()=>{
  const {cpu,call,setTime,read}=await setup();
  for(const [a,b] of [[epoch,epoch+1n],[0x100000000n,1n],[-5n,-9n],[0n,0x100000001n]]){
    setTime(a);
    assert.equal(call(1677,out,time,...words(b)),out);
    assert.equal(read(out),a-b);
  }
  for(const [a,b] of [[(1n<<63n)-1n,-1n],[-(1n<<63n),1n]]){
    setTime(a);
    const previous=read(out);
    assert.throws(()=>call(1677,out,time,...words(b)),/时间超出范围/);
    assert.equal(read(out),previous);
  }
  const last=RAM_BASE+cpu.size-4;
  cpu.u32(last,0xdeadbeef);
  setTime(1n);
  assert.throws(()=>call(1677,last,time,0,0),/越界/);
  assert.equal(cpu.u32(last),0xdeadbeef);
});

test('UniversalTime and HomeTime sample the host clock using the correct timezone offset',async()=>{
  const {call,read}=await setup();
  for(const ordinal of [855,859]){
    const before=Date.now();
    assert.equal(call(ordinal,time),0);
    const after=Date.now();
    const offset=ordinal===859?new Date(before).getTimezoneOffset()*60000:0;
    const us=read(time)-epoch;
    assert.equal(us%1000n,0n);
    const utcMs=Number(us/1000n)+offset;
    assert.ok(utcMs>=before&&utcMs<=after);
  }
});
