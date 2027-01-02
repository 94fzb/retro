import {setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// SymbianSource accessoryservices/remotecontrolfw/client/{intermediate,coreapi}
// EABI exports, interfaceselector.cpp and coreapitarget.cpp.
const base='remconinterfacebase.dll',core='remconcoreapi.dll';
const enum Err {NoMemory=-4,Argument=-6,InUse=-14,NotReady=-18}
interface Selector {
  target:number;controller:number;
  targetOpen:boolean;controllerOpen:boolean;
}
type Role='target'|'controller';

/** Local registration for accessory key observers. The selector owns its
 * interfaces, never the guest observer. No physical bearer or remote peers. */
export class RemCon {
  private readonly selectors=new Map<number,Selector>();
  private readonly clients=new Map<number,{owner:number;role:Role}>();
  constructor(private readonly cpu:ArmCpu,private readonly allocate:(size:number)=>number,
              private readonly free:(address:number)=>void,private readonly virtual:S60Link['virtual'],
              private readonly leave:(reason:number)=>never){}

  private create(library:string,d0:number,bytes:number){
    // Expose the CBase destructor slots to delete and the cleanup stack.
    const ptr=this.allocate(bytes+12);
    if(!ptr)this.leave(Err.NoMemory);
    const {cpu}=this,table=ptr+bytes;
    cpu.fill(ptr,0,bytes);
    cpu.u32(ptr,table);
    cpu.u32(table,this.virtual(library,d0+1));
    cpu.u32(table+4,this.virtual(library,d0));
    cpu.u32(table+8,this.virtual('euser.dll',2129));
    return ptr;
  }

  private register(owner:number,observer:number,role:Role){
    const selector=this.selectors.get(owner);
    if(!selector)return;
    if(!observer)this.leave(Err.Argument);
    this.cpu.range(observer,4);
    if(selector[role]||selector.targetOpen||selector.controllerOpen)this.leave(Err.InUse);
    const target=role==='target',ptr=this.create(core,target?64:130,32);
    this.cpu.u32(ptr+4,0x10205e60); // KRemConCoreApiUid
    this.cpu.u32(ptr+8,16); // KRemConCoreApiMaxOperationSpecificDataSize
    this.cpu.u32(ptr+12,target?2:1); // TRemConClientType
    this.cpu.u32(ptr+20,owner);
    this.cpu.u32(ptr+28,observer);
    this.clients.set(ptr,{owner,role});
    selector[role]=ptr;
    return ptr;
  }

  private destroyClient(ptr:number,deleting:boolean){
    const client=this.clients.get(ptr);
    if(!client)return;
    const selector=this.selectors.get(client.owner)!;
    selector[client.role]=0;
    this.clients.delete(ptr);
    if(deleting)this.free(ptr);
    return deleting?0:ptr;
  }

  private offline(status:number,remotes?:number){
    const {cpu}=this;
    cpu.range(status,8);
    if(remotes!==undefined)cpu.u32(remotes,0);
    setRequestStatus(cpu,status,Err.NotReady);
    return 0;
  }

  call(library:string,n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1);
    const client=this.clients.get(a);
    if(library===core){
      if(n===63||n===105)return this.register(a,b,n===63?'target':'controller');
      // Default exported observer methods are empty. #140-143 are RTTI/data.
      if(n>=133&&n<=139)return 0;
      if(client?.role==='target'){
        if(n>=64&&n<=66)return this.destroyClient(a,n===64);
        if(n>=1&&n<=62||n===144)return this.offline(b);
      }
      if(client?.role==='controller'){
        if(n>=130&&n<=132)return this.destroyClient(a,n===130);
        if(n>=67&&n<=129)return this.offline(b,cpu.reg(2));
      }
      return;
    }
    if(library!==base)return;
    if(n===21){
      if(this.selectors.size>=32)this.leave(Err.NoMemory);
      const ptr=this.create(base,23,4);
      this.selectors.set(ptr,{target:0,controller:0,targetOpen:false,controllerOpen:false});
      return ptr;
    }
    if(client){
      if(n===2)return client.owner;
      if(n===3)return 0; // Cancel, no pending send.
      if(n>=5&&n<=7)return this.destroyClient(a,n===5);
      return;
    }
    const selector=this.selectors.get(a);
    if(!selector)return;
    switch(n){
      case 9:case 35:case 12:{
        const target=n!==12;
        const field=target?'targetOpen':'controllerOpen';
        if(selector[field])this.leave(Err.InUse);
        if(!(target?selector.target:selector.controller))this.leave(Err.NotReady);
        selector[field]=true;
        return 0;
      }
      case 29:return Number(selector.targetOpen);
      case 30:return Number(selector.controllerOpen);
      case 11: // GetConnections appends nothing to the caller's queue.
        return selector.targetOpen||selector.controllerOpen?0:Err.NotReady;
      case 8:case 16:case 18:return 0; // No outstanding bearer or send request.
      case 10:case 13:return this.offline(b);
      case 22:case 33:return this.offline(b,cpu.argument(4));
      case 31:case 32:return Err.NotReady;
      case 23:case 24:case 25:
        if(selector.target)this.destroyClient(selector.target,true);
        if(selector.controller)this.destroyClient(selector.controller,true);
        this.selectors.delete(a);
        if(n===23)this.free(a);
        return n===23?0:a;
    }
  }
}
