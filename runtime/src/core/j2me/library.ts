import {JavaThrow} from './vm.js';
import type {HandsetBattery} from '../handset/devices.js';
import {handsetMemory} from '../handset/memory.js';
import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
import simProfile from '../handset/sim-profile.json' with {type: 'json'};
import { D, number, decodeMUTF8 } from './classfile.js';
import { Unsupported } from './vm.js';
import { installUtilities } from './utilities.js';
import { installTimers } from './timers.js';
import { installFoundation } from './foundation.js';
import { installTextIO } from './text-io.js';
import { javaDecoder } from './encoding.js';
import { installThreads } from './threads.js';
import { installStringBuffer } from './string-buffer.js';
import { installReferences } from './references.js';

const text = (x: any) => x == null ? 'null' : typeof x !== 'object' ? String(x) : x.value !== undefined ? String(x.value) : x.message || x.className;
const hash = (s: string) => { let n = 0; for (let i=0;i<s.length;i++) n=(Math.imul(n,31)+s.charCodeAt(i))|0; return n; };
export function installLibrary(vm: VM) {
  const C=(name: string, parent?: string | null, interfaces?: string[])=>vm.nativeClass(name,parent,interfaces);
  const N=(owner: string, name: string, desc: string, fn: NativeMethod, stat=false)=>vm.native(owner,name,desc,fn,stat);
  const O=(name: string)=>vm.object(name);
  const A=(type: string,values: any)=>{const a=vm.array(type,values.length);a.data=Array.from(values);return a;};
  const str=(x: number)=>text(vm.nonnull(x));
  C('java/lang/Object',null);
  for (const name of ['Class','String','StringBuffer','StringBuilder','System','Math','Thread','Integer','Long','Byte','Short','Boolean','Character','Float','Double','Runtime']) C('java/lang/'+name);
  C('java/lang/Runnable');vm.abstract('java/lang/Runnable','run','()V'); C('java/lang/Cloneable');
  const exceptions={Throwable:'Object',Error:'Throwable',Exception:'Throwable',RuntimeException:'Exception',NullPointerException:'RuntimeException',ArithmeticException:'RuntimeException',IndexOutOfBoundsException:'RuntimeException',ArrayIndexOutOfBoundsException:'IndexOutOfBoundsException',StringIndexOutOfBoundsException:'IndexOutOfBoundsException',NegativeArraySizeException:'RuntimeException',ClassCastException:'RuntimeException',ArrayStoreException:'RuntimeException',IllegalArgumentException:'RuntimeException',NumberFormatException:'IllegalArgumentException',IllegalStateException:'RuntimeException',IllegalMonitorStateException:'RuntimeException',InterruptedException:'Exception',StackOverflowError:'Error'};
  for (const [name,parent] of Object.entries(exceptions)) {
    const c='java/lang/'+name;C(c,'java/lang/'+parent);
    N(c,'<init>','()V',()=>{});N(c,'<init>','(Ljava/lang/String;)V',(s,[v])=>{s.message=text(v);});
  }
  N('java/lang/Throwable','getMessage','()Ljava/lang/String;',s=>s.message||null);
  N('java/lang/Throwable','printStackTrace','()V',s=>vm.host.log?.(`${s.className}: ${s.message||''}`));
  N('java/lang/Object','<init>','()V',()=>{});
  N('java/lang/Object','getClass','()Ljava/lang/Class;',s=>vm.classObject(vm.nameOf(s)));
  N('java/lang/Object','equals','(Ljava/lang/Object;)Z',(s,[v])=>s===v?1:0);
  const identities=new WeakMap();
  const identity=(s: any)=>{if(s==null)return 0;if(typeof s==='string')return hash(s);if(s.id!=null)return s.id|0;if(!identities.has(s))identities.set(s,vm.nextId++|0);return identities.get(s);};
  N('java/lang/Object','hashCode','()I',identity);
  N('java/lang/System','identityHashCode','(Ljava/lang/Object;)I',(_,[s])=>identity(s),true);
  for(const [name,value]of [['TRUE',true],['FALSE',false]] as const)vm.getClass('java/lang/Boolean').statics.set(name+'Ljava/lang/Boolean;',{...O('java/lang/Boolean'),value});
  N('java/lang/Object','toString','()Ljava/lang/String;',s=>`${s.className}@${s.id}`);
  N('java/lang/Class','getName','()Ljava/lang/String;',s=>s.name.replaceAll('/','.'));
  C('java/lang/ClassNotFoundException','java/lang/Exception');
  N('java/lang/Class','forName','(Ljava/lang/String;)Ljava/lang/Class;',(_,[v])=>{
    const name=str(v).replaceAll('.','/');
    // Reflection probes select handset-specific key maps (e.g. UC Browser).
    // Direct Samsung calls can use the shims without advertising a Samsung phone.
    if(name.startsWith('com/samsung/util/') && !vm.jar.files.has(name+'.class'))
      vm.raise('java/lang/ClassNotFoundException',str(v));
    if(!name.startsWith('[')&&!vm.classes.has(name)&&!vm.jar.files.has(name+'.class'))vm.raise('java/lang/ClassNotFoundException',str(v));
    const cls=vm.getClass(name);if(!cls.initialized)return(function*(){yield {initialize:name};return vm.classObject(name);})();
    return vm.classObject(name);
  },true);
  N('java/lang/Class','newInstance','()Ljava/lang/Object;',s=>(function*(){
    const cls=vm.getClass(s.name);if(s.name.startsWith('[')||(cls.access&1536))vm.raise('java/lang/InstantiationException',s.name);
    let ctor;try{ctor=vm.findMethod(s.name,'<init>','()V');}catch(e){if(e instanceof Unsupported)vm.raise('java/lang/InstantiationException',s.name);throw e;}
    if(ctor.owner.name!==s.name)vm.raise('java/lang/InstantiationException',s.name);
    if(!ctor.fn&&!(ctor.flags&1))vm.raise('java/lang/IllegalAccessException',s.name);
    yield {initialize:s.name};const object=O(s.name);yield {self:object,name:'<init>',desc:'()V'};return object;
  })());
  N('java/lang/Class','getResourceAsStream','(Ljava/lang/String;)Ljava/io/InputStream;',(s,[v])=>{
    const path=str(v),prefix=s.name.slice(0,s.name.lastIndexOf('/')+1);
    const name=(path.startsWith('/')?path:prefix+path).replace(/^\/+/, '');
    // Some localized suites use different case for a locale key and its resource.
    const data=vm.jar.files.get(name)??(/^[a-z]{2}-[A-Z]{2}$/.test(name)?vm.jar.files.get(name.toLowerCase()):undefined);
    return data?{...O('java/io/ByteArrayInputStream'),data:Array.from(data),pos:0}:null;
  });
  N('java/lang/System','currentTimeMillis','()J',()=>BigInt(Math.floor(vm.clock)),true);
  N('java/lang/System','gc','()V',()=>{},true);
  vm.exit=(status=0,reason='notifyDestroyed',thread)=>{
    if(vm.stopped)return;vm.stopped=true;vm.exitCode=status;
    const caller=thread?.frames.at(-1),location=caller?`${caller.method.owner.name}.${caller.method.name} @${caller.lastPC}`:'';
    if(reason==='System.exit')vm.host.log?.(`软件调用 System.exit(${status})${location?'，位置 '+location:''}`);
    for(const p of vm.mediaPlayers?.values()||[]){p.state=0;p.serial++;vm.host.audio?.({action:'close',id:p.id,serial:p.serial});}vm.mediaPlayers?.clear();
    vm.host.exited?.({status,reason,location});
  };
  N('java/lang/System','exit','(I)V',(_,[status],thread)=>vm.exit(status,'System.exit',thread),true);
  N('java/lang/System','getProperty','(Ljava/lang/String;)Ljava/lang/String;',(_,[v])=>{
    const key=str(v);
    // Java ME on Symbian OS, §3.2.6 (p. 122): Nokia exposes a percentage.
    if(key==='com.nokia.mid.batterylevel'){
      const battery: HandsetBattery | undefined=vm.host.battery;
      const level=battery?.read().level;
      return level!==undefined && level>=0 && level<=1 ? String(Math.round(level*100)) : null;
    }
    return ({'microedition.platform':vm.platform||'RetroSoftware','microedition.encoding':'UTF-8','microedition.configuration':'CLDC-1.1','microedition.profiles':'MIDP-2.0','microedition.locale':'zh-CN','microedition.io.file.FileConnection.version':vm.openFile?'1.0':null,'fileconn.dir.memorycard':vm.openFile?'file:///MemoryCard/':null,...vm.fileProperties,
      'com.nokia.mid.imsi':simProfile.imsi,'phone.imsi':simProfile.imsi,'retro.sim.operatorName':simProfile.operatorName,
      'file.separator':'/','supports.mixing':'false','supports.audio.capture':'false','supports.video.capture':'false','supports.recording':'false'} as Record<string,string|null>)[key]??null;
  },true);
  N('java/lang/System','arraycopy','(Ljava/lang/Object;ILjava/lang/Object;II)V',(_,[a,from,b,to,len])=>{
    vm.nonnull(a);vm.nonnull(b);
    if(!a.data||!b.data)vm.raise('java/lang/ArrayStoreException');
    if(from<0||to<0||len<0||from+len>a.data.length||to+len>b.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');
    const primitive=(n: string)=>/^\[[BCDFIJSZ]$/.test(n);
    if((primitive(a.className)||primitive(b.className))&&a.className!==b.className)vm.raise('java/lang/ArrayStoreException');
    const copy=a.data.slice(from,from+len);
    for(let i=0;i<len;i++){
      if(!primitive(b.className)&&copy[i]!=null){const type=b.className.slice(1);if(!vm.instance(copy[i],type[0]==='L'?type.slice(1,-1):type))vm.raise('java/lang/ArrayStoreException');}
      b.data[to+i]=copy[i];
    }
  },true);
  for (const desc of ['()V','(Ljava/lang/Runnable;)V']) N('java/lang/Thread','<init>',desc,(s,[r])=>{s.runnable=r||s;});
  N('java/lang/Thread','start','()V',s=>{if(s.started)vm.raise('java/lang/IllegalThreadStateException');s.started=true;s.thread=vm.spawn(vm.nameOf(s.runnable),'run','()V',s.runnable);});
  C('java/lang/IllegalThreadStateException','java/lang/IllegalArgumentException');
  N('java/lang/Thread','run','()V',()=>{});
  N('java/lang/Thread','sleep','(J)V',(_,[ms],t)=>{if(ms<0n)vm.raise('java/lang/IllegalArgumentException');t.wakeAt=vm.clock+Math.max(1,Number(ms));},true);
  N('java/lang/Thread','yield','()V',(_,a,t)=>{t.yielded=true;t.wakeAt=vm.clock+1;},true);
  N('java/lang/Thread','setPriority','(I)V',(s,[v])=>{if(v<1||v>10)vm.raise('java/lang/IllegalArgumentException');s.priority=v;});
  N('java/lang/Thread','getPriority','()I',s=>s.priority||5);
  N('java/lang/Thread','isAlive','()Z',s=>vm.threads.includes(s.thread)?1:0);
  for(const desc of ['()V','(J)V'])N('java/lang/Object','wait',desc,(s,[ms=0n],t)=>{
    s=vm.monitorTarget(s);if(s.monitor?.owner!==t.id)vm.raise('java/lang/IllegalMonitorStateException');
    if(ms<0n)vm.raise('java/lang/IllegalArgumentException');
    t.waiting={object:s,depth:s.monitor.depth,notified:false};s.monitor={owner:0,depth:0};t.wakeAt=ms?vm.clock+Number(ms):0;
  });
  for(const name of ['notify','notifyAll'])N('java/lang/Object',name,'()V',(s,a,t)=>{
    s=vm.monitorTarget(s);if(s.monitor?.owner!==t.id)vm.raise('java/lang/IllegalMonitorStateException');
    for(const target of vm.threads)if(target.waiting?.object===s&&!target.waiting.notified){target.waiting.notified=true;target.wakeAt=0;if(name==='notify')break;}
  });
  // Strings remain UTF-16, matching Java char indexing; constructed Strings are distinct objects.
  const S='java/lang/String';
  N(S,'<init>','()V',s=>{s.value='';});
  N(S,'<init>','(Ljava/lang/String;)V',(s,[v])=>{s.value=str(v);});
  N(S,'<init>','(Ljava/lang/StringBuffer;)V',(s,[v])=>{s.value=vm.nonnull(v).value;});
  for(const desc of ['([C)V','([CII)V'])N(S,'<init>',desc,(s,[a,off=0,len=a.data.length])=>{if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');s.value=a.data.slice(off,off+len).map((x: number)=>String.fromCharCode(x)).join('');});
  for(const desc of ['([B)V','([BLjava/lang/String;)V','([BII)V','([BIILjava/lang/String;)V'])N(S,'<init>',desc,(s,args)=>{
    const [a]=args;vm.nonnull(a);const off=typeof args[1]==='number'?args[1]:0,len=typeof args[2]==='number'?args[2]:a.data.length;
    if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/StringIndexOutOfBoundsException');
    const encoding=desc.includes('Ljava/lang/String;')?args.at(-1):'UTF-8';
    s.value=javaDecoder(vm,encoding).decode(new Uint8Array(a.data.slice(off,off+len)));
  });
  N(S,'length','()I',s=>str(s).length);N(S,'toString','()Ljava/lang/String;',s=>s);
  N(S,'equals','(Ljava/lang/Object;)Z',(s,[v])=>v!=null&&vm.nameOf(v)===S&&str(s)===text(v)?1:0);
  N(S,'equalsIgnoreCase','(Ljava/lang/String;)Z',(s,[v])=>v!=null&&str(s).toLowerCase()===text(v).toLowerCase()?1:0);
  N(S,'hashCode','()I',s=>hash(str(s)));
  N(S,'charAt','(I)C',(s,[i])=>{const v=str(s);if(i<0||i>=v.length)vm.raise('java/lang/StringIndexOutOfBoundsException');return v.charCodeAt(i);});
  for(const desc of ['(I)Ljava/lang/String;','(II)Ljava/lang/String;'])N(S,'substring',desc,(s,[a,b=str(s).length])=>{if(a<0||b<a||b>str(s).length)vm.raise('java/lang/StringIndexOutOfBoundsException');return str(s).slice(a,b);});
  for(const name of ['trim','toUpperCase','toLowerCase'])N(S,name,'()Ljava/lang/String;',s=>str(s)[name]());
  N(S,'concat','(Ljava/lang/String;)Ljava/lang/String;',(s,[v])=>str(s)+str(v));
  for(const desc of ['(I)I','(II)I','(Ljava/lang/String;)I','(Ljava/lang/String;I)I'])N(S,'indexOf',desc,(s,[v,from=0])=>str(s).indexOf(typeof v==='number'?String.fromCharCode(v):str(v),from));
  N(S,'startsWith','(Ljava/lang/String;)Z',(s,[v])=>str(s).startsWith(str(v))?1:0);
  N(S,'endsWith','(Ljava/lang/String;)Z',(s,[v])=>str(s).endsWith(str(v))?1:0);
  N(S,'replace','(CC)Ljava/lang/String;',(s,[a,b])=>str(s).replaceAll(String.fromCharCode(a),String.fromCharCode(b)));
  N(S,'toCharArray','()[C',s=>A('C',Array.from({length:str(s).length},(_,i)=>str(s).charCodeAt(i))));
  N(S,'getBytes','()[B',s=>A('B',new TextEncoder().encode(str(s)).map(x=>x)),false);
  for(const type of ['I','J','F','D','Z','C','Ljava/lang/Object;'])N(S,'valueOf',`(${type})Ljava/lang/String;`,(_,[v])=>type==='C'?String.fromCharCode(v):type==='Z'?(v?'true':'false'):type==='D'?String(number(v)):text(v),true);
  for(const owner of ['java/lang/StringBuffer','java/lang/StringBuilder']){
    for(const desc of ['()V','(I)V','(Ljava/lang/String;)V'])N(owner,'<init>',desc,(s,[v])=>{s.value=typeof v==='string'?v:'';});
    for(const type of ['I','J','F','D','Z','C','Ljava/lang/String;','Ljava/lang/Object;'])N(owner,'append',`(${type})L${owner};`,(s,[v])=>{s.value+=type==='C'?String.fromCharCode(v):type==='Z'?(v?'true':'false'):type==='D'?String(number(v)):text(v);return s;});
    N(owner,'toString','()Ljava/lang/String;',s=>s.value);N(owner,'length','()I',s=>s.value.length);
    N(owner,'setLength','(I)V',(s,[v])=>{if(v<0)vm.raise('java/lang/IndexOutOfBoundsException');s.value=v<s.value.length?s.value.slice(0,v):s.value+'\0'.repeat(v-s.value.length);});
    N(owner,'charAt','(I)C',(s,[i])=>{if(i<0||i>=s.value.length)vm.raise('java/lang/StringIndexOutOfBoundsException');return s.value.charCodeAt(i);});
    for(const type of ['C','I','Ljava/lang/String;'])N(owner,'insert',`(I${type})L${owner};`,(s,[at,v])=>{if(at<0||at>s.value.length)vm.raise('java/lang/StringIndexOutOfBoundsException');const value=type==='C'?String.fromCharCode(v):text(v);s.value=s.value.slice(0,at)+value+s.value.slice(at);return s;});
    N(owner,'delete',`(II)L${owner};`,(s,[from,to])=>{if(from<0||to<from||from>s.value.length)vm.raise('java/lang/StringIndexOutOfBoundsException');s.value=s.value.slice(0,from)+s.value.slice(to);return s;});
  }
  N('java/lang/Integer','<init>','(I)V',(s,[v])=>{s.value=v;});N('java/lang/Integer','intValue','()I',s=>s.value);
  N('java/lang/Integer','toString','(I)Ljava/lang/String;',(_,[v])=>String(v),true);
  N('java/lang/Integer','parseInt','(Ljava/lang/String;)I',(_,[v])=>{if(!/^[+-]?\d+$/.test(str(v)))vm.raise('java/lang/NumberFormatException');const n=Number(str(v));if(n<-2147483648||n>2147483647)vm.raise('java/lang/NumberFormatException');return n;},true);
  N('java/lang/Integer','valueOf','(Ljava/lang/String;)Ljava/lang/Integer;',(_,[v])=>({...O('java/lang/Integer'),value:vm.findMethod('java/lang/Integer','parseInt','(Ljava/lang/String;)I').fn(null,[v])}),true);
  const floatBits=new DataView(new ArrayBuffer(4));
  N('java/lang/Float','floatToIntBits','(F)I',(_,[v])=>{if(Number.isNaN(v))return 0x7fc00000;floatBits.setFloat32(0,v);return floatBits.getInt32(0);},true);
  N('java/lang/Float','intBitsToFloat','(I)F',(_,[v])=>{floatBits.setInt32(0,v);return floatBits.getFloat32(0);},true);
  N('java/lang/Integer','parseInt','(Ljava/lang/String;I)I',(_,[v,radix])=>{
    if(v==null||radix<2||radix>36)vm.raise('java/lang/NumberFormatException');let value=str(v),sign=1,n=0;
    if(value[0]==='-'||value[0]==='+'){sign=value[0]==='-'?-1:1;value=value.slice(1);}if(!value.length)vm.raise('java/lang/NumberFormatException');
    for(const c of value.toLowerCase()){const d='0123456789abcdefghijklmnopqrstuvwxyz'.indexOf(c);if(d<0||d>=radix)vm.raise('java/lang/NumberFormatException');n=n*radix+d;if(n>(sign===1?2147483647:2147483648))vm.raise('java/lang/NumberFormatException');}return n*sign;
  },true);
  for(const [name,type]of [['Byte','B'],['Short','S'],['Integer','I']] as const){
    const cls='java/lang/'+name;N(cls,'<init>',`(${type})V`,(s,[v])=>{s.value=v;});
    N(cls,'byteValue','()B',s=>(s.value<<24)>>24);N(cls,'shortValue','()S',s=>(s.value<<16)>>16);N(cls,'intValue','()I',s=>s.value);N(cls,'toString','()Ljava/lang/String;',s=>String(s.value));N(cls,'hashCode','()I',s=>s.value);N(cls,'equals','(Ljava/lang/Object;)Z',(s,[v])=>v?.className===cls&&v.value===s.value?1:0);
  }
  N('java/lang/Runtime','getRuntime','()Ljava/lang/Runtime;',()=>O('java/lang/Runtime'),true);
  N('java/lang/Runtime','totalMemory','()J',()=>BigInt(handsetMemory.javaAllocationBudget));
  N('java/lang/Runtime','freeMemory','()J',()=>BigInt(Math.max(0,handsetMemory.javaAllocationBudget-vm.allocated)));
  N('java/lang/Runtime','gc','()V',()=>{});
  C('java/util/Date');N('java/util/Date','<init>','()V',s=>{s.time=vm.clock;});N('java/util/Date','<init>','(J)V',(s,[time])=>{s.time=Number(time);});N('java/util/Date','getTime','()J',s=>BigInt(Math.trunc(s.time)));
  for(const [name,fn] of Object.entries<(a:number,b:number)=>number>({abs:Math.abs,min:Math.min,max:Math.max}))for(const type of ['I','F','D'])N('java/lang/Math',name,`(${type}${name==='abs'?'':type})${type}`,(_,a)=>{const v=fn(number(a[0]),number(a[1]));return type==='D'?D(v):type==='I'?v|0:Math.fround(v);},true);
  for(const name of ['sin','cos','tan','sqrt','floor','ceil'] as const)N('java/lang/Math',name,'(D)D',(_,[v])=>D(Math[name](number(v))),true);
  N('java/lang/Math','toDegrees','(D)D',(_,[v])=>D(number(v)*180/Math.PI),true);
  C('java/util/Random');
  const seed=(o: any,v: any)=>{o.seed=(BigInt(v)^0x5deece66dn)&((1n<<48n)-1n);};
  const bits=(o: any,n: number)=>{o.seed=(o.seed*0x5deece66dn+11n)&((1n<<48n)-1n);return Number(o.seed>>BigInt(48-n));};
  N('java/util/Random','<init>','()V',s=>seed(s,BigInt(Math.floor(vm.clock)+s.id)));
  N('java/util/Random','<init>','(J)V',(s,[v])=>seed(s,v));N('java/util/Random','setSeed','(J)V',(s,[v])=>seed(s,v));
  N('java/util/Random','nextInt','()I',s=>bits(s,32)|0);
  N('java/util/Random','nextInt','(I)I',(s,[n])=>{if(n<=0)vm.raise('java/lang/IllegalArgumentException');if((n&-n)===n)return Number((BigInt(n)*BigInt(bits(s,31)))>>31n);let b,v;do{b=bits(s,31);v=b%n;}while((b-v+(n-1)|0)<0);return v;});
  N('java/util/Random','nextLong','()J',s=>BigInt.asIntN(64,(BigInt(bits(s,32)|0)<<32n)+BigInt(bits(s,32)|0)));
  N('java/util/Random','nextFloat','()F',s=>Math.fround(bits(s,24)/16777216));
  N('java/util/Random','nextDouble','()D',s=>D((bits(s,26)*134217728+bits(s,27))/9007199254740992));
  C('java/util/Vector');C('java/util/Stack','java/util/Vector');C('java/util/Hashtable');C('java/util/Enumeration');C('java/util/NoSuchElementException','java/lang/RuntimeException');C('java/util/EmptyStackException','java/lang/RuntimeException');
  for(const owner of ['java/util/Vector','java/util/Stack'])for(const desc of ['()V','(I)V','(II)V'])N(owner,'<init>',desc,s=>{s.data=[];});
  const V='java/util/Vector';
  N(V,'size','()I',s=>s.data.length);N(V,'isEmpty','()Z',s=>s.data.length?0:1);
  N(V,'addElement','(Ljava/lang/Object;)V',(s,[v])=>{s.data.push(v);});
  N(V,'elementAt','(I)Ljava/lang/Object;',(s,[i])=>{vm.bounds(s,i);return s.data[i];});
  N(V,'firstElement','()Ljava/lang/Object;',s=>{if(!s.data.length)vm.raise('java/util/NoSuchElementException');return s.data[0];});
  N(V,'lastElement','()Ljava/lang/Object;',s=>{if(!s.data.length)vm.raise('java/util/NoSuchElementException');return s.data.at(-1);});
  N(V,'insertElementAt','(Ljava/lang/Object;I)V',(s,[v,i])=>{if(i<0||i>s.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');s.data.splice(i,0,v);});
  N(V,'setElementAt','(Ljava/lang/Object;I)V',(s,[v,i])=>{vm.bounds(s,i);s.data[i]=v;});
  N(V,'removeElementAt','(I)V',(s,[i])=>{vm.bounds(s,i);s.data.splice(i,1);});
  N(V,'removeAllElements','()V',s=>{s.data=[];});
  N(V,'removeElement','(Ljava/lang/Object;)Z',(s,[v])=>{const i=s.data.indexOf(v);if(i<0)return 0;s.data.splice(i,1);return 1;});
  N(V,'contains','(Ljava/lang/Object;)Z',(s,[v])=>s.data.includes(v)?1:0);
  N(V,'indexOf','(Ljava/lang/Object;)I',(s,[v])=>s.data.indexOf(v));
  N(V,'copyInto','([Ljava/lang/Object;)V',(s,[a])=>{vm.nonnull(a);if(a.data.length<s.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');for(let i=0;i<s.data.length;i++)a.data[i]=s.data[i];});
  N('java/util/Stack','pop','()Ljava/lang/Object;',s=>{if(!s.data.length)vm.raise('java/util/EmptyStackException');return s.data.pop();});
  N('java/util/Stack','push','(Ljava/lang/Object;)Ljava/lang/Object;',(s,[v])=>{s.data.push(v);return v;});
  N('java/util/Stack','peek','()Ljava/lang/Object;',s=>{if(!s.data.length)vm.raise('java/util/EmptyStackException');return s.data.at(-1);});
  const H='java/util/Hashtable',key=(v: any)=>vm.nameOf(v)==='java/lang/String'?'s:'+str(v):['java/lang/Byte','java/lang/Short','java/lang/Integer','java/lang/Long','java/lang/Character'].includes(vm.nameOf(v))?v.className+':'+v.value:v;
  for(const desc of ['()V','(I)V'])N(H,'<init>',desc,(s,[capacity=11])=>{if(capacity<0)vm.raise('java/lang/IllegalArgumentException');s.map=new Map();});
  // Some MIDlets persist the Java collection representation in RMS.
  N(H,'toString','()Ljava/lang/String;',function*(s:any):Generator<any,string,any>{
    const parts:string[]=[];
    function* render(v:any):Generator<any,string,any>{
      if(v===s)return '(this Map)';
      if(typeof v==='string')return v;
      return str(yield {self:v,name:'toString',desc:'()Ljava/lang/String;',args:[]});
    }
    for(const {key,value} of Array.from(s.map.values()) as any[]){
      parts.push((yield* render(key))+'='+(yield* render(value)));
    }
    return '{'+parts.join(', ')+'}';
  });
  // Object keys can implement value semantics in guest bytecode. Keep the
  // string/boxed-number fast path, and dispatch both methods for other keys.
  function access(table:any,k:any,operation:string,value?:any){
    const direct=key(vm.nonnull(k));
    if(operation==='put')vm.nonnull(value);
    function finish(id:any,hash?:number){
      const old=table.map.get(id);
      if(operation==='containsKey')return old?1:0;
      if(operation==='put'){
        if(old){const previous=old.value;old.value=value;return previous;}
        table.map.set(id,{key:k,value,hash});
        if(hash!==undefined){
          table.buckets??=new Map();
          if(!table.buckets.has(hash))table.buckets.set(hash,new Set());
          table.buckets.get(hash).add(id);
        }
      }else if(operation==='remove'&&old){
        table.map.delete(id);
        if(hash!==undefined){
          const bucket=table.buckets.get(hash);
          bucket.delete(id);if(!bucket.size)table.buckets.delete(hash);
        }
      }
      return old?.value??null;
    }
    if(typeof direct==='string')return finish(direct);
    return (function*():Generator<any,any,any>{
      const hash=yield {self:k,name:'hashCode',desc:'()I',args:[]};
      const bucket=table.buckets?.get(hash);
      if(bucket)for(const id of bucket){
        const entry=table.map.get(id);
        if(entry&&(entry.key===k||(yield {self:entry.key,name:'equals',desc:'(Ljava/lang/Object;)Z',args:[k]})))return finish(id,hash);
      }
      return operation==='put'?finish({},hash):operation==='containsKey'?0:null;
    })();
  }
  for(const op of ['get','put','containsKey','remove']){
    const desc=op==='put'?'(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;':op==='containsKey'?'(Ljava/lang/Object;)Z':'(Ljava/lang/Object;)Ljava/lang/Object;';
    N(H,op,desc,(s,[k,v])=>access(s,k,op,v));
  }
  N(H,'clear','()V',s=>{s.map.clear();s.buckets?.clear();});N(H,'isEmpty','()Z',s=>s.map.size?0:1);
  N(H,'size','()I',s=>s.map.size);
  N(H,'keys','()Ljava/util/Enumeration;',s=>({...O('java/util/Enumeration'),data:[...s.map.values()].map(e=>e.key),pos:0}));
  N(H,'elements','()Ljava/util/Enumeration;',s=>({...O('java/util/Enumeration'),data:[...s.map.values()].map(e=>e.value),pos:0}));
  N(V,'elements','()Ljava/util/Enumeration;',s=>({...O('java/util/Enumeration'),data:[...s.data],pos:0}));
  N('java/util/Enumeration','hasMoreElements','()Z',s=>s.pos<s.data.length?1:0);
  N('java/util/Enumeration','nextElement','()Ljava/lang/Object;',s=>{if(s.pos>=s.data.length)vm.raise('java/util/NoSuchElementException');return s.data[s.pos++];});
  installIO(vm,N,C,O,A,str,text);
  installUtilities(vm);installReferences(vm);
  installFoundation(vm);
  installTextIO(vm);
  installThreads(vm);installStringBuffer(vm);
  installTimers(vm);
}

function installIO(vm: VM, N: VM['native'], C: VM['nativeClass'], O: VM['object'], A: (type: string, data: ArrayLike<any>) => any, str: (value: any) => string, text: (value: any) => string){
  for(const [name,parent] of Object.entries({IOException:'java/lang/Exception',EOFException:'java/io/IOException',UnsupportedEncodingException:'java/io/IOException',InterruptedIOException:'java/io/IOException'})){
    C('java/io/'+name,parent);N('java/io/'+name,'<init>','()V',()=>{});N('java/io/'+name,'<init>','(Ljava/lang/String;)V',(s: any,[v]: any[])=>{s.message=text(v);});
  }
  C('java/io/InputStream');C('java/io/OutputStream');C('java/io/Reader');C('java/io/DataInput');C('java/io/DataOutput');
  C('java/io/ByteArrayInputStream','java/io/InputStream');C('java/io/DataInputStream','java/io/InputStream',['java/io/DataInput']);
  C('java/io/ByteArrayOutputStream','java/io/OutputStream');C('java/io/DataOutputStream','java/io/OutputStream',['java/io/DataOutput']);
  C('java/io/InputStreamReader','java/io/Reader');C('java/io/PrintStream','java/io/OutputStream');
  const inp=(s: any): any=>s.stream?inp(s.stream):s, out=(s: any): any=>s.stream?out(s.stream):s;
  // ByteArrayInputStream must see later writes to its source array.
  const endOf=(s:any):number=>s.end??s.data.length;
  N('java/io/ByteArrayInputStream','<init>','([B)V',(s: any,[v]: any[])=>{s.data=vm.nonnull(v).data;s.pos=s.mark=0;});
  N('java/io/ByteArrayInputStream','<init>','([BII)V',(s: any,[v,offset,length]: any[])=>{vm.nonnull(v);if(offset<0||length<0||offset>v.data.length)vm.raise('java/lang/IndexOutOfBoundsException');s.data=v.data;s.pos=s.mark=offset;s.end=Math.min(v.data.length,offset+length);});
  const BO='java/io/ByteArrayOutputStream',bufKey=BO+'.buf[B',countKey=BO+'.countI';
  vm.getClass(BO).fields.push({name:'buf',desc:'[B',flags:4},{name:'count',desc:'I',flags:4});
  for(const desc of ['()V','(I)V'])N(BO,'<init>',desc,(s: any,[capacity=32])=>{if(capacity<0)vm.raise('java/lang/IllegalArgumentException');s.fields.set(bufKey,vm.array('B',capacity));s.fields.set(countKey,0);});
  vm.outputBytes=(s: any)=>s.fields?.get(bufKey)?.data.slice(0,s.fields.get(countKey))||s.data||[];
  const write=(s: any,bytes: Uint8Array | number[],direct=false)=>{
    s=out(s);
    if(s.writeBytes)return s.writeBytes(bytes);
    if(!direct&&vm.findMethod(vm.nameOf(s),'write','(I)V').owner.name!=='java/io/OutputStream')return(function*(){for(const b of bytes)yield {self:s,name:'write',desc:'(I)V',args:[b&255]};})();
    const buffer=s.fields?.get(bufKey);if(!buffer&&!s.data)vm.raise('java/io/IOException','OutputStream.write has no implementation');
    const count=buffer?s.fields.get(countKey):s.data.length;
    if(s.limit&&count+bytes.length>s.limit)vm.raise('java/io/IOException','Output exceeds limit');
    if(buffer){
      let target=buffer;if(count+bytes.length>buffer.data.length){target=vm.array('B',Math.max(count+bytes.length,buffer.data.length*2));for(let i=0;i<count;i++)target.data[i]=buffer.data[i];s.fields.set(bufKey,target);}
      for(let i=0;i<bytes.length;i++)target.data[count+i]=bytes[i]<<24>>24;s.fields.set(countKey,count+bytes.length);
    }else for(const b of bytes)s.data.push(b&255);
  };
  vm.writeStreamBytes=write;
  N('java/io/DataInputStream','<init>','(Ljava/io/InputStream;)V',(s: any,[v]: any[])=>{s.stream=vm.nonnull(v);});
  N('java/io/DataOutputStream','<init>','(Ljava/io/OutputStream;)V',(s: any,[v]: any[])=>{s.stream=vm.nonnull(v);});
  for(const desc of ['(Ljava/io/InputStream;)V','(Ljava/io/InputStream;Ljava/lang/String;)V'])N('java/io/InputStreamReader','<init>',desc,(s: any,[v,encoding='UTF-8']: any[])=>{
    s.source=vm.nonnull(v);s.decoder=javaDecoder(vm,encoding);s.pos=0;
  });
  vm.readerValue=function*(s: any){if(s.closed)vm.raise('java/io/IOException','Reader is closed');if(s.value===undefined)s.value=s.decoder.decode(yield* vm.readStreamBytes(s.source));return s.value;};
  N('java/io/InputStreamReader','read','()I',(s: any)=>(function*(){const value=yield* vm.readerValue(s);return s.pos<value.length?value.charCodeAt(s.pos++):-1;})());
  for(const owner of ['java/io/InputStream','java/io/OutputStream']){N(owner,'<init>','()V',()=>{});N(owner,'close','()V',()=>{});}
  N('java/io/InputStreamReader','close','()V',(s: any)=>(function*(){s.closed=true;yield {self:s.source,name:'close',desc:'()V'};})());
  N('java/io/OutputStream','flush','()V',()=>{});
  function* readJava(source: any) : Generator<any, any, any> { return yield {self:source,name:'read',desc:'()I',args:[]}; }
  function* readJavaBytes(source: any,count: number,exact=false) {
    const bytes=[];
    while(bytes.length<count){const b=yield* readJava(source);if(b<0){if(exact)vm.raise('java/io/EOFException');break;}bytes.push(b&255);}
    return bytes;
  }
  const copyInput=(s:any,a:any,off:number,n:number)=>{
    // System.arraycopy semantics even when read() writes back into the same buffer.
    if(a.data===s.data)a.data.copyWithin(off,s.pos,s.pos+n);
    else for(let i=0;i<n;i++)a.data[off+i]=s.data[s.pos+i]<<24>>24;
    s.pos+=n;
  };
  vm.readStreamBytes=function*(stream){const source=inp(vm.nonnull(stream));if(source.data){const bytes=new Uint8Array(source.data.slice(source.pos,endOf(source)));source.pos=endOf(source);return bytes;}const bytes=yield* readJavaBytes(source,8*1024*1024+1);if(bytes.length>8*1024*1024)vm.raise('java/io/IOException','Input exceeds 8 MB');return new Uint8Array(bytes);};
  N('java/io/InputStream','read','()I',(s: any)=>{s=inp(s);if(s.data)return s.pos<endOf(s)?s.data[s.pos++]&255:-1;if(vm.findMethod(vm.nameOf(s),'read','()I').owner.name==='java/io/InputStream')vm.raise('java/io/IOException','InputStream.read has no implementation');return readJava(s);});
  N('java/io/InputStream','available','()I',(s: any)=>{s=inp(s);return s.data?Math.max(0,endOf(s)-s.pos):0;});
  N('java/io/InputStream','mark','(I)V',(s: any)=>{s=inp(s);if(s.data)s.mark=s.pos;});N('java/io/InputStream','reset','()V',(s: any)=>{s=inp(s);if(!s.data)vm.raise('java/io/IOException','mark/reset is not supported');s.pos=s.mark||0;});N('java/io/InputStream','markSupported','()Z',(s: any)=>inp(s).data?1:0);
  N('java/io/InputStream','skip','(J)J',(s: any,[amount]: any[])=>{s=inp(s);if(!s.data)return(function*(){return BigInt((yield* readJavaBytes(s,Math.max(0,Number(amount)))).length);})();const n=Math.min(Math.max(0,Number(amount)),endOf(s)-s.pos);s.pos+=n;return BigInt(n);});
  N('java/io/DataInputStream','skipBytes','(I)I',(s: any,[amount]: any[])=>{s=inp(s);if(!s.data)return(function*(){return (yield* readJavaBytes(s,Math.max(0,amount))).length;})();const n=Math.min(Math.max(0,amount),endOf(s)-s.pos);s.pos+=n;return n;});
  for(const desc of ['([B)V','([BII)V'])N('java/io/DataInputStream','readFully',desc,(s: any,[a,off=0,len=a?.data.length]: any[])=>{vm.nonnull(a);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');s=inp(s);if(!s.data)return(function*(){for(let i=0;i<len;i++){const b=yield* readJava(s);if(b<0)vm.raise('java/io/EOFException');a.data[off+i]=b<<24>>24;}})();const n=Math.min(len,endOf(s)-s.pos);copyInput(s,a,off,n);if(n<len)vm.raise('java/io/EOFException');});
  for(const desc of ['([B)I','([BII)I'])N('java/io/InputStream','read',desc,(s: any,[a,off=0,len=a?.data.length]: any[])=>{vm.nonnull(a);s=inp(s);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');if(!len)return 0;if(!s.data)return(function*(){let i=0;for(;i<len;i++){let b;try{b=yield* readJava(s);}catch(e){if(i&&e instanceof JavaThrow&&vm.instance(e.object,'java/io/IOException'))return i;throw e;}if(b<0)break;a.data[off+i]=b<<24>>24;}return i||-1;})();if(s.pos>=endOf(s))return -1;const n=Math.min(len,endOf(s)-s.pos);copyInput(s,a,off,n);return n;});
  N('java/io/OutputStream','write','(I)V',(s: any,[v]: any[])=>write(s,[v],true));
  for(const desc of ['([B)V','([BII)V'])N('java/io/OutputStream','write',desc,(s: any,[a,off=0,len=a?.data.length]: any[])=>{vm.nonnull(a);if(off<0||len<0||off+len>a.data.length)vm.raise('java/lang/IndexOutOfBoundsException');return write(s,a.data.slice(off,off+len));});
  N(BO,'size','()I',(s: any)=>s.fields.get(countKey));
  N(BO,'reset','()V',(s: any)=>{s.fields.set(countKey,0);});
  N(BO,'toByteArray','()[B',(s: any)=>A('B',vm.outputBytes(s).map((v: number)=>(v<<24)>>24)));
  const take=(s: any,n: number)=>{s=inp(s);if(s.pos+n>endOf(s))vm.raise('java/io/EOFException');const b=new Uint8Array(s.data.slice(s.pos,s.pos+n));s.pos+=n;return new DataView(b.buffer);};
  const withBytes=(s: any,n: number,fn: (value0: DataView<any>) => any)=>{s=inp(s);if(s.data)return fn(take(s,n));return(function*(){const bytes=new Uint8Array(yield* readJavaBytes(s,n,true));return fn(new DataView(bytes.buffer));})();};
  for(const [name,n,get,type] of [['Byte',1,'getInt8','B'],['UnsignedByte',1,'getUint8','I'],['Short',2,'getInt16','S'],['UnsignedShort',2,'getUint16','I'],['Char',2,'getUint16','C'],['Int',4,'getInt32','I'],['Long',8,'getBigInt64','J'],['Float',4,'getFloat32','F'],['Double',8,'getFloat64','D']] as const)N('java/io/DataInputStream','read'+name,'()'+type,(s: any)=>withBytes(s,n,(view: any)=>type==='D'?D(view[get](0)):view[get](0)));
  const readUTF=(s: any)=>(function*(){const result=withBytes(s,2,(view: any)=>view.getUint16(0)),n=result?.next?yield* result:result;const value=withBytes(s,n,(view: any)=>{try{return decodeMUTF8(new Uint8Array(view.buffer));}catch{vm.raise('java/io/UTFDataFormatException');}});return value?.next?yield* value:value;})();
  N('java/io/DataInputStream','readUTF','()Ljava/lang/String;',(s: any)=>readUTF(s));
  N('java/io/DataInputStream','readBoolean','()Z',(s: any)=>withBytes(s,1,(view: any)=>view.getUint8(0)?1:0));
  for(const [name,n,set,type] of [['Byte',1,'setInt8','I'],['Short',2,'setInt16','I'],['Char',2,'setUint16','I'],['Int',4,'setInt32','I'],['Long',8,'setBigInt64','J'],['Float',4,'setFloat32','F'],['Double',8,'setFloat64','D']] as const)N('java/io/DataOutputStream','write'+name,`(${type})V`,(s: any,[v]: any[])=>{const a=new Uint8Array(n);const view=new DataView(a.buffer);if(set==='setBigInt64')view[set](0,v);else view[set](0,type==='D'?number(v):v);return write(s,a);});
  N('java/io/DataOutputStream','writeBoolean','(Z)V',(s: any,[v]: any[])=>write(s,[v?1:0]));
  N('java/io/DataOutputStream','writeChars','(Ljava/lang/String;)V',(s: any,[v]: any[])=>{const data=[],value=str(v);for(let i=0;i<value.length;i++){const c=value.charCodeAt(i);data.push(c>>8,c&255);}return write(s,data);});
  N('java/io/DataOutputStream','writeUTF','(Ljava/lang/String;)V',(s: any,[v]: any[])=>{
    const data=[],value=str(v);for(let i=0;i<value.length;i++){const c=value.charCodeAt(i);if(c>0&&c<128)data.push(c);else if(c<2048)data.push(192|(c>>6),128|(c&63));else data.push(224|(c>>12),128|((c>>6)&63),128|(c&63));}
    if(data.length>65535)vm.raise('java/io/UTFDataFormatException');return write(s,[data.length>>8,data.length&255,...data]);
  });
  N('java/io/DataInputStream','close','()V',(s: any)=>(function*(){yield {self:s.stream,name:'close',desc:'()V'};})());
  for(const name of ['flush','close'])N('java/io/DataOutputStream',name,'()V',(s: any)=>(function*(){yield {self:s.stream,name,desc:'()V'};})());
  N('java/io/DataInputStream','readUTF','(Ljava/io/DataInput;)Ljava/lang/String;',(_: unknown,[input]: any[])=>(function*(): Generator<any, any, any> {vm.nonnull(input);const len=yield {self:input,name:'readUnsignedShort',desc:'()I'},data=vm.array('B',len);yield {self:input,name:'readFully',desc:'([B)V',args:[data]};try{return decodeMUTF8(new Uint8Array(data.data));}catch{vm.raise('java/io/UTFDataFormatException');}})(),true);
  // Interface declarations dispatch to the implementation on the receiver.
  for(const [iface,impl]of [['DataInput','DataInputStream'],['DataOutput','DataOutputStream']] as const)for(const method of [...vm.natives.values()])if(method.owner.name==='java/io/'+impl&&/^(read|write|skipBytes)/.test(method.name)&&!(method.flags&8))vm.abstract('java/io/'+iface,method.name,method.desc);
  for(const desc of ['(I)V','([B)V','([BII)V'])vm.abstract('java/io/DataOutput','write',desc);
  for(const type of ['Ljava/lang/String;','Ljava/lang/Object;','I','J','Z'])N('java/io/PrintStream','println',`(${type})V`,(s: any,[v]: any[])=>vm.host.log?.(text(v)));
  const sys=vm.getClass('java/lang/System');sys.statics.set('outLjava/io/PrintStream;',O('java/io/PrintStream'));sys.statics.set('errLjava/io/PrintStream;',O('java/io/PrintStream'));
}
