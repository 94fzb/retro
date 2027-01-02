import type {ArmCpu} from '../handset/arm';
import {systemClock,type HandsetClock} from '../handset/clock';
import type {Descriptors} from './descriptors';

// EUSER uses microseconds, zero-based days/months and a 64-bit TTime.
const unixEpoch=62168256000000000n;
const dayUs=86400000000n;
const cycle=1461n*dayUs;
const ref=Date.UTC(2000,0,1);
const wide=(lo:number,hi:number)=>(BigInt(hi|0)<<32n)|BigInt(lo);

function dateValue([year,month,day,hour,minute,second,us]:number[]){
  // Symbian us_time.cpp counts Julian four-year cycles from year zero
  // up to 1600. Use the identical month lengths of 2000..2003 for those.
  if(year<0||year>9999||month>=12||day>=31||hour>=24||minute>=60||second>=60||us>=1e6)return;
  const ms=Date.UTC(year<1600?2000+year%4:year,month,day+1,hour,minute,second);
  if(new Date(ms).getUTCMonth()!==month)return;
  if(year<1600)return BigInt(year>>2)*cycle+BigInt(ms-ref)*1000n+BigInt(us);
  return unixEpoch+BigInt(ms)*1000n+BigInt(us);
}

function dateFields(value:bigint){
  if(value<0)return;
  const early=value<400n*cycle;
  const delta=early?value%cycle+BigInt(ref)*1000n:value-unixEpoch;
  const us=(delta%1000000n+1000000n)%1000000n;
  const date=new Date(Number((delta-us)/1000n));
  const year=date.getUTCFullYear()+(early?4*Number(value/cycle)-2000:0);
  const fields=[year,date.getUTCMonth(),date.getUTCDate()-1,
    date.getUTCHours(),date.getUTCMinutes(),date.getUTCSeconds(),Number(us)];
  if(dateValue(fields)!==undefined)return fields;
}

function writeTime(cpu:ArmCpu,address:number,value:bigint){
  if(BigInt.asIntN(64,value)!==value)throw Error('S60 时间超出范围');
  cpu.range(address,8);
  cpu.u32(address,Number(value&0xffffffffn));cpu.u32(address+4,Number(value>>32n));
}

// EUSER us_time.cpp: TTime::Set and the two descriptor constructors use
// YYYYMMDD:HHMMSS.MMMMMM with zero-based months and days. Components may
// be omitted, but at least one separator must remain. The last field is
// an integer microsecond count, so ".1" means one microsecond.
export function setTime(cpu:ArmCpu,des:Descriptors,n:number):number{
  const dest=cpu.reg(0),input=cpu.reg(1);
  const text=des.source(input,2).length<=22?des.read16(input):'';
  const match=/^(?:(\d{8})?:)?(\d{6})?(?:\.(\d{0,6}))?$/.exec(text);
  if(match && (text.includes(':')||text.includes('.'))){
    const [,date='',time='',us='']=match;
    const value=dateValue([Number(date.slice(0,4)),Number(date.slice(4,6)),Number(date.slice(6)),
      Number(time.slice(0,2)),Number(time.slice(2,4)),Number(time.slice(4)),Number(us)]);
    if(value!==undefined){
      writeTime(cpu,dest,value);
      return n===857?0:dest;
    }
  }
  if(n===857)return -2; // KErrGeneral, keep the old value.
  throw Error('S60 日期无效 (USER 113)');
}

// TTime::Parse, e32std.h and kerneltest/e32test/datetime/t_tparse.cpp.
// Numeric year-month-day and 24-hour time follow the same locale as FormatL.
export function parseTime(cpu:ArmCpu,des:Descriptors,clock:HandsetClock=systemClock){
  const input=cpu.reg(1),offset=cpu.reg(2)|0;
  if(des.source(input,2).length>256)return -6;
  const text=des.read16(input).trim().replace(/\s*([:/.-])\s*/g,'$1');
  let year=0,month=1,day=1,hour=0,minute=0,second=0,us=0,present=0;
  for(const part of text.split(/\s+/)){
    const date=/^(?:(\d{1,4})[-/])?(\d+)[-/](\d+)$/.exec(part);
    if(date){
      if(present&2)return -6;
      present|=2; // EParseDatePresent
      year=Number(date[1]??0);month=Number(date[2]);day=Number(date[3]);
      if(date[1]&&date[1].length<=2){
        if(offset<0||offset>99)return -6;
        year+=offset?(year<offset?2000:1900):Math.floor(new Date(clock.wallMs()).getFullYear()/100)*100;
      }
      continue;
    }
    const time=/^(\d+):(\d+)(?:[:.](\d+)(?:[:.](\d+))?)?$/.exec(part);
    if(!time||present&1)return -6; // KErrArgument
    present|=1; // EParseTimePresent
    hour=Number(time[1]);minute=Number(time[2]);second=Number(time[3]??0);
    // The fourth field is an integer count of microseconds, even after '.'.
    us=Number(time[4]??0);
  }
  if(!month||!day)return -2;
  const value=dateValue([year,month-1,day-1,hour,minute,second,us]);
  if(value===undefined)return -2; // KErrGeneral
  writeTime(cpu,cpu.reg(0),value);
  return present;
}

// TTime::FormatL, kernel/eka/euser/us_time.cpp. Use the handset's Chinese
// date order and 24-hour clock, independently of the browser's locale.
// %D/%M/%Y configure %1..%5 until %F switches to explicit component order.
export function formatTime(cpu:ArmCpu,des:Descriptors){
  const time=cpu.reg(0),out=cpu.reg(1),fmt=cpu.reg(2);
  const value=wide(cpu.u32(time),cpu.u32(time+4)),fields=dateFields(value);
  if(!fields||des.source(fmt,2).length>65536)return -2; // KErrGeneral
  const [year,month,day,hour,minute,second,us]=fields;
  const template=des.read16(fmt),limit=cpu.u32(out+4); // TDes16::iMaxLength
  const weekday=Number(value/dayUs%7n); // Monday = 0
  const pad=(v:number,n=2)=>String(v).padStart(n,'0');
  let fixed=false,monthName=false,result='';
  const abbreviated=new Set<string>();
  for(let i=0;i<template.length;i++){
    let ch=template[i];
    if(ch!=='%')result+=ch;
    else{
      ch=template[++i];
      const short=ch==='*',before=ch==='-',after=ch==='+';
      if(short||before||after)ch=template[++i];
      if(!ch||((before||after)&&ch!=='A'&&ch!=='B'))return -2;
      const number=(n:number,width=2)=>short?String(n):pad(n,width);
      if(ch==='F'){fixed=true;continue;}
      if(ch==='N'){monthName=true;ch='M';}
      if(ch==='D'||ch==='M'||ch==='Y'){
        if(short)abbreviated.add(ch);
        if(!fixed)continue;
      }else if(ch>='1'&&ch<='5')ch='YMDMD'[Number(ch)-1];
      switch(ch){
        case 'D':result+=abbreviated.has(ch)?String(day+1):number(day+1);break;
        case 'M':result+=monthName?(month+1)+'月':abbreviated.has(ch)?String(month+1):number(month+1);break;
        case 'Y':result+=short||abbreviated.has(ch)?pad(year%100):pad(year,4);break;
        case 'E':result+=(short?'周':'星期')+'一二三四五六日'[weekday];break;
        case 'H':case 'J':result+=number(hour);break;
        case 'I':result+=String(hour%12||12);break;
        case 'T':result+=number(minute);break;
        case 'S':result+=number(second);break;
        case 'A':if(!after)result+=hour<12?'上午':'下午';break;
        case 'B':case 'X':break; // 24-hour locale, no ordinal suffix
        case 'C':{
          const precision=short?Number(template[++i]):6;
          if(!Number.isInteger(precision)||precision>6)return -2;
          result+=pad(us,6).slice(0,precision);break;
        }
        case 'Z':case 'W':{
          // Symbian's default first week contains at least four days.
          // The week therefore belongs to the year containing its Thursday.
          const date=ch==='W'?value+BigInt(3-weekday)*dayUs:value;
          const y=ch==='W'?dateFields(date)?.[0]:year;
          if(y===undefined)return -2;
          const start=dateValue([y,0,0,0,0,0,0])!;
          const days=Number((date-start)/dayUs);
          result+=ch==='W'?number(1+Math.floor(days/7)):number(1+days,3);
          break;
        }
        case ':':case '/':{
          const index=template[++i];
          if(!index||index<'0'||index>'3')return -2;
          if(index==='1'||index==='2')result+=ch===':'?':':'-';
          break;
        }
        default:result+=ch;
      }
    }
    if(result.length>limit)return -9; // KErrOverflow
  }
  des.write16(out,result);
  return 0;
}

export function timeCall(cpu:ArmCpu,n:number,clock:HandsetClock=systemClock):number|undefined{
  const a=cpu.reg(0),b=cpu.reg(1);
  const write=(value:bigint)=>writeTime(cpu,a,value);
  switch(n){
    case 855:case 859:case 2087:{
      const now=new Date(clock.wallMs());
      if(n===2087)return (-now.getTimezoneOffset()*60)|0; // User::UTCOffset, signed TTimeIntervalSeconds
      const ms=now.getTime()-(n===859?now.getTimezoneOffset()*60000:0);
      write(unixEpoch+BigInt(ms)*1000n);return 0;
    }
    case 1474:case 1478:case 1481:case 1482:{
      // TDateTime clock setters validate only the requested component.
      const index=n===1474?6:n===1478?3:n===1481?4:5;
      if(b>=(index===6?1000000:index===3?24:60))return -2;
      cpu.u32(a+index*4,b);
      return 0;
    }
    case 1476:case 1483:case 1484:{
      const fields=Array.from({length:7},(_,i)=>cpu.argument(i+1));
      if(dateValue(fields)===undefined){
        if(n===1476)return -6;
        throw Error('S60 日期无效');
      }
      cpu.range(a,28);
      fields.forEach((v,i)=>cpu.u32(a+4*i,v));return n===1476?0:a;
    }
    case 861:case 863:case 864:{
      const value=dateValue(Array.from({length:7},(_,i)=>cpu.u32(b+4*i)));
      if(value===undefined)throw Error('S60 日期无效');
      write(value);return a;
    }
    case 865:case 866:case 869:case 870:case 871:case 872:
    case 873:case 874:case 877:case 878:case 879:case 880:
    case 1683:case 1684:case 1687:case 1688:case 1689:case 1690:
    case 1691:case 1692:case 1695:case 1696:case 1697:case 1698:{
      // Returned by value via the EABI hidden address, followed by this.
      const inplace=n<1000,src=inplace?a:b,op=n-(inplace?865:1683),kind=op%8;
      const unit=[dayUs,3600000000n,0n,0n,60000000n,1000000n,1n,1n][kind];
      const delta=kind===6?wide(cpu.reg(2),cpu.reg(3)):BigInt(cpu.reg(inplace?1:2)|0);
      write(wide(cpu.u32(src),cpu.u32(src+4))+delta*unit*(op<8?-1n:1n));
      return a;
    }
    case 1666:case 1667:case 1668:case 1669:case 1672:{
      const value=wide(cpu.u32(a),cpu.u32(a+4));
      if(n===1666){
        const week=7n*dayUs;
        return Number(((value%week+week)%week)/dayUs);
      }
      const fields=dateFields(value);
      if(!fields)throw Error('S60 日期超出支持范围');
      const [year,month,day]=fields;
      if(n===1672)return day; // DayNoInMonth starts at zero.
      if(n===1669){
        if(month!==1)return [31,0,31,30,31,30,31,31,30,31,30,31][month];
        return dateValue([year,1,28,0,0,0,0])===undefined?28:29;
      }
      // DayNoInYear starts at one. The optional anniversary ignores time
      // and maps February 29 to February 28 in a common year (us_time.cpp).
      const anchor=n===1667?dateFields(wide(cpu.reg(2),cpu.reg(3))):[year,0,0];
      if(!anchor)throw Error('S60 日期超出支持范围');
      const [,m,d]=anchor;
      const start=(y:number,day:number)=>dateValue([y,m,day,0,0,0,0]);
      const firstDay=start(year,d)===undefined?27:d;
      let first=start(year,firstDay)!;
      if(first>value){
        first=year===0?start(3,firstDay)!-cycle:start(year-1,firstDay)??start(year-1,27)!;
      }
      return Number((value-first)/dayUs)+1;
    }
    case 1670:case 1671:case 1680:case 1681:{
      const delta=wide(cpu.u32(a),cpu.u32(a+4))-wide(cpu.reg(2),cpu.reg(3));
      // DaysFrom returns a single-word TTimeIntervalDays in r0. Even
      // the full signed TTime span in whole days fits a signed TInt.
      if(n===1680)return Number(delta/dayUs);
      const units=delta/(n===1671?1000000n:n===1681?3600000000n:60000000n);
      if(BigInt.asIntN(32,units)!==units)return -9;
      cpu.u32(cpu.argument(4),Number(units));return 0;
    }
    case 1677:
      write(wide(cpu.u32(b),cpu.u32(b+4))-wide(cpu.reg(2),cpu.reg(3)));return a;
    case 1679:{
      const fields=dateFields(wide(cpu.u32(b),cpu.u32(b+4)));
      if(!fields)throw Error('S60 日期超出支持范围');
      cpu.range(a,28);
      fields.forEach((v,i)=>cpu.u32(a+4*i,v));return a;
    }
  }
}
