import type {ArmCpu} from '../handset/arm';

// SymbianSource kernel/eka/compsupp/eabi/{drtrvct2_2u,drtaeabiu}.def.
// AAPCS32 uses r1:r0 for the first 64-bit value, r3:r2 for the second.
export function longOperand(cpu:ArmCpu,index:0|2,signed=false){
  const high=cpu.reg(index+1);
  return BigInt(signed?high|0:high)<<32n|BigInt(cpu.reg(index));
}

export function longResult(cpu:ArmCpu,value:bigint){
  cpu.reg(1,Number(value>>32n&0xffffffffn));
  return Number(value&0xffffffffn);
}

// _ll_cmpge and _ll_cmple end in SBCS on the high word, in opposite
// operand orders. Both use GE/LT branches. _ll_cmpu compares the high
// words first, then the low words only on equality, preserving r0-r3.
function compare(cpu:ArmCpu,x:bigint,y:bigint,unsigned:boolean){
  if(unsigned){
    const shift=x>>32n===y>>32n?0n:32n;
    x=x>>shift&0xffffffffn;
    y=y>>shift&0xffffffffn;
  }
  const diff=x-y,sign=unsigned?31n:63n;
  const negative=Number(diff>>sign&1n),overflow=Number(((x^y)&(x^diff))>>sign&1n);
  const zero=unsigned?x===y:(diff>>32n&0xffffffffn)===0n;
  const flags=negative<<31|Number(zero)<<30|Number(x>=y)<<29|overflow<<28;
  cpu.reg(16,cpu.reg(16)&0x0fffffff|flags);
  return unsigned?cpu.reg(0):longResult(cpu,diff);
}

export function rvctLong(cpu:ArmCpu,n:number):number|undefined{
  if(n<43||n>73||n===68)return;
  const x=longOperand(cpu,0),y=longOperand(cpu,2);
  switch(n){
    case 48:return longResult(cpu,x&y);
    case 49:return compare(cpu,x,y,false);
    case 50:return compare(cpu,y,x,false);
    case 51:return compare(cpu,x,y,true);
    case 52:return longResult(cpu,x^y);
    case 53:return longResult(cpu,BigInt(cpu.reg(0)|0));
    case 54:return longResult(cpu,BigInt(cpu.reg(0)));
    case 60:return longResult(cpu,-x);
    case 61:return longResult(cpu,~x);
    case 62:return longResult(cpu,x|y);
  }
  // Each arithmetic family has the same five operand forms: two long
  // longs, long long + signed/unsigned int, two signed/unsigned ints.
  const base=n<48?43:n<60?55:n<68?63:69;
  let a=x,b=y;
  switch(n-base){
    case 1:b=BigInt(cpu.reg(2)|0);break;
    case 2:b=BigInt(cpu.reg(2));break;
    case 3:a=BigInt(cpu.reg(0)|0);b=BigInt(cpu.reg(1)|0);break;
    case 4:a=BigInt(cpu.reg(0));b=BigInt(cpu.reg(1));break;
  }
  return longResult(cpu,base===43?a+b:base===55?a*b:base===63?b-a:a-b);
}

export function aeabiLong(cpu:ArmCpu,n:number):number|undefined{
  const signed=n===136||n===137||n===139;
  const x=longOperand(cpu,0,signed),y=longOperand(cpu,2,signed);
  switch(n){
    case 136:case 140:case 141:{
      // RTABI32 defines counts 0..63. Bound larger counts before shifting.
      const count=BigInt(Math.min(cpu.reg(2),64));
      return longResult(cpu,n===140?x<<count:x>>count);
    }
    case 137:case 156:return x<y?-1:x>y?1:0;
    case 139:case 157:{
      if(!y)throw Error('S60 整数除零');
      const remainder=x%y;
      cpu.reg(2,Number(remainder&0xffffffffn));
      cpu.reg(3,Number(remainder>>32n&0xffffffffn));
      return longResult(cpu,x/y);
    }
    case 142:return longResult(cpu,x*y);
  }
}
