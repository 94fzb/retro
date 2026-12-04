import {JavaThrow} from './vm.js';
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
export function installTextIO(vm: VM){
  const N=(c: string, n: string, d: string, f: NativeMethod)=>vm.native('java/io/'+c,n,d,f),O=(c: any)=>vm.object('java/io/'+c),str=(v: any)=>typeof vm.nonnull(v)==='string'?v:v.value;
  const chars=(a: any,off: number,len: number)=>{vm.nonnull(a);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');return a.data.slice(off,off+len).map((c: any)=>String.fromCharCode(c)).join('');};
  for(const name of ['Reader','Writer']){
    vm.nativeClass('java/io/'+name);
    N(name,'<init>','()V',s=>{s.lock=s;});N(name,'<init>','(Ljava/lang/Object;)V',(s,[lock])=>{s.lock=vm.nonnull(lock);});
  }
  vm.abstract('java/io/Reader','read','([CII)I');vm.abstract('java/io/Reader','close','()V');
  N('Reader','read','()I',s=>(function*(): Generator<any, any, any> {const a=vm.array('C',1),n=yield {self:s,name:'read',desc:'([CII)I',args:[a,0,1]};return n<0?-1:a.data[0];})());
  N('Reader','read','([C)I',(s,[a])=>(function*(): Generator<any, any, any> {vm.nonnull(a);return yield {self:s,name:'read',desc:'([CII)I',args:[a,0,a.data.length]};})());
  N('Reader','skip','(J)J',(s,[n])=>(function*(): Generator<any, any, any> {if(n<0n)vm.raise('java/lang/IllegalArgumentException');const a=vm.array('C',Math.min(2048,Number(n)));let total=0n;while(total<n){const read=yield {self:s,name:'read',desc:'([CII)I',args:[a,0,Math.min(a.data.length,Number(n-total))]};if(read<0)break;total+=BigInt(read);}return total;})());
  N('Reader','ready','()Z',()=>0);N('Reader','markSupported','()Z',()=>0);
  for(const [name,desc]of [['mark','(I)V'],['reset','()V']] as const)N('Reader',name,desc,()=>vm.raise('java/io/IOException','mark/reset is not supported'));
  N('InputStreamReader','ready','()Z',s=>{if(s.closed)vm.raise('java/io/IOException');return s.value!==undefined&&s.pos<s.value.length?1:0;});
  N('UTFDataFormatException','<init>','(Ljava/lang/String;)V',(s,[v])=>{s.message=v==null?'':str(v);});
  for(const [name,desc]of [['write','([CII)V'],['flush','()V'],['close','()V']] as const)vm.abstract('java/io/Writer',name,desc);
  N('Writer','write','(I)V',(s,[c])=>(function*(){const a=vm.array('C',1);a.data[0]=c&65535;yield {self:s,name:'write',desc:'([CII)V',args:[a,0,1]};})());
  N('Writer','write','([C)V',(s,[a])=>(function*(){vm.nonnull(a);yield {self:s,name:'write',desc:'([CII)V',args:[a,0,a.data.length]};})());
  for(const desc of ['(Ljava/lang/String;)V','(Ljava/lang/String;II)V'])N('Writer','write',desc,(s,[v,off=0,len=str(v).length])=>(function*(){const text=str(v);if(off<0||len<0||off+len>text.length)vm.raise('java/lang/IndexOutOfBoundsException');const a=vm.array('C',len);for(let i=0;i<len;i++)a.data[i]=text.charCodeAt(off+i);yield {self:s,name:'write',desc:'([CII)V',args:[a,0,len]};})());
  vm.nativeClass('java/io/OutputStreamWriter','java/io/Writer');
  const encode=(value: string,label: string)=>label==='utf-8'?new TextEncoder().encode(value):Array.from(value,c=>c.codePointAt(0)!>(label==='ascii'?127:255)?63:c.charCodeAt(0));
  for(const desc of ['(Ljava/io/OutputStream;)V','(Ljava/io/OutputStream;Ljava/lang/String;)V'])N('OutputStreamWriter','<init>',desc,(s,[stream,encoding='UTF-8'])=>{
    const label=str(encoding).toLowerCase().replaceAll('_','-'),labels: Record<string,string>={'utf8':'utf-8','utf-8':'utf-8','iso-8859-1':'latin1','iso8859-1':'latin1',latin1:'latin1','us-ascii':'ascii',ascii:'ascii'};
    if(!labels[label])vm.raise('java/io/UnsupportedEncodingException',label);Object.assign(s,{stream:vm.nonnull(stream),encoding:labels[label],closed:false,pending:''});
  });
  N('OutputStreamWriter','write','([CII)V',(s,[a,off,len])=>{if(s.closed)vm.raise('java/io/IOException','Writer is closed');let text=s.pending+chars(a,off,len);s.pending='';if(/[\ud800-\udbff]$/.test(text)){s.pending=text.slice(-1);text=text.slice(0,-1);}return vm.writeStreamBytes(s.stream,encode(text,s.encoding));});
  for(const name of ['flush','close'])N('OutputStreamWriter',name,'()V',s=>(function*(){if(s.closed){if(name==='close')return;vm.raise('java/io/IOException','Writer is closed');}
    if(name==='close'&&s.pending){const result=vm.writeStreamBytes(s.stream,encode('?',s.encoding));if(result?.next)yield* result;s.pending='';}
    yield {self:s.stream,name,desc:'()V'};if(name==='close')s.closed=true;
  })());
  N('PrintStream','<init>','(Ljava/io/OutputStream;)V',(s,[stream])=>{s.stream=vm.nonnull(stream);});
  N('PrintStream','setError','()V',s=>{s.error=true;});N('PrintStream','checkError','()Z',s=>s.error?1:0);
  const print=(s: any,text: string)=>(function*(){if(s.closed){s.error=true;return;}if(!s.stream){vm.host.log?.(text.replace(/\n$/,''));return;}try{const result=vm.writeStreamBytes(s.stream,new TextEncoder().encode(text));if(result?.next)yield* result;}catch(e){if(e instanceof JavaThrow&&vm.instance(e.object,'java/io/IOException'))s.error=true;else throw e;}})();
  for(const name of ['print','println'])for(const type of ['Z','C','I','J','F','D','[C','Ljava/lang/String;','Ljava/lang/Object;'])N('PrintStream',name,`(${type})V`,(s,[v])=>(function*(): Generator<any, any, any> {
    let text;if(type==='[C')text=chars(v,0,vm.nonnull(v).data.length);else if(type==='Z')text=v?'true':'false';else if(type==='C')text=String.fromCharCode(v);else if(type==='F'||type==='D')text=vm.findMethod('java/lang/'+(type==='F'?'Float':'Double'),'toString',`(${type})Ljava/lang/String;`).fn(null,[v]);else if(type==='Ljava/lang/Object;'&&v!=null)text=yield {self:v,name:'toString',desc:'()Ljava/lang/String;'};else text=v==null?'null':typeof v==='object'?str(v):String(v);
    yield* print(s,text+(name==='println'?'\n':''));
  })());
  N('PrintStream','println','()V',s=>print(s,'\n'));
  for(const name of ['flush','close'])N('PrintStream',name,'()V',s=>(function*(){if(s.stream)try{yield {self:s.stream,name,desc:'()V'};}catch(e){if(e instanceof JavaThrow&&vm.instance(e.object,'java/io/IOException'))s.error=true;else throw e;}if(name==='close')s.closed=true;})());
}
