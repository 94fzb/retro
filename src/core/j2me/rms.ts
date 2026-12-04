import type {NativeMethod} from './vm.js';
import type {VM} from './vm.js';
export interface RecordStoreData {
  nextId: number;
  records: Record<string, number[]>;
  version?: number;
  lastModified?: number;
  authmode?: number;
  writable?: boolean;
}
export type RecordStores = Record<string, RecordStoreData>;
const MAX_BYTES=4*1024*1024,MAX_STORES=64,MAX_ID=0x7fffffff;

// Metadata is optional so saves exported by earlier kernels remain valid.
export function validateStores(stores: RecordStores) {
  if(!stores||Array.isArray(stores)||typeof stores!=='object'||Object.keys(stores).length>MAX_STORES)throw new Error('存档格式无效');
  let size=0;
  for(const [name,store]of Object.entries(stores)){
    if(!name||name.length>32||!store||!Number.isInteger(store.nextId)||store.nextId<1||store.nextId>MAX_ID+1||!store.records||Array.isArray(store.records)||typeof store.records!=='object')throw new Error('存档记录无效');
    for(const [id,data]of Object.entries(store.records)){
      if(!/^[1-9]\d*$/.test(id)||Number(id)>=store.nextId||!Array.isArray(data)||!data.every(n=>Number.isInteger(n)&&n>=-128&&n<=255))throw new Error('存档数据无效');
      size+=data.length;
    }
    if(store.version!==undefined&&(!Number.isInteger(store.version)||store.version<0||store.version>MAX_ID))throw new Error('存档版本无效');
    if(store.lastModified!==undefined&&(!Number.isSafeInteger(store.lastModified)||store.lastModified<0))throw new Error('存档时间无效');
    if(store.authmode!==undefined&&store.authmode!==0&&store.authmode!==1)throw new Error('存档访问模式无效');
    if(store.writable!==undefined&&typeof store.writable!=='boolean')throw new Error('存档写入模式无效');
  }
  if(size>MAX_BYTES)throw new Error('存档超过 4 MB');
  return structuredClone(stores);
}

export function installRMS(vm: VM) {
  const R='javax/microedition/rms/',S=R+'RecordStore',E=R+'RecordEnumeration',F=R+'RecordFilter',CMP=R+'RecordComparator',L=R+'RecordListener';
  const O=(c: string)=>vm.object(c),opened=new Map();let pendingWrite: Promise<void> | null=null;
  // A host may persist synchronously (tests) or acknowledge an IndexedDB transaction.
  // Other RMS operations wait for that transaction before observing/changing state.
  function* finish(value: any){if(value&&typeof value.next==='function')return yield* value;return value;}
  const N=(c: string, n: string, d: string, fn: NativeMethod, stat=false)=>vm.native(c,n,d,(s,args,thread)=>{
    if(!pendingWrite)return fn(s,args,thread);
    return(function*(){while(pendingWrite)yield {promise:pendingWrite.catch(()=>{})};return yield* finish(fn(s,args,thread));})();
  },stat);
  for(const [name,parent]of [['RecordStoreException','java/lang/Exception'],['RecordStoreNotFoundException',R+'RecordStoreException'],['RecordStoreNotOpenException',R+'RecordStoreException'],['InvalidRecordIDException',R+'RecordStoreException'],['RecordStoreFullException',R+'RecordStoreException']] as const){
    vm.nativeClass(R+name,parent);N(R+name,'<init>','()V',()=>{});N(R+name,'<init>','(Ljava/lang/String;)V',(s,[v])=>{s.message=v;});
  }
  for(const c of [S,E,F,CMP,L])vm.nativeClass(c);
  for(const name of ['recordAdded','recordChanged','recordDeleted'])vm.abstract(L,name,`(L${S};I)V`);
  vm.abstract(F,'matches','([B)Z');vm.abstract(CMP,'compare','([B[B)I');
  const check=(s: any)=>{if(s.closed||!Object.hasOwn(vm.stores,s.name))vm.raise(R+'RecordStoreNotOpenException');return vm.stores[s.name];};
  const string=(value: any)=>{vm.nonnull(value);return typeof value==='string'?value:value.value;};
  const nameOf=(value: any)=>{const name=string(value);if(!name||name.length>32)vm.raise('java/lang/IllegalArgumentException');return name;};
  const mode=(value: any)=>{if(value!==0&&value!==1)vm.raise('java/lang/IllegalArgumentException');};
  const full=()=>vm.raise(R+'RecordStoreFullException','存档空间不足');
  const used=()=>Object.values(vm.stores).reduce((sum,store)=>sum+Object.values(store.records).reduce((n,record)=>n+record.length,0),0);
  const record=(s: any,id: number)=>{const data=check(s).records[id];if(!data)vm.raise(R+'InvalidRecordIDException',`记录不存在：${s.name} #${id}`);return data;};
  const byteArray=(data: any)=>{const a=vm.array('B',data.length);a.data=data.map((n: number)=>n<<24>>24);return a;};
  const read=(s: any,id: number)=>{const data=record(s,id);return data.length?byteArray(data):null;};
  const bytes=(a: any,off: number,len: number)=>{
    if(off<0||len<0||(a&&off+len>a.data.length))vm.raise('java/lang/ArrayIndexOutOfBoundsException');
    if(!a&&len)vm.raise('java/lang/NullPointerException');
    return a?a.data.slice(off,off+len):[];
  };
  const storageError=(e: any)=>{if(e.object)throw e;vm.raise(R+(e.name==='QuotaExceededError'?'RecordStoreFullException':'RecordStoreException'),e.message||String(e));};
  const commit=(next: any,done=()=>{})=>{
    let write;try{write=vm.host.store?.(structuredClone(next));}catch(e){storageError(e);}
    if(!write||typeof write.then!=='function'){vm.stores=next;return done();}
    const pending=Promise.resolve(write).then(()=>{vm.stores=next;},storageError).finally(()=>{if(pendingWrite===pending)pendingWrite=null;});
    pendingWrite=pending;pending.catch(()=>{});
    return(function*(){yield {promise:pending};return yield* finish(done());})();
  };
  const open=(name: string,create: any,authmode=0,writable=false)=>{
    name=nameOf(name);mode(authmode);
    const handle=()=>{if(opened.has(name)){const s=opened.get(name);s.openCount++;return s;}
      const s={...O(S),name,closed:false,openCount:1,listeners:new Set(),enumerations:new Set()};opened.set(name,s);return s;};
    if(Object.hasOwn(vm.stores,name))return handle();
    if(!create)vm.raise(R+'RecordStoreNotFoundException');
    if(Object.keys(vm.stores).length>=MAX_STORES)full();
    return commit({...vm.stores,[name]:{nextId:1,records:{},version:0,lastModified:Math.max(0,Math.trunc(vm.clock)),authmode,writable:!!writable}},handle);
  };
  N(S,'openRecordStore',`(Ljava/lang/String;Z)L${S};`,(_,[name,create])=>open(name,create),true);
  N(S,'openRecordStore',`(Ljava/lang/String;ZIZ)L${S};`,(_,[name,create,mode,writable])=>open(name,create,mode,writable),true);
  N(S,'openRecordStore',`(Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)L${S};`,(_,[name,vendor,suite])=>{
    name=nameOf(name);vendor=string(vendor);suite=string(suite);
    // Each mounted JAR has its own persistence namespace. Foreign suites are absent.
    if(vendor!==vm.jar.properties['midlet-vendor']||suite!==vm.jar.properties['midlet-name'])vm.raise(R+'RecordStoreNotFoundException','MIDlet suite is not installed');
    return open(name,false);
  },true);
  N(S,'deleteRecordStore','(Ljava/lang/String;)V',(_,[name])=>{
    name=nameOf(name);if(!Object.hasOwn(vm.stores,name))vm.raise(R+'RecordStoreNotFoundException');
    if(opened.has(name))vm.raise(R+'RecordStoreException','Record store is open');
    const next={...vm.stores};delete next[name];return commit(next);
  },true);
  N(S,'closeRecordStore','()V',s=>{check(s);if(--s.openCount===0){s.closed=true;s.listeners.clear();s.enumerations.clear();opened.delete(s.name);}});
  N(S,'setMode','(IZ)V',(s,[authmode,writable])=>{const data=check(s);mode(authmode);return commit({...vm.stores,[s.name]:{...data,authmode,writable:!!writable}});});
  N(S,'addRecordListener',`(L${L};)V`,(s,[listener])=>{if(!s.closed&&listener)s.listeners.add(listener);});
  N(S,'removeRecordListener',`(L${L};)V`,(s,[listener])=>{s.listeners.delete(listener);});
  N(S,'listRecordStores','()[Ljava/lang/String;',()=>{const names=Object.keys(vm.stores);if(!names.length)return null;const a=vm.array('Ljava/lang/String;',names.length);a.data=names;return a;},true);
  N(S,'getName','()Ljava/lang/String;',s=>{check(s);return s.name;});
  N(S,'getSizeAvailable','()I',s=>{check(s);return Math.max(0,MAX_BYTES-used());});
  N(S,'getNumRecords','()I',s=>Object.keys(check(s).records).length);
  N(S,'getNextRecordID','()I',s=>{const id=check(s).nextId;if(id>MAX_ID)full();return id;});
  N(S,'getSize','()I',s=>Object.values(check(s).records).reduce((n,data)=>n+data.length,0));
  N(S,'getVersion','()I',s=>check(s).version||0);
  N(S,'getLastModified','()J',s=>BigInt(check(s).lastModified||0));
  N(S,'getRecord','(I)[B',(s,[id])=>read(s,id));
  N(S,'getRecordSize','(I)I',(s,[id])=>record(s,id).length);
  N(S,'getRecord','(I[BI)I',(s,[id,a,off])=>{const data=record(s,id);vm.nonnull(a);if(off<0||off+data.length>a.data.length)vm.raise('java/lang/ArrayIndexOutOfBoundsException');for(let i=0;i<data.length;i++)a.data[off+i]=data[i]<<24>>24;return data.length;});

  const valid=(e: any)=>{if(e.destroyed)vm.raise('java/lang/IllegalStateException','RecordEnumeration is destroyed');};
  const installIndex=(e: any,ids: number[],preserve: boolean)=>{
    valid(e);check(e.store);
    let index=-1;
    if(preserve&&e.index>=0){
      index=ids.indexOf(e.ids[e.index]);
      if(index<0){for(let i=e.index-1;i>=0;i--){index=ids.indexOf(e.ids[i]);if(index>=0)break;}}
    }
    e.ids=ids;e.index=index;
  };
  const rebuild=(e: any,preserve=false)=>{
    valid(e);const store=check(e.store);
    if(!e.filter&&!e.comparator){installIndex(e,Object.keys(store.records).map(Number).sort((a,b)=>a-b),preserve);return;}
    return(function*(): Generator<any, any, any> {
      if(e.building)vm.raise('java/lang/IllegalStateException','Recursive enumeration rebuild');
      e.building=true;
      try{
        // Java callbacks may yield, throw or even modify the store. Never install a stale index.
        for(let attempt=0;attempt<8;attempt++){
          const snapshot=check(e.store);let entries=[];
          for(const [id,data]of Object.entries(snapshot.records)){
            if(!e.filter||(yield {self:e.filter,name:'matches',desc:'([B)Z',args:[byteArray(data)]}))entries.push({id:Number(id),data});
          }
          if(e.comparator){
            // Stable merge sort; comparisons run as Java calls on the current VM thread.
            for(let width=1;width<entries.length;width*=2){
              const merged=[];
              for(let start=0;start<entries.length;start+=2*width){
                let a=start,b=Math.min(start+width,entries.length),endA=b,endB=Math.min(start+2*width,entries.length);
                while(a<endA&&b<endB){const cmp: number=yield {self:e.comparator,name:'compare',desc:'([B[B)I',args:[byteArray(entries[a].data),byteArray(entries[b].data)]};merged.push(entries[cmp<=0?a++:b++]);}
                while(a<endA)merged.push(entries[a++]);while(b<endB)merged.push(entries[b++]);
              }
              entries=merged;
            }
          }
          if(check(e.store)===snapshot){installIndex(e,entries.map(x=>x.id),preserve);return;}
        }
        vm.raise(R+'RecordStoreException','Record filter/comparator keeps changing the store');
      }finally{e.building=false;}
    })();
  };
  const notify=(s: any,event: any,id: number,result: any)=>{
    const listeners=[...s.listeners],enumerations=[...s.enumerations];
    if(!listeners.length&&!enumerations.length)return result;
    return(function*(){
      for(const e of enumerations)if(!e.destroyed&&e.keep&&!e.building&&!s.closed)yield* finish(rebuild(e,true));
      for(const listener of listeners)yield {self:listener,name:event,desc:`(L${S};I)V`,args:[s,id]};
      return result;
    })();
  };
  const mutate=(s: any,store: any,records: unknown,event: string,id: number,result?: any,nextId=store.nextId)=>{
    const next={...store,records,nextId,version:((store.version||0)+1)&MAX_ID,lastModified:Math.max(0,Math.trunc(vm.clock))};
    return commit({...vm.stores,[s.name]:next},()=>notify(s,event,id,result));
  };
  N(S,'addRecord','([BII)I',(s,[a,off,len])=>{
    const store=check(s),data=bytes(a,off,len),id=store.nextId;if(id>MAX_ID||used()+data.length>MAX_BYTES)full();
    return mutate(s,store,{...store.records,[id]:data},'recordAdded',id,id,id+1);
  });
  N(S,'setRecord','(I[BII)V',(s,[id,a,off,len])=>{
    const store=check(s),old=record(s,id),data=bytes(a,off,len);if(used()-old.length+data.length>MAX_BYTES)full();
    return mutate(s,store,{...store.records,[id]:data},'recordChanged',id);
  });
  N(S,'deleteRecord','(I)V',(s,[id])=>{const store=check(s);record(s,id);const records={...store.records};delete records[id];return mutate(s,store,records,'recordDeleted',id);});

  N(S,'enumerateRecords',`(L${F};L${CMP};Z)L${E};`,(s,[filter,comparator,keep])=>{
    check(s);const e={...O(E),store:s,filter,comparator,keep:!!keep,ids:[],index:-1,destroyed:false};
    const built=rebuild(e),ready=()=>{if(e.keep)s.enumerations.add(e);return e;};
    return built?(function*(){yield* built;return ready();})():ready();
  });
  const available=(e: any,back: any)=>{valid(e);if(e.store.closed)return false;return e.ids.length>0&&(e.index===-1||(back?e.index>0:e.index<e.ids.length-1));};
  const step=(e: any,back: boolean)=>{valid(e);check(e.store);if(!available(e,back))vm.raise(R+'InvalidRecordIDException');e.index=e.index===-1?(back?e.ids.length-1:0):e.index+(back?-1:1);return e.ids[e.index];};
  N(E,'hasNextElement','()Z',e=>available(e,false)?1:0);N(E,'hasPreviousElement','()Z',e=>available(e,true)?1:0);
  N(E,'numRecords','()I',e=>{valid(e);check(e.store);return e.ids.length;});
  N(E,'nextRecordId','()I',e=>step(e,false));N(E,'previousRecordId','()I',e=>step(e,true));
  N(E,'nextRecord','()[B',e=>read(e.store,step(e,false)));N(E,'previousRecord','()[B',e=>read(e.store,step(e,true)));
  N(E,'reset','()V',e=>{valid(e);check(e.store);e.index=-1;});
  N(E,'rebuild','()V',e=>rebuild(e));
  N(E,'isKeptUpdated','()Z',e=>{valid(e);return e.keep?1:0;});
  N(E,'keepUpdated','(Z)V',(e,[keep])=>{
    valid(e);check(e.store);if(!keep){e.keep=false;e.store.enumerations.delete(e);return;}
    const built=rebuild(e),ready=()=>{e.keep=true;e.store.enumerations.add(e);};
    return built?(function*(){yield* built;ready();})():ready();
  });
  N(E,'destroy','()V',e=>{valid(e);e.store.enumerations.delete(e);e.destroyed=true;e.keep=false;e.ids=[];e.filter=null;e.comparator=null;});
}
