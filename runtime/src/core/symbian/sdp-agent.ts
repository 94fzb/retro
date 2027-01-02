import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// SymbianSource/oss.FCL.sf.os.bt, bluetooth/btsdp: EABI/sdp{agent,database}U.DEF,
// inc/btsdp.h, agent/engine.cpp and database/{ServiceSearchVisitor,ExtractorVisitor,
// AttribRange,rsdpdatabase}.cpp. All local state belongs to one emulated process.
const enum Err {
  NotFound=-1,NoMemory=-4,Argument=-6,BadHandle=-8,AlreadyExists=-11,
  InUse=-14,NotReady=-18,CouldNotConnect=-34,
}
type Cancel=()=>void;
type Range=[number,number];
interface Agent {
  notifier:number;
  filter?:Uint8Array[];
  search?:Cancel;
  attributes?:Cancel;
}

// TUUID::LongForm compares the first 16 bytes in network order. Its two
// reserved words are copied by At() but have no bearing on the ordering.
function compare(left:Uint8Array,right:Uint8Array){
  for(let i=0;i<16;i++)if(left[i]!==right[i])return left[i]-right[i];
  return 0;
}

/** Locally constructed filters and agents can outlive the caller's stack.
 * No host Bluetooth transport, advertised services or remote records exist. */
export class SdpAgent {
  private readonly agents=new Map<number,Agent>();
  private readonly patterns=new Map<number,Uint8Array[]>();
  private readonly lists=new Map<number,Range[]>();

  constructor(private readonly cpu:ArmCpu,private readonly allocate:(n:number)=>number,
    private readonly free:(ptr:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly push:(ptr:number)=>void,private readonly leave:(reason:number,name:string)=>never,
    private readonly schedule:(task:()=>Promise<void>)=>Cancel,
    private readonly invoke:(address:number,...args:number[])=>Promise<number>){}

  private create<T>(objects:Map<number,T>,value:T,d0:number,cleanup=false){
    const name=d0===11?'sdpagent.dll':'sdpdatabase.dll';
    if(objects.size>=128)this.leave(Err.NoMemory,'NewL');
    const ptr=this.allocate(20);
    if(!ptr)this.leave(Err.NoMemory,'NewL');
    try{
      // Keep the primary CBase destructor pair with its allocation. TRAP
      // cleanup calls the deleting destructor at the second vtable slot.
      this.cpu.u32(ptr,ptr+12);
      this.cpu.fill(ptr+4,0,8);
      this.cpu.u32(ptr+12,this.virtual(name,d0+1));
      this.cpu.u32(ptr+16,this.virtual(name,d0));
      objects.set(ptr,value);
      if(cleanup)this.push(ptr);
      return ptr;
    }catch(error){
      objects.delete(ptr);
      this.free(ptr);
      throw error;
    }
  }

  private destroy(objects:Map<number,unknown>,ptr:number,deleting:boolean){
    if(!objects.delete(ptr))return;
    if(deleting)this.free(ptr);
    return ptr;
  }

  private cancel(agent:Agent){
    agent.search?.();
    agent.attributes?.();
    agent.search=agent.attributes=undefined;
  }

  private request(agent:Agent,handle?:number){
    const key=handle===undefined?'search':'attributes';
    // A new attribute request supersedes the last one. A search in flight
    // remains independent. Clear the token before a reentrant notifier call.
    agent[key]?.();
    agent[key]=undefined;
    const cancel=this.schedule(async()=>{
      if(agent[key]!==cancel)return;
      agent[key]=undefined;
      const {notifier}=agent,table=this.cpu.u32(notifier);
      // MSdpAgentNotifier has no virtual destructor. Slots 0 and 2 are
      // NextRecordRequestComplete and AttributeRequestComplete respectively.
      if(handle===undefined)
        await this.invoke(this.cpu.u32(table),notifier,Err.CouldNotConnect,0xffffffff,0);
      else await this.invoke(this.cpu.u32(table+8),notifier,handle,Err.CouldNotConnect);
    });
    agent[key]=cancel;
    return 0;
  }

  call(library:string,n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='sdpdatabase.dll')return this.database(n,a,b,c);
    if(library!=='sdpagent.dll'||n<1||n>14)return;
    if(n===14){cpu.u32(c,0);return 0;} // MSAN_ExtensionInterfaceL
    if(n===8||n===9){
      if(!a||!b)this.leave(Err.Argument,'NewL');
      cpu.range(a,4);
      cpu.range(b,8); // TBTDevAddr is never sent to any transport.
      return this.create(this.agents,{notifier:a},11,n===9);
    }
    const agent=this.agents.get(a);
    if(!agent){
      if(n<8)this.leave(Err.BadHandle,'CSdpAgent');
      return;
    }
    switch(n){
      case 1:{
        const pattern=this.patterns.get(b);
        if(!pattern)this.leave(Err.BadHandle,'SetRecordFilterL');
        // Entries are immutable copies. The original array can be changed
        // or destroyed immediately after the filter is installed.
        agent.filter=pattern.slice();
        agent.search?.();agent.search=undefined;
        return 0;
      }
      case 2:case 3:case 4:case 5:
        if((n===2||n===4)&&!this.lists.has(n===2?cpu.reg(3):c))
          this.leave(Err.BadHandle,'AttributeRequestL');
        return this.request(agent,n<=3?c:b);
      case 6:
        if(!agent.filter?.length)this.leave(Err.NotReady,'NextRecordRequestL');
        if(agent.search)this.leave(Err.InUse,'NextRecordRequestL');
        return this.request(agent);
      case 7:return 0; // Deprecated SetAttributePredictorListL is empty in the SDK.
      case 10:this.cancel(agent);return 0;
      case 11:case 12:case 13:
        this.cancel(agent);
        return this.destroy(this.agents,a,n===11);
    }
  }

  private database(n:number,a:number,b:number,c:number){
    const {cpu}=this;
    if(n===136){cpu.u32(c,0);return 0;} // MSAVV_ExtensionInterfaceL
    if(n>=31&&n<=42){
      // RSdp::Connect already fails offline in Notifiers. A database
      // subsession cannot be opened or used to publish a local service.
      if(n===39)return cpu.u32(b)?Err.BadHandle:Err.NotReady;
      if(n<39)this.leave(Err.BadHandle,'RSdpDatabase');
      // RSdpSubSession: vptr, RSubSessionBase, two reserved words. Store
      // the Open/Close table in the reserved words, before iBuffer.
      cpu.range(a,24);
      if(n!==40){
        cpu.u32(a,a+12);
        cpu.u32(a+12,this.virtual('sdpdatabase.dll',39));
        cpu.u32(a+16,this.virtual('sdpdatabase.dll',40));
      }
      cpu.fill(a+4,0,8);
      cpu.u32(a+20,0);
      return n===40?0:a;
    }
    if(n>=94&&n<=102||n>=151&&n<=153)return this.pattern(n,a,b,c);
    if(n>=1&&n<=6){ // TAttrRange contains two consecutive TUint16s.
      if(n!==3&&n!==6){
        cpu.range(a,4);
        cpu.u16(a,b);cpu.u16(a+2,n===1||n===4?b:c);
      }
      return a;
    }
    if(n>=146&&n<=148){
      const margin=n===148?0:1,lo=cpu.u16(a)-margin,hi=cpu.u16(a+2)+margin;
      const contains=(value:number)=>lo<=value&&value<=hi;
      return Number(contains(b&65535)||n===146&&contains(b>>>16));
    }
    if(n>=118&&n<=124||n===154||n===155||n===157||n===183)
      return this.attributeList(n,a,b,c);
  }

  private pattern(n:number,a:number,b:number,c:number){
    if(n===96)return this.create(this.patterns,[],100);
    const list=this.patterns.get(n===151?b:a);
    if(!list)return;
    switch(n){
      case 94:case 97:list.length=0;return 0;
      case 99:return Number(!list.length);
      case 100:case 101:case 102:return this.destroy(this.patterns,a,n===100);
      case 151: // By-value TUUID uses a hidden destination in R0.
        if(c>=list.length)return;
        this.cpu.write(a,list[c]);return a;
      case 153:return list.length;
    }
    const uuid=this.cpu.read(b,24);
    let pos=0;
    while(pos<list.length&&compare(list[pos],uuid)<0)pos++;
    const found=pos<list.length&&compare(list[pos],uuid)===0;
    if(n===152){
      this.cpu.u32(c,pos);
      return found?0:Err.NotFound;
    }
    if(n===98){
      if(!found)return Err.NotFound;
      list.splice(pos,1);
    }else{
      if(found)return Err.AlreadyExists;
      if(list.length>=256)this.leave(Err.NoMemory,'AddL');
      list.splice(pos,0,uuid.slice());
    }
    return pos;
  }

  private attributeList(n:number,a:number,b:number,c:number){
    if(n===120)return this.create(this.lists,[],122);
    const list=this.lists.get(a);
    if(!list)return;
    switch(n){
      case 119:return this.create(this.lists,list.slice(),122);
      case 122:case 123:case 124:return this.destroy(this.lists,a,n===122);
      case 157:return list.length;
    }
    const lo=b&65535,hi=b>>>16;
    if(n===154||n===155||n===183){
      const pos=list.findIndex(([start,end])=>start<=lo&&lo<=end);
      if(n===183)this.cpu.u32(c,Math.max(pos,0));
      if(n===155){
        // Legacy InMatchList reports the insertion point among range starts,
        // even when the requested ID is inside the previous range.
        const index=list.findIndex(([start])=>start>=lo);
        this.cpu.u32(c,index<0?list.length:index);
      }
      return Number(pos>=0);
    }
    if(lo>hi)this.leave(Err.Argument,n===118?'AddL':'RemoveL');
    const next:Range[]=[];
    if(n===118){
      let first=lo,last=hi;
      for(const pair of list){
        const [start,end]=pair;
        if(end+1<lo||start>last+1)next.push(pair);
        else{first=Math.min(first,start);last=Math.max(last,end);}
      }
      next.push([first,last]);
      next.sort((x,y)=>x[0]-y[0]);
    }else{
      for(const [start,end] of list){
        if(end<lo||start>hi)next.push([start,end]);
        else{
          if(start<lo)next.push([start,lo-1]);
          if(end>hi)next.push([hi+1,end]);
        }
      }
    }
    if(next.length>256)this.leave(Err.NoMemory,'CSdpAttrIdMatchList');
    this.lists.set(a,next);
    return 0;
  }
}
