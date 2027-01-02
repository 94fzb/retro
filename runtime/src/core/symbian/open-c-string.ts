// Open C libcu.def (openenvcore/libc/eabi). The default C locale uses
// single-byte ASCII classification, regardless of the host language.
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';

const upper=(c:number)=>c>=65&&c<=90;
const lower=(c:number)=>c>=97&&c<=122;
const digit=(c:number)=>c>=48&&c<=57;
const space=(c:number)=>c===32||c>=9&&c<=13;
const toLower=(c:number)=>upper(c)?c+32:c;

// estlib3u.def -> libcu.def. isatty and isinf interrupt the ESTLIB
// classification range and take different arguments.
export const estlibString=new Map([
  [179,181],[180,182],[182,184],[183,185],[184,186],[186,187],[187,188],
  [188,189],[189,191],[190,193],[191,207],
  [202,231],[244,346],[247,350],[250,353],[251,354],[254,361],[255,362],
  [257,364],[259,369],[261,373],[273,401],[274,402],
]);

// Both ABIs use the same synchronous, non-allocating primitives. The
// caller still charges one trap per call and all bytes inspected.
export function stringPrimitive(library:string,n:number){
  const op=library==='libc.dll'?n:library==='estlib.dll'?estlibString.get(n):undefined;
  if(op!==undefined&&((op>=181&&op<=193&&op!==183&&op!==190&&op!==192)||
    op===207||op===231||op===346||op===350||op===361||op===362||op===364||op===401||op===402))return op;
}

// Destructive strtok splits the caller's buffer in place. The continuation
// is local to the current guest thread, not shared with other applications.
export function openCToken(cpu:ArmCpu,des:Descriptors,thread:{strtokNext:number}){
  let p=cpu.reg(0)||thread.strtokNext;
  if(!p)return 0;
  const bytes=cpu.bytes;
  const byte=(ptr:number)=>{des.charge(1);return bytes[cpu.range(ptr)];};
  const separators=new Uint8Array(256);
  for(let q=cpu.reg(1),ch=byte(q);ch;ch=byte(++q))separators[ch]=1;
  let ch=byte(p);
  while(separators[ch])ch=byte(++p);
  const start=p;
  while(ch&&!separators[ch])ch=byte(++p);
  if(ch)cpu.fill(p,0,1);
  thread.strtokNext=ch?p+1:0;
  return p===start?0:start;
}

export function openCString(cpu:ArmCpu,des:Descriptors,n:number,allocate:(size:number)=>number):number|undefined{
  const a=cpu.reg(0);
  switch(n){
    case 181:return Number(upper(a)||lower(a)||digit(a));
    case 182:return Number(upper(a)||lower(a));
    case 184:return Number(a<32||a===127);
    case 185:return Number(digit(a));
    case 186:return Number(a>32&&a<=126);
    case 187:return Number(lower(a));
    case 188:return Number(a>=32&&a<=126);
    case 189:return Number(a>32&&a<=126&&!upper(a)&&!lower(a)&&!digit(a));
    case 191:return Number(space(a));
    case 193:return Number(upper(a));
    case 207:return Number(digit(a)||a>=65&&a<=70||a>=97&&a<=102);
    case 401:return toLower(a);
    case 402:return lower(a)?a-32:a;
  }
  // Only charge and validate the bytes reached. In particular, n for
  // strncmp can extend beyond RAM when either string terminates earlier.
  const b=cpu.reg(1),c=cpu.reg(2);
  let ram:Uint8Array|undefined;
  const byte=(address:number)=>{
    des.charge(1);
    return (ram??=cpu.bytes)[cpu.range(address)];
  };
  switch(n){
    case 36:case 37:{ // atoi and atol both return a signed 32-bit word.
      let ptr=a,ch=byte(ptr++);
      while(space(ch))ch=byte(ptr++);
      const negative=ch===45,limit=negative?0x80000000:0x7fffffff;
      if(negative||ch===43)ch=byte(ptr++);
      let value=0;
      while(digit(ch)){
        value=Math.min(limit,value*10+ch-48);
        ch=byte(ptr++);
      }
      return negative&&value?-value:value;
    }
    case 231:{ // memchr includes embedded NULs.
      if(!c)return 0;
      const data=cpu.bytes,start=cpu.range(a);
      const index=data.subarray(start,start+Math.min(c,des.remainingBytes)).indexOf(b&255);
      if(index>=0){des.charge(index+1);return a+index;}
      des.charge(c);
      cpu.range(a,c);
      return 0;
    }
    case 348:case 352:return des.copyString(a,b,1,n===348);
    case 349:case 371:case 374:return des.findString(a,b,n===349?'first':n===371?'last':'substring');
    case 353:case 369:case 373:{ // strcspn / strpbrk / strspn
      const set=new Uint8Array(256);
      for(let p=b;;p++){
        const ch=byte(p);
        if(!ch)break;
        set[ch]=1;
      }
      for(let p=a;;p++){
        const ch=byte(p);
        if(!ch||Boolean(set[ch])!==(n===373))return n===369?(ch?p:0):p-a;
      }
    }
    case 354:{ // strdup
      const size=des.call(595)!+1;
      des.charge(size);
      const ptr=allocate(size);
      if(ptr)cpu.write(ptr,cpu.read(a,size));
      return ptr;
    }
    case 361:return des.call(595);
    case 346:case 350:case 362:case 364:{ // strcasecmp / strcmp / strncasecmp / strncmp
      const limit=n===346||n===350?Infinity:c,fold=n===346||n===362;
      for(let i=0;i<limit;i++){
        const x=byte(a+i),y=byte(b+i);
        const diff=fold?toLower(x)-toLower(y):x-y;
        if(diff||!x)return diff;
      }
      return 0;
    }
    case 365:return des.copyPadded(a,b,c);
  }
}
