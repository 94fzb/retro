import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';
import {pending,setRequestStatus} from './request-status';

// SymbianSource commsfw, preparedefaultcommsdatabase/eabi/COMMSDATU.DEF,
// inc/{MetaDatabase,CommsDat,CommsDatTypesV1_1}.h and src/CommsDat.cpp.
const version=0x00010101; // KCDLatestVersion = TVersion(1,1,1)
const enum Err {NotFound=-1,Cancel=-3,NoMemory=-4,NotSupported=-5,BadHandle=-8,InUse=-14}
const iapTable=0x02800000,tableMask=0x7f800000,notNull=0x80000000;
type Row=ReadonlyMap<string,string|number|boolean>;
interface RecordSet {vtable:number;table:number;record?:number}

// CMDBElement has two vptrs followed by iElementId and iValue. Record links
// add a null iLinkedRecord pointer. Text values point at owned HBufC16s.
const iapFields=[
  [16,'recordtag'],[32,'name'],[48,'iapservicetype'],[64,'iapservice'],
  [84,'iapbearertype'],[100,'iapbearer'],[120,'iapnetwork'],[140,'iapnetworkweighting'],
  [156,'location'],[176,'iapappsid'],
] as const;

/** Read-only CommsDat view of the same stored IAP as CommDB. A record set
 * belongs to its caller. Sessions and pending notifications are separate. */
export class CommsDat {
  private readonly sessions=new Map<number,Set<number>>();
  private readonly sets=new Map<number,RecordSet>();

  constructor(private readonly cpu:ArmCpu,private readonly allocate:(n:number)=>number,
    private readonly free:(p:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly push:(p:number)=>void,private readonly leave:(reason:number,name:string)=>never,
    private readonly iap?:Row){}

  private open(requested:number,cleanup:boolean){
    if(requested!==version)this.leave(Err.NotSupported,'CMDBSession::NewL');
    if(this.sessions.size>=256)this.leave(Err.NoMemory,'CMDBSession::NewL');
    const ptr=this.allocate(12);
    if(!ptr)this.leave(Err.NoMemory,'CMDBSession::NewL');
    try{
      this.cpu.u32(ptr,ptr+4);
      this.cpu.u32(ptr+4,this.virtual('commsdat.dll',45));
      this.cpu.u32(ptr+8,this.virtual('commsdat.dll',44));
      if(cleanup)this.push(ptr);
      this.sessions.set(ptr,new Set());
      return ptr;
    }catch(error){this.free(ptr);throw error;}
  }

  private construct(ptr:number,id:number){
    const {cpu}=this;
    cpu.range(ptr,40);
    if(this.sets.has(ptr))this.leave(Err.InUse,'CMDBRecordSetBase');
    if(this.sets.size>=256)this.leave(Err.NoMemory,'CMDBRecordSetBase');
    const vtable=this.allocate(16);
    if(!vtable)this.leave(Err.NoMemory,'CMDBRecordSetBase');
    try{
      // CBase and MMetaDatabase destructor pairs. A guest template subclass
      // can replace both vptrs immediately after calling the base constructor.
      for(const [i,n] of [97,96,230,229].entries())cpu.u32(vtable+i*4,this.virtual('commsdat.dll',n));
      cpu.fill(ptr,0,40);
      cpu.u32(ptr,vtable);cpu.u32(ptr+4,vtable+8);
      cpu.u32(ptr+8,(id&(tableMask|0xf0))|0x007fff00);
      cpu.u32(ptr+28,8); // RPointerArray at +16, default granularity 8.
      this.sets.set(ptr,{vtable,table:id&tableMask});
      return ptr;
    }catch(error){this.free(vtable);throw error;}
  }

  private load(ptr:number,set:RecordSet){
    const {cpu,iap}=this;
    if(set.table!==iapTable)this.leave(Err.NotSupported,'MMetaDatabase::LoadL');
    if(!iap)this.leave(Err.NotFound,'MMetaDatabase::LoadL');
    const values=iapFields.map(([,key])=>iap.get(key));
    const end=values.reduce<number>((n,v)=>typeof v==='string'?n+4+v.length*2:n,192);
    // The single pointer and its immutable record are one owned snapshot.
    // A failed reload leaves the previous snapshot available to the caller.
    const data=this.allocate(end+4);
    if(!data)this.leave(Err.NoMemory,'MMetaDatabase::LoadL');
    const record=data+4,id=iapTable|(Number(iap.get('id'))<<8);
    cpu.fill(record,0,end);
    cpu.u32(data,record);
    cpu.u32(record+8,id|0x007f0000);
    let text=record+192;
    for(const [i,[offset]] of iapFields.entries()){
      const value=values[i];
      cpu.u32(record+offset+8,id|((i+1)<<16)|(value!==undefined?notNull:0));
      if(typeof value==='string'){
        cpu.u32(record+offset+12,text);
        cpu.u32(text,value.length);
        for(let j=0;j<value.length;j++)cpu.u16(text+4+2*j,value.charCodeAt(j));
        text+=4+2*value.length;
      }else if(value!==undefined)cpu.u32(record+offset+12,Number(value));
    }
    if(set.record)this.free(set.record);
    set.record=data;
    cpu.u32(ptr+16,1);cpu.u32(ptr+20,data);cpu.u32(ptr+24,1);
    return 0;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    switch(n){
      case 30:return version;
      case 39:case 41:return this.open(a,n===41);
      case 44:case 45:case 46:{
        const requests=this.sessions.get(a);
        if(!requests)return;
        for(const status of requests)setRequestStatus(cpu,status,Err.Cancel);
        this.sessions.delete(a);
        if(n===44)this.free(a);
        return a;
      }
      case 52:case 53:{
        // No host or guest changes to the IAP profile. Wait for explicit
        // cancellation instead of generating spurious change events.
        const requests=this.sessions.get(b);
        if(!requests)return Err.NotFound;
        if(n===52){
          if(requests.delete(c))setRequestStatus(cpu,c,Err.Cancel);
        }else{
          if(requests.has(c))return Err.InUse;
          if(requests.size>=32)return Err.NoMemory;
          setRequestStatus(cpu,c,pending);
          requests.add(c);
        }
        return 0;
      }
      case 55:{
        const ptr=a-4,set=this.sets.get(ptr); // MMetaDatabase subobject
        if(!this.sessions.has(b))this.leave(Err.BadHandle,'MMetaDatabase::LoadL');
        if(!set)this.leave(Err.NotSupported,'MMetaDatabase::LoadL');
        return this.load(ptr,set);
      }
      case 92:case 94:return this.construct(a,b);
      case 96:case 97:case 98:case 229:case 230:{
        const ptr=n>=229?a-4:a,set=this.sets.get(ptr);
        if(!set)return;
        this.sets.delete(ptr);
        if(set.record)this.free(set.record);
        this.free(set.vtable);
        cpu.fill(ptr+16,0,12);
        if(n===96||n===229)this.free(ptr);
        return ptr;
      }
      case 125:return Number(!(cpu.u32(a+8)&notNull));
      case 127:return (cpu.u32(a+8)>>>8)&255;
      case 128:return cpu.u32(a+8);
    }
  }
}
