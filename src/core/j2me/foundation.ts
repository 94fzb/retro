import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import {D,number} from './classfile.js';

// CLDC value types and collection semantics, grouped independently of any MIDlet.
export function installFoundation(vm: VM) {
  const N=(c: string, n: string, d: string, f: NativeMethod, s=false)=>vm.native(c,n,d,f,s),O=(c: string)=>vm.object(c),str=(v: any)=>typeof vm.nonnull(v)==='string'?v:v.value;
  const call=(c: string,n: string,d: string,s: any,a: any[]=[])=>vm.findMethod(c,n,d).fn(s,a);
  const int=(v: any)=>Number.isNaN(v)?0:Math.max(-2147483648,Math.min(2147483647,Math.trunc(v)));
  const toLong=(v: any)=>Number.isNaN(v)?0n:v>=9223372036854775808?9223372036854775807n:v<=-9223372036854775808?-9223372036854775808n:BigInt(Math.trunc(v));
  const bits=new DataView(new ArrayBuffer(8));
  const doubleBits=(v: any)=>{if(Number.isNaN(v))return 0x7ff8000000000000n;bits.setFloat64(0,v);return bits.getBigInt64(0);};
  const floatBits=(v: any)=>{if(Number.isNaN(v))return 0x7fc00000;bits.setFloat32(0,v);return bits.getInt32(0);};
  const radix=(n: number)=>n>=2&&n<=36?n:10;
  function floatingText(value: any,isFloat=false){
    if(Object.is(value,-0))return '-0.0';if(!Number.isFinite(value))return String(value);
    let s=String(value);
    if(isFloat)for(let p=1;p<=9;p++){const candidate=value.toPrecision(p);if(Math.fround(Number(candidate))===value){s=String(Number(candidate));break;}}
    const n=Number(s),a=Math.abs(n);
    if(a!==0&&(a<0.001||a>=1e7)){const [mantissa,exponent]=n.toExponential().split('e');return (mantissa.includes('.')?mantissa:mantissa+'.0')+'E'+Number(exponent);}
    return s.includes('.')?s:s+'.0';
  }
  const digit=(c: number,r: any)=>{if(r<2||r>36)return -1;let d=-1;
    // Decimal digit blocks in the BMP; fullwidth Latin letters are valid radix digits too.
    for(const start of [0x30,0x660,0x6f0,0x7c0,0x966,0x9e6,0xa66,0xae6,0xb66,0xbe6,0xc66,0xce6,0xd66,0xde6,0xe50,0xed0,0xf20,0x1040,0x1090,0x17e0,0x1810,0x1946,0x19d0,0x1a80,0x1a90,0x1b50,0x1bb0,0x1c40,0x1c50,0xa620,0xa8d0,0xa900,0xa9d0,0xa9f0,0xaa50,0xabf0,0xff10])if(c>=start&&c<start+10){d=c-start;break;}
    if(d<0){if(c>=0xff21&&c<=0xff3a)c-=0xfee0;if(c>=0xff41&&c<=0xff5a)c-=0xfee0;if(c>=65&&c<=90)d=c-55;else if(c>=97&&c<=122)d=c-87;}
    return d>=0&&d<r?d:-1;
  };
  N('java/lang/Character','digit','(CI)I',(_,[c,r])=>digit(c,r),true);
  for(const [cls,name,type,min,max]of [['Integer','parseInt','I',-2147483648n,2147483647n],['Long','parseLong','J',-9223372036854775808n,9223372036854775807n]] as const){
    const c='java/lang/'+cls;
    for(const desc of [`(Ljava/lang/String;)${type}`,`(Ljava/lang/String;I)${type}`])N(c,name,desc,(_,[value,r=10])=>{
      if(value==null||r<2||r>36)vm.raise('java/lang/NumberFormatException');let text=str(value),negative=false,n=0n;
      if(text[0]==='-'||text[0]==='+'){negative=text[0]==='-';text=text.slice(1);}if(!text)vm.raise('java/lang/NumberFormatException');
      for(let i=0;i<text.length;i++){const d=digit(text.charCodeAt(i),r);if(d<0)vm.raise('java/lang/NumberFormatException');n=n*BigInt(r)+BigInt(d);if(n>(negative?-min:max))vm.raise('java/lang/NumberFormatException');}
      const result=negative?-n:n;return type==='J'?result:Number(result);
    },true);
    N(c,'toString',`(${type}I)Ljava/lang/String;`,(_,[n,r])=>n.toString(radix(r)),true);
    for(const [name,r]of [['toHexString',16],['toOctalString',8],['toBinaryString',2]] as const)N(c,name,`(${type})Ljava/lang/String;`,(_,[n])=>(type==='I'?n>>>0:BigInt.asUintN(64,n)).toString(r),true);
  }
  N('java/lang/Integer','valueOf','(Ljava/lang/String;I)Ljava/lang/Integer;',(_,a)=>({...O('java/lang/Integer'),value:call('java/lang/Integer','parseInt','(Ljava/lang/String;I)I',null,a)}),true);
  for(const cls of ['Byte','Short','Integer','Long']){
    const c='java/lang/'+cls;
    N(c,'longValue','()J',s=>BigInt(s.value));N(c,'floatValue','()F',s=>Math.fround(Number(s.value)));N(c,'doubleValue','()D',s=>D(Number(s.value)));
    if(cls==='Long'){
      N(c,'intValue','()I',s=>Number(BigInt.asIntN(32,s.value)));N(c,'byteValue','()B',s=>Number(BigInt.asIntN(8,s.value)));N(c,'shortValue','()S',s=>Number(BigInt.asIntN(16,s.value)));
      N(c,'hashCode','()I',s=>Number(BigInt.asIntN(32,s.value^(s.value>>32n))));N(c,'equals','(Ljava/lang/Object;)Z',(s,[v])=>v?.className===c&&s.value===v.value?1:0);N(c,'toString','()Ljava/lang/String;',s=>String(s.value));
    }
  }
  for(const [cls,type]of [['Float','F'],['Double','D']] as const){
    const c='java/lang/'+cls,round=(v: any)=>type==='F'?Math.fround(v):v,wrap=(v: any)=>type==='D'?D(v):v;
    for(const d of new Set([`(${type})V`,'(D)V']))N(c,'<init>',d,(s,[v])=>{s.value=round(number(v));});
    const parse=(value: any)=>{if(value==null)vm.raise('java/lang/NullPointerException');let t=str(value).replace(/^[\x00-\x20]+|[\x00-\x20]+$/g,'');
      if(!/^[+-]?(?:NaN|Infinity|(?:(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)[fFdD]?)$/.test(t))vm.raise('java/lang/NumberFormatException');
      if(!t.endsWith('NaN')&&!t.endsWith('Infinity'))t=t.replace(/[fFdD]$/,'');return round(Number(t));};
    N(c,'parse'+cls,`(Ljava/lang/String;)${type}`,(_,[v])=>wrap(parse(v)),true);
    N(c,'valueOf',`(Ljava/lang/String;)L${c};`,(_,[v])=>({...O(c),value:parse(v)}),true);
    N(c,'toString',`(${type})Ljava/lang/String;`,(_,[v])=>floatingText(number(v),type==='F'),true);N(c,'toString','()Ljava/lang/String;',s=>floatingText(s.value,type==='F'));
    for(const [n,fn]of [['isNaN',Number.isNaN],['isInfinite',(v: any)=>v===Infinity||v===-Infinity]] as const){N(c,n,`(${type})Z`,(_,[v])=>fn(number(v))?1:0,true);N(c,n,'()Z',s=>fn(s.value)?1:0);}
    for(const [name,desc,fn]of [['byteValue','B',(v: any)=>int(v)<<24>>24],['shortValue','S',(v: any)=>int(v)<<16>>16],['intValue','I',int],['longValue','J',toLong],['floatValue','F',Math.fround],['doubleValue','D',D]] as const)N(c,name,`()${desc}`,s=>fn(s.value));
    N(c,'equals','(Ljava/lang/Object;)Z',(s,[v])=>v?.className===c&&(Object.is(s.value,v.value)||(Number.isNaN(s.value)&&Number.isNaN(v.value)))?1:0);
    N(c,'hashCode','()I',s=>type==='F'?floatBits(s.value):Number(BigInt.asIntN(32,doubleBits(s.value)^(doubleBits(s.value)>>32n))));
  }
  N('java/lang/Double','doubleToLongBits','(D)J',(_,[v])=>doubleBits(number(v)),true);
  N('java/lang/Double','longBitsToDouble','(J)D',(_,[v])=>{bits.setBigInt64(0,v);return D(bits.getFloat64(0));},true);
  N('java/lang/Boolean','equals','(Ljava/lang/Object;)Z',(s,[v])=>v?.className==='java/lang/Boolean'&&v.value===s.value?1:0);
  N('java/lang/Boolean','hashCode','()I',s=>s.value?1231:1237);N('java/lang/Boolean','toString','()Ljava/lang/String;',s=>s.value?'true':'false');
  N('java/lang/String','compareTo','(Ljava/lang/String;)I',(s,[v])=>{const a=str(s),b=str(v);for(let i=0;i<Math.min(a.length,b.length);i++)if(a.charCodeAt(i)!==b.charCodeAt(i))return a.charCodeAt(i)-b.charCodeAt(i);return a.length-b.length;});
  N('java/lang/String','intern','()Ljava/lang/String;',s=>str(s));
  N('java/lang/String','trim','()Ljava/lang/String;',s=>str(s).replace(/^[\x00-\x20]+|[\x00-\x20]+$/g,''));
  N('java/lang/Math','abs','(J)J',(_,[n])=>BigInt.asIntN(64,n<0n?-n:n),true);
  N('java/lang/Math','toRadians','(D)D',(_,[n])=>D(number(n)*Math.PI/180),true);
  N('java/lang/Runtime','exit','(I)V',(_,[n],t)=>vm.exit(n,'System.exit',t));
  N('java/lang/Class','isArray','()Z',s=>s.name.startsWith('[')?1:0);
  N('java/lang/Class','isInterface','()Z',s=>vm.getClass(s.name).access&512?1:0);
  N('java/lang/Class','isInstance','(Ljava/lang/Object;)Z',(s,[v])=>vm.instance(v,s.name)?1:0);
  N('java/lang/Class','isAssignableFrom','(Ljava/lang/Class;)Z',(s,[v])=>vm.subtype(vm.nonnull(v).name,s.name)?1:0);
  for(const c of ['java/lang/ArrayIndexOutOfBoundsException','java/lang/StringIndexOutOfBoundsException'])N(c,'<init>','(I)V',(s,[i])=>{s.message=String(i);});
  for(const c of ['java/util/NoSuchElementException','java/util/EmptyStackException'])for(const d of ['()V','(Ljava/lang/String;)V'])N(c,'<init>',d,(s,[v])=>{s.message=v==null?'':str(v);});
  N('java/util/Random','next','(I)I',(s,[n])=>{s.seed=(s.seed*0x5deece66dn+11n)&((1n<<48n)-1n);return Number(s.seed>>BigInt(48-n))|0;});
  installCollections(vm,N);
}

function installCollections(vm: VM,N: VM['native']){
  const V='java/util/Vector',K='java/util/Stack';
  const grow=(s: any,n: number)=>{if(n>s.capacity){const capacity=Math.max(n,s.capacity+(s.increment>0?s.increment:s.capacity));vm.allocate((capacity-s.capacity)*8);s.capacity=capacity;}};
  for(const c of [V,K])for(const desc of ['()V','(I)V','(II)V'])N(c,'<init>',desc,(s: any,[capacity=10,increment=0])=>{if(capacity<0)vm.raise('java/lang/IllegalArgumentException');vm.allocate(capacity*8);Object.assign(s,{data:[],capacity,increment});});
  N(V,'capacity','()I',(s: any)=>s.capacity);N(V,'ensureCapacity','(I)V',(s: any,[n]: any[])=>grow(s,n));N(V,'trimToSize','()V',(s: any)=>{s.capacity=s.data.length;});
  N(V,'setSize','(I)V',(s: any,[n]: any[])=>{if(n<0)vm.raise('java/lang/ArrayIndexOutOfBoundsException');grow(s,n);while(s.data.length<n)s.data.push(null);s.data.length=n;});
  N(V,'addElement','(Ljava/lang/Object;)V',(s: any,[v]: any[])=>{grow(s,s.data.length+1);s.data.push(v);});
  N(V,'insertElementAt','(Ljava/lang/Object;I)V',(s: any,[v,i]: any[])=>{if(i<0||i>s.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');grow(s,s.data.length+1);s.data.splice(i,0,v);});
  N(K,'push','(Ljava/lang/Object;)Ljava/lang/Object;',(s: any,[v]: any[])=>{grow(s,s.data.length+1);s.data.push(v);return v;});
  function* equal(a: any,b: any): Generator<any, any, any> {return a===null?b===null:!!(yield {self:a,name:'equals',desc:'(Ljava/lang/Object;)Z',args:[b]});}
  function* index(s: any,v: any,start: number,step: number){for(let i=start;i>=0&&i<s.data.length;i+=step)if(yield* equal(v,s.data[i]))return i;return -1;}
  for(const desc of ['(Ljava/lang/Object;)I','(Ljava/lang/Object;I)I'])N(V,'indexOf',desc,(s: any,[v,at=0]: any[])=>{if(at<0)vm.raise('java/lang/ArrayIndexOutOfBoundsException');return index(s,v,at,1);});
  for(const desc of ['(Ljava/lang/Object;)I','(Ljava/lang/Object;I)I'])N(V,'lastIndexOf',desc,(s: any,[v,at=s.data.length-1]: any[])=>{if(at>=s.data.length)vm.raise('java/lang/IndexOutOfBoundsException');return index(s,v,at,-1);});
  N(V,'contains','(Ljava/lang/Object;)Z',(s: any,[v]: any[])=>(function*(){return (yield* index(s,v,0,1))<0?0:1;})());
  N(V,'removeElement','(Ljava/lang/Object;)Z',(s: any,[v]: any[])=>(function*(){const i=yield* index(s,v,0,1);if(i<0)return 0;s.data.splice(i,1);return 1;})());
  N(K,'search','(Ljava/lang/Object;)I',(s: any,[v]: any[])=>(function*(){const i=yield* index(s,v,s.data.length-1,-1);return i<0?-1:s.data.length-i;})());
  N('java/util/Hashtable','contains','(Ljava/lang/Object;)Z',(s: any,[v]: any[])=>(function*(){vm.nonnull(v);for(const entry of s.map.values())if(yield* equal(entry.value,v))return 1;return 0;})());
}
