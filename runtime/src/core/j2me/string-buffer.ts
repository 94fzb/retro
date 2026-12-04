import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
export function installStringBuffer(vm: VM){
  const B='java/lang/StringBuffer',N=(n: string, d: string, f: NativeMethod)=>vm.native(B,n,d,f),str=(v: any)=>typeof vm.nonnull(v)==='string'?v:v.value;
  const ensure=(s: any,n: number)=>{if(n>s.capacity){const c=Math.max(n,s.capacity*2+2);vm.allocate((c-s.capacity)*2);s.capacity=c;}};
  for(const desc of ['()V','(I)V','(Ljava/lang/String;)V'])N('<init>',desc,(s,[value])=>{
    const text=desc.includes('String;')?str(value):'',capacity=desc==='(I)V'?value:text.length+16;
    if(capacity<0)vm.raise('java/lang/NegativeArraySizeException');vm.allocate(capacity*2);Object.assign(s,{value:text,capacity});
  });
  N('capacity','()I',s=>s.capacity);N('ensureCapacity','(I)V',(s,[n])=>ensure(s,n));
  N('setLength','(I)V',(s,[n])=>{if(n<0)vm.raise('java/lang/StringIndexOutOfBoundsException');ensure(s,n);s.value=n<s.value.length?s.value.slice(0,n):s.value+'\0'.repeat(n-s.value.length);});
  const chars=(a: any,off=0,len=a?.data.length)=>{vm.nonnull(a);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');return a.data.slice(off,off+len).map((c: any)=>String.fromCharCode(c)).join('');};
  const insert=(s: any,at: number,text: any)=>{if(at<0||at>s.value.length)vm.raise('java/lang/StringIndexOutOfBoundsException');ensure(s,s.value.length+text.length);s.value=s.value.slice(0,at)+text+s.value.slice(at);return s;};
  for(const desc of ['([C)Ljava/lang/StringBuffer;','([CII)Ljava/lang/StringBuffer;'])N('append',desc,(s,args)=>insert(s,s.value.length,chars(args[0],args[1],args[2])));
  N('insert','(I[C)Ljava/lang/StringBuffer;',(s,[at,a])=>insert(s,at,chars(a)));
  for(const type of ['I','J','F','D','Z','C','Ljava/lang/String;','Ljava/lang/Object;'])for(const name of ['append','insert']){
    N(name,`(${name==='insert'?'I':''}${type})L${B};`,(s,args)=>{
      const [at,v]=name==='insert'?args:[s.value.length,args[0]];
      if(type==='Ljava/lang/Object;'&&v!=null)return(function*(): Generator<any, any, any> {const text=yield {self:v,name:'toString',desc:'()Ljava/lang/String;'};return insert(s,at,str(text));})();
      const value=type==='C'?String.fromCharCode(v):type==='Z'?(v?'true':'false'):type==='D'||type==='F'?vm.findMethod('java/lang/'+(type==='D'?'Double':'Float'),'toString',`(${type})Ljava/lang/String;`).fn(null,[v]):v==null?'null':typeof v==='object'?str(v):String(v);
      return insert(s,at,value);
    });
  }
  N('reverse',`()L${B};`,s=>{s.value=Array.from(s.value).reverse().join('');return s;});
}
