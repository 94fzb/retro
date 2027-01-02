import type {ArmCpu} from '../handset/arm';
import {longOperand,longResult} from './long-integer';

// SymbianSource kernel/eka/compsupp/eabi/dfpaeabiu.def. In little-endian
// AAPCS a double occupies a pair of core registers, low word first.
const bits=new DataView(new ArrayBuffer(8));
export function mathFunction(cpu:ArmCpu,fn:(n:number)=>number){
  return result(cpu,fn(double(cpu.reg(0),cpu.reg(1))),true);
}
// Open C libm/eabi/libmu.def. Scalars travel in AAPCS core registers
// just as in ESTLIB, including both word pairs for binary operations.
const openCFunctions=new Map<number,(x:number)=>number>([
  [22,Math.acos],[26,Math.asin],[38,Math.ceil],[43,Math.cos],[58,Math.abs],[66,Math.floor],
  [101,Math.log],[102,Math.log10],[141,Math.sin],[145,Math.sqrt],
]);
export function openCMath(cpu:ArmCpu,n:number){
  if(n===31||n===122){
    const x=double(cpu.reg(0),cpu.reg(1)),y=double(cpu.reg(2),cpu.reg(3));
    return result(cpu,n===31?Math.atan2(x,y):x===1?1:Math.pow(x,y),true);
  }
  const fn=openCFunctions.get(n);
  if(fn)return mathFunction(cpu,fn);
}
function single(word:number) {
  bits.setUint32(0,word,true);
  return bits.getFloat32(0,true);
}
function double(low:number,high:number) {
  bits.setUint32(0,low,true);
  bits.setUint32(4,high,true);
  return bits.getFloat64(0,true);
}
function result(cpu:ArmCpu,value:number,wide:boolean) {
  if (wide) {
    bits.setFloat64(0,value,true);
    cpu.reg(1,bits.getUint32(4,true));
  } else bits.setFloat32(0,value,true);
  return bits.getUint32(0,true);
}

// SymbianSource kernel/eka/eabi/euseru.def and euser/maths/um_rand.cpp.
// Math::Rand and Math::FRand keep a TInt64 state owned by the caller.
// FRand combines two consecutive 31-bit draws as low and high 32-bit words.
function random(cpu:ArmCpu,addr:number,fraction:boolean){
  let state=BigInt(cpu.u32(addr))|(BigInt(cpu.u32(addr+4))<<32n);
  function draw(){
    state=BigInt.asUintN(64,state*214013n+2531011n);
    return (state>>16n)&0x7fffffffn;
  }
  const low=draw();
  const value=fraction?Number((draw()<<32n)|low)/2**63:Number(low);
  cpu.u32(addr,Number(state&0xffffffffn));
  cpu.u32(addr+4,Number(state>>32n));
  return fraction?result(cpu,value,true):value;
}

// EUSER Math uses references for input and output, returning a TInt status.
// Follow um_sin.cpp (software range check), um_sqrt.cpp and um_int.cpp.
// JS supplies the binary64 operations, not the original TRealX polynomial.
const argument=-6, overflow=-9, underflow=-10;
export function symbianMath(cpu:ArmCpu,ordinal:number):number|undefined{
  const out=cpu.reg(0),src=cpu.reg(1);
  if(ordinal===548||ordinal===550)return random(cpu,out,ordinal===550);
  if(ordinal!==532&&ordinal!==535&&ordinal!==539&&ordinal!==540&&ordinal!==542&&ordinal!==549)return;
  // Read both words before writing because the pointers may alias.
  const x=double(cpu.u32(src),cpu.u32(src+4));
  if(ordinal===535){
    const n=Math.trunc(x);
    if(Number.isNaN(n)){cpu.u32(out,0);return argument;}
    if(n>0x7fffffff){cpu.u32(out,0x7fffffff);return overflow;}
    if(n< -0x80000000){cpu.u32(out,0x80000000);return underflow;}
    cpu.u32(out,n);return 0;
  }
  let value:number,powerUnderflow=false;
  if(ordinal===539){
    const exponent=cpu.reg(2),y=double(cpu.u32(exponent),cpu.u32(exponent+4));
    value=x===1?1:Math.pow(x,y);
    powerUnderflow=value===0&&x!==0&&Number.isFinite(x)&&Number.isFinite(y);
  }else if(ordinal===542)value=Math.acos(x);
  else if(ordinal===549)value=Math.sqrt(x);
  else{
    const turns=Math.trunc(x/Math.PI);
    value=turns> -0x80000000&&turns<0x7fffffff
      ?(ordinal===532?Math.cos(x):Math.sin(x)):NaN;
  }
  cpu.range(out,8);
  bits.setFloat64(0,value,true);
  cpu.u32(out,bits.getUint32(0,true));
  cpu.u32(out+4,bits.getUint32(4,true));
  if(powerUnderflow)return underflow;
  return Number.isNaN(value)?argument:Number.isFinite(value)?0:overflow;
}

// Avoid double rounding when converting 64-bit integers to binary32.
// Above 2^53, the binary32 spacing is at least 2^30. Discard 12 low
// bits with a sticky bit so a near-halfway input cannot become a tie
// on its way through binary64.
function longToSingle(x:bigint){
  const magnitude=x<0n?-x:x;
  if(magnitude<=0x20000000000000n)return Number(x);
  const upper=magnitude>>12n;
  return Number(magnitude&4095n?upper|1n:upper)*(x<0n?-4096:4096);
}

function floatToLong(x:number,signed:boolean){
  if(Number.isNaN(x))return 0n;
  const limit=signed?1n<<63n:1n<<64n,min=signed?-limit:0n;
  if(x>=Number(limit))return limit-1n;
  if(x<=Number(min))return min;
  return BigInt(Math.trunc(x));
}

/** Scalar AEABI helpers. The dispatcher writes the returned word to r0. */
export function softFloat(cpu:ArmCpu,ordinal:number):number|undefined {
  const lo=cpu.reg(0),hi=cpu.reg(1);
  if(ordinal>=1&&ordinal<=6){
    // RTABI32 c*cmp{eq,le} and c*rcmple preserve argument registers.
    // C is clear only for ordered less-than and Z is set only for equality.
    const wide=ordinal<=3,reverse=ordinal===3||ordinal===6;
    const a=wide?double(lo,hi):single(lo),b=wide?double(cpu.reg(2),cpu.reg(3)):single(hi);
    const flags=a===b?6:Number.isNaN(a)||Number.isNaN(b)?3:(reverse?b<a:a<b)?8:2;
    cpu.reg(16,cpu.reg(16)&0x0fffffff|flags<<28);
    return lo;
  }
  switch (ordinal) {
    case 7:return result(cpu,double(lo,hi),false);
    case 24:return result(cpu,single(lo),true);
    case 41: case 42:return result(cpu,lo|0,ordinal===41);
    case 43: case 44: case 47: case 48:{
      const x=longOperand(cpu,0,ordinal<47),wide=ordinal===43||ordinal===47;
      return result(cpu,wide?Number(x):longToSingle(x),wide);
    }
    case 45: case 46:return result(cpu,lo,ordinal===45);
    // Negate the sign bit directly to preserve NaN payloads and signed zero.
    case 21:cpu.reg(1,hi^0x80000000);return lo;
    case 38:return (lo^0x80000000)>>>0;
  }
  if (ordinal<8 || ordinal>40) return;
  // The single-precision block repeats the double exports 17 slots later.
  const wide=ordinal<24, op=wide ? ordinal : ordinal-17;
  const a=wide ? double(lo,hi) : single(lo);
  const b=wide ? double(cpu.reg(2),cpu.reg(3)) : single(hi);
  switch (op) {
    // C casts truncate toward zero. Saturate overflow, map NaN to zero.
    case 8:return Math.max(-0x80000000,Math.min(0x7fffffff,a))|0;
    case 9:case 11:return longResult(cpu,floatToLong(a,op===9));
    case 10:return Math.max(0,Math.min(0xffffffff,a))>>>0;
    case 12:return result(cpu,a+b,wide);
    case 13:return Number(a===b);
    case 14:return Number(a>=b);
    case 15:return Number(a>b);
    case 16:return Number(a<=b);
    case 17:return Number(a<b);
    case 18:return Number(Number.isNaN(a)||Number.isNaN(b));
    case 19:return result(cpu,a/b,wide);
    case 20:return result(cpu,a*b,wide);
    case 22:return result(cpu,b-a,wide);
    case 23:return result(cpu,a-b,wide);
  }
}
