import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
// Additional CLDC utilities used by applications (browsers, editors, etc.).
export function installUtilities(vm: VM) {
  const N=(c: string, n: string, d: string, f: NativeMethod, s=false)=>vm.native(c,n,d,f,s), C=(c: string, p?: string | null)=>vm.nativeClass(c,p), O=(c: string)=>vm.object(c);
  const str=(v: any): string=>{vm.nonnull(v);return typeof v==='string'?v:v.value;};
  const S='java/lang/String',B='java/lang/StringBuffer';
  N('java/lang/Boolean','<init>','(Z)V',(s,[v])=>{s.value=!!v;});N('java/lang/Boolean','booleanValue','()Z',s=>s.value?1:0);
  N('java/lang/Character','isDigit','(C)Z',(_,[v])=>/\p{Nd}/u.test(String.fromCharCode(v))?1:0,true);
  const CH='java/lang/Character';
  N(CH,'<init>','(C)V',(s,[v])=>{s.value=v;});N(CH,'charValue','()C',s=>s.value);
  N(CH,'hashCode','()I',s=>s.value);N(CH,'equals','(Ljava/lang/Object;)Z',(s,[v])=>v?.className===CH&&v.value===s.value?1:0);N(CH,'toString','()Ljava/lang/String;',s=>String.fromCharCode(s.value));
  for(const [name,pattern]of [['isLowerCase',/\p{Ll}/u],['isUpperCase',/\p{Lu}/u]] as const)N(CH,name,'(C)Z',(_,[v])=>pattern.test(String.fromCharCode(v))?1:0,true);
  for(const name of ['toLowerCase','toUpperCase'] as const)N(CH,name,'(C)C',(_,[v])=>{const mapped=String.fromCharCode(v)[name]();return mapped.length===1?mapped.charCodeAt(0):v;},true);
  N(CH,'digit','(CI)I',(_,[c,radix])=>{if(radix<2||radix>36)return -1;const value=String.fromCharCode(c).normalize('NFKC').toLowerCase();const n=value.length===1?'0123456789abcdefghijklmnopqrstuvwxyz'.indexOf(value):-1;return n>=0&&n<radix?n:-1;},true);
  for(const desc of ['([C)Ljava/lang/String;','([CII)Ljava/lang/String;'])N(S,'valueOf',desc,(_,[a,off=0,len=a?.data.length])=>{vm.nonnull(a);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');return a.data.slice(off,off+len).map((c: any)=>String.fromCharCode(c)).join('');},true);
  for(const [name,parent]of [['VirtualMachineError','Error'],['OutOfMemoryError','VirtualMachineError'],['NoClassDefFoundError','Error'],['SecurityException','RuntimeException'],['IllegalAccessException','Exception'],['InstantiationException','Exception'],['ClassNotFoundException','Exception'],['IllegalThreadStateException','IllegalArgumentException']] as const){
    const cls='java/lang/'+name;C(cls,'java/lang/'+parent);for(const desc of ['()V','(Ljava/lang/String;)V'])N(cls,'<init>',desc,(s,[v])=>{s.message=v==null?'':str(v);});
  }
  N('java/lang/Integer','toHexString','(I)Ljava/lang/String;',(_,[v])=>(v>>>0).toString(16),true);
  for(const [name,min,max,ret]of [['Short',-32768,32767,'S'],['Byte',-128,127,'B']] as const)for(const desc of [`(Ljava/lang/String;)${ret}`,`(Ljava/lang/String;I)${ret}`])N('java/lang/'+name,'parse'+name,desc,(_,[value,radix=10])=>{
    const n=vm.findMethod('java/lang/Integer','parseInt','(Ljava/lang/String;I)I').fn(null,[value,radix]);if(n<min||n>max)vm.raise('java/lang/NumberFormatException');return n;
  },true);
  N('java/lang/Long','<init>','(J)V',(s,[v])=>{s.value=v;});N('java/lang/Long','longValue','()J',s=>s.value);
  N('java/lang/Long','toString','(J)Ljava/lang/String;',(_,[v])=>String(v),true);
  for(const desc of ['(Ljava/lang/String;)J','(Ljava/lang/String;I)J'])N('java/lang/Long','parseLong',desc,(_,[v,radix=10])=>{
    if(v==null||radix<2||radix>36)vm.raise('java/lang/NumberFormatException');let value=str(v),sign=1n,n=0n;
    if(value[0]==='-'||value[0]==='+'){sign=value[0]==='-'?-1n:1n;value=value.slice(1);}if(!value)vm.raise('java/lang/NumberFormatException');
    for(const c of value.toLowerCase()){const digit='0123456789abcdefghijklmnopqrstuvwxyz'.indexOf(c);if(digit<0||digit>=radix)vm.raise('java/lang/NumberFormatException');n=n*BigInt(radix)+BigInt(digit);if(n>(sign===1n?9223372036854775807n:9223372036854775808n))vm.raise('java/lang/NumberFormatException');}return n*sign;
  },true);
  for(const name of ['min','max'])N('java/lang/Math',name,'(JJ)J',(_,[a,b])=>name==='min'?(a<b?a:b):(a>b?a:b),true);
  N(S,'startsWith','(Ljava/lang/String;I)Z',(s,[v,at])=>at>=0&&at<=str(s).length&&str(s).startsWith(str(v),at)?1:0);
  for(const desc of ['(I)I','(II)I'])N(S,'lastIndexOf',desc,(s,[c,at=str(s).length-1])=>at<0?-1:str(s).lastIndexOf(String.fromCharCode(c),at));
  N(S,'regionMatches','(ZILjava/lang/String;II)Z',(s,[ignore,off,other,start,len])=>{
    const a=str(s),b=str(other);if(off<0||start<0||off+len>a.length||start+len>b.length)return 0;
    for(let i=0;i<len;i++){let x=a[off+i],y=b[start+i];if(x===y)continue;if(!ignore)return 0;x=x.toUpperCase();y=y.toUpperCase();if(x!==y&&x.toLowerCase()!==y.toLowerCase())return 0;}return 1;
  });
  N(S,'getBytes','(Ljava/lang/String;)[B',(s,[encoding])=>{
    const label=str(encoding).toLowerCase().replaceAll('_','-');let bytes;
    if(['utf-8','utf8'].includes(label))bytes=new TextEncoder().encode(str(s));
    else if(['iso-8859-1','iso8859-1','latin1','us-ascii','ascii'].includes(label)){const max=label.includes('ascii')?127:255;bytes=Array.from(str(s),c=>c.codePointAt(0)!>max?63:c.charCodeAt(0));}
    else vm.raise('java/io/UnsupportedEncodingException',label);
    const a=vm.array('B',bytes.length);a.data=Array.from(bytes,b=>b<<24>>24);return a;
  });
  N(B,'deleteCharAt',`(I)L${B};`,(s,[i])=>{if(i<0||i>=s.value.length)vm.raise('java/lang/StringIndexOutOfBoundsException');s.value=s.value.slice(0,i)+s.value.slice(i+1);return s;});
  N(B,'setCharAt','(IC)V',(s,[i,c])=>{if(i<0||i>=s.value.length)vm.raise('java/lang/StringIndexOutOfBoundsException');s.value=s.value.slice(0,i)+String.fromCharCode(c)+s.value.slice(i+1);});
  for(const c of [S,B])N(c,'getChars','(II[CI)V',(s,[start,end,a,off])=>{const v=str(s);vm.nonnull(a);if(start<0||end<start||end>v.length||off<0||off+end-start>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');for(let i=start;i<end;i++)a.data[off+i-start]=v.charCodeAt(i);});
  N('java/util/Vector','trimToSize','()V',()=>{}); // JS arrays have no observable capacity.
  N('java/util/Stack','empty','()Z',s=>s.data.length?0:1);
  N('java/util/Date','toString','()Ljava/lang/String;',s=>{
    const date=new Date(s.time);
    const [day,month,dd,year,time,zone]=date.toString().split(' ');
    return [day,month,dd,time,zone==='GMT+0000'?'GMT':zone,year].join(' ');
  });
  N('java/util/Date','setTime','(J)V',(s,[v])=>{s.time=Number(v);});
  const T='java/util/TimeZone',K='java/util/Calendar';C(T);C(K);
  const zone=(name: string)=>{name=str(name);let offset=0;const match=/^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/.exec(name);if(match&&+match[2]<24&&+(match[3]||0)<60)offset=(match[1]==='-'?-1:1)*(+match[2]*60+ +(match[3]||0));return {...O(T),name,offset};};
  N(T,'getTimeZone',`(Ljava/lang/String;)L${T};`,(_,[v])=>zone(v),true);
  N(T,'getDefault',`()L${T};`,()=>({...O(T),name:'local',offset:null}),true);
  N(T,'getID','()Ljava/lang/String;',s=>s.name==='local'?(Intl.DateTimeFormat().resolvedOptions().timeZone||'GMT'):s.name);
  N(T,'getRawOffset','()I',s=>s.offset==null?-new Date(vm.clock).getTimezoneOffset()*60000:s.offset*60000);
  for(const desc of [`()L${K};`,`(L${T};)L${K};`])N(K,'getInstance',desc,(_,[tz])=>({...O(K),time:vm.clock,zone:tz||{offset:null}}),true);
  N(K,'getTime','()Ljava/util/Date;',s=>({...O('java/util/Date'),time:s.time}));N(K,'setTime','(Ljava/util/Date;)V',(s,[v])=>{s.time=vm.nonnull(v).time;});
  N(K,'before','(Ljava/lang/Object;)Z',(self,[other])=>other && vm.instance(other,K) && self.time<other.time?1:0);
  N(K,'after','(Ljava/lang/Object;)Z',(self,[other])=>other && vm.instance(other,K) && self.time>other.time?1:0);
  N(K,'getTimeZone',`()L${T};`,s=>s.zone.className?s.zone:{...O(T),name:'local',offset:null});
  N(K,'setTimeZone',`(L${T};)V`,(s,[v])=>{s.zone=vm.nonnull(v);});
  const date=(s: any)=>new Date(s.time+(s.zone.offset==null?0:s.zone.offset*60000));
  type DatePart = 'FullYear'|'Month'|'Date'|'Day'|'Hours'|'Minutes'|'Seconds'|'Milliseconds';
  const get=(s: any,part: DatePart)=>date(s)[`${s.zone.offset==null?'get':'getUTC'}${part}` as const]();
  N(K,'get','(I)I',(s,[f])=>{
    const getters: Record<number,DatePart>={1:'FullYear',2:'Month',5:'Date',7:'Day',11:'Hours',12:'Minutes',13:'Seconds',14:'Milliseconds'};
    if(getters[f])return get(s,getters[f])+(f===7?1:0);if(f===9)return get(s,'Hours')>=12?1:0;if(f===10)return get(s,'Hours')%12;
    vm.raise('java/lang/IllegalArgumentException','Unsupported Calendar field '+f);
  });
  N(K,'set','(II)V',(s,[f,v])=>{const setters: Record<number,Exclude<DatePart,'Day'>>={1:'FullYear',2:'Month',5:'Date',11:'Hours',12:'Minutes',13:'Seconds',14:'Milliseconds'},d=date(s);let part=setters[f];if(f===9){part='Hours';v=get(s,'Hours')%12+v*12;}if(f===10){part='Hours';v=(get(s,'Hours')>=12?12:0)+v;}if(!part)vm.raise('java/lang/IllegalArgumentException');d[`${s.zone.offset==null?'set':'setUTC'}${part}` as const](v);s.time=d.getTime()-(s.zone.offset==null?0:s.zone.offset*60000);});
  C('java/io/UTFDataFormatException','java/io/IOException');N('java/io/UTFDataFormatException','<init>','()V',()=>{});
  N('java/io/InputStream','<init>','()V',()=>{});
  for(const [name,desc]of [['readFully','([BII)V'],['readFully','([B)V'],['readUnsignedShort','()I']] as const)N('java/io/DataInput',name,desc,(s,a,t)=>vm.findMethod('java/io/DataInputStream',name,desc).fn(s,a,t));
  N('java/io/Reader','read','()I',s=>(function*(){const value=yield* vm.readerValue(s);return s.pos<value.length?value.charCodeAt(s.pos++):-1;})());
  N('java/io/InputStreamReader','read','([CII)I',(s,[a,off,len])=>(function*(){yield* vm.readerValue(s);vm.nonnull(a);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');if(!len)return 0;if(s.pos>=s.value.length)return -1;const n=Math.min(len,s.value.length-s.pos);for(let i=0;i<n;i++)a.data[off+i]=s.value.charCodeAt(s.pos++);return n;})());
  N('java/io/InputStreamReader','skip','(J)J',(s,[n])=>(function*(){yield* vm.readerValue(s);if(n<0n)vm.raise('java/lang/IllegalArgumentException');const count=Math.min(Number(n),s.value.length-s.pos);s.pos+=count;return BigInt(count);})());
}
