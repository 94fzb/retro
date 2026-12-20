// SPDX-License-Identifier: MIT
import type {ArmCpu} from './cpu.js';
import {binaryString} from './script.js';

const maxOutput=65535;
// Byte strings stay in the guest encoding until the log reaches the host.
// AAPCS32 supplies promoted integers as words, and 64-bit values in aligned
// pairs. Variadic arguments start at r1 for printf and r2 for sprintf.
export function formatMrp(format:string,start:number,cpu:ArmCpu,
    raw:(pointer:number,limit?:number)=>Uint8Array){
  let result='',pos=0,index=start;
  const word=()=>cpu.argument(index++);
  const number=(modifier:string,signed:boolean)=>{
    const bits=modifier==='hh'?8:modifier==='h'?16:modifier==='ll'||modifier==='j'?64:32;
    let value:bigint;
    if(bits===64){
      if(index&1)index++;
      const a=BigInt(word()),b=BigInt(word());
      value=cpu.littleEndian?(b<<32n)|a:(a<<32n)|b;
    }else value=BigInt(word());
    return signed?BigInt.asIntN(bits,value):BigInt.asUintN(bits,value);
  };
  const append=(text:string)=>{result+=text.slice(0,maxOutput-result.length);};
  const tokens=/%([-+ #0]{0,8})(\*|\d{0,5})(?:\.(\*|\d{0,5}))?(hh|ll|[hljzt])?([%csdiuoxXp])/g;
  for(let m;result.length<maxOutput&&(m=tokens.exec(format));){
    append(format.slice(pos,m.index));pos=tokens.lastIndex;
    if(result.length===maxOutput)break;
    const [,flags,w,p,modifier,type]=m;
    if(type==='%'){append('%');continue;}
    const field=w==='*'?word()|0:Number(w);
    const precision=p==='*'?word()|0:p===undefined?-1:Number(p);
    const width=Math.min(Math.abs(field),maxOutput);
    const left=flags.includes('-')||field<0;
    let prefix='',body='';
    const integer=type!=='c'&&type!=='s';
    if(type==='s'){
      const limit=precision<0?undefined:Math.min(maxOutput,precision);
      body=binaryString(raw(word(),limit));
    }else if(type==='c'){
      body=String.fromCharCode(word()&255);
    }else{
      const signed=type==='d'||type==='i';
      const value=type==='p'?BigInt(word()):number(modifier,signed);
      const radix=type==='o'?8:'xXp'.includes(type)?16:10;
      if(signed)prefix=value<0n?'-':flags.includes('+')?'+':flags.includes(' ')?' ':'';
      if(type==='p'||(flags.includes('#')&&radix===16&&value!==0n))prefix=type==='X'?'0X':'0x';
      body=value===0n&&precision===0&&type!=='p'?'':(value<0n?-value:value).toString(radix);
      if(type==='X')body=body.toUpperCase();
      if(precision>0)body=body.padStart(Math.min(maxOutput,precision),'0');
      if(flags.includes('#')&&radix===8&&!body.startsWith('0'))body='0'+body;
    }
    const padding=Math.max(0,width-prefix.length-body.length);
    if(left)append(prefix+body+' '.repeat(padding));
    else if(integer&&flags.includes('0')&&precision<0)append(prefix+'0'.repeat(padding)+body);
    else append(' '.repeat(padding)+prefix+body);
  }
  append(format.slice(pos));
  return result;
}
