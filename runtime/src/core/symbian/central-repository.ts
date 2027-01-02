import {pending,setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// SymbianSource: centralrepository/eabi/CENTRALREPOSITORYU.DEF,
// ProfileEngineSDKCRKeys.h and AknFepInternalCRKeys.h. These are read-only
// S60 device defaults, independent of the host's volume and input method.
const repositories=new Map<number,ReadonlyMap<number,number>>([
  [0x101f8798,new Map([ // General profile, ringing, keypad and ring volume, game tones and alerts.
    [0x7e000001,0],[0x7e000002,0],[0x7e000004,2],[0x7e000008,7],[0x7e000020,1],[0x7e000040,1],
  ])],
  [0x101f876d,new Map([ // Non-Japanese FEP defaults. Key 5 selects automatic input language.
    [1,0],[2,0],[3,0],[4,0],[5,0],[6,0],[7,0],[8,0],[12,0],
  ])],
]);
const enum Err {NotFound=-1,NoMemory=-4,Argument=-6,BadHandle=-8,AlreadyExists=-11,PermissionDenied=-46}
const unspecifiedKey=0xffffffff;
interface Session {values:ReadonlyMap<number,number>;notifications:Map<number,number>}

export class CentralRepository {
  private readonly sessions=new Map<number,Session>();

  constructor(private readonly cpu:ArmCpu,private readonly allocate:(n:number)=>number,
    private readonly free:(p:number)=>void,private readonly virtual:S60Link['virtual'],
    private readonly push:(p:number)=>void,private readonly leave:(reason:number)=>never){}

  private open(uid:number,cleanup:boolean){
    const values=repositories.get(uid);
    if(!values)this.leave(Err.NotFound);
    if(this.sessions.size>=256)this.leave(Err.NoMemory);
    const ptr=this.allocate(12);
    if(!ptr)this.leave(Err.NoMemory);
    try{
      this.cpu.u32(ptr,ptr+4);
      this.cpu.u32(ptr+4,this.virtual('centralrepository.dll',33));
      this.cpu.u32(ptr+8,this.virtual('centralrepository.dll',32));
      if(cleanup)this.push(ptr);
      this.sessions.set(ptr,{values,notifications:new Map()});
      return ptr;
    }catch(error){
      this.free(ptr);
      throw error;
    }
  }

  private status(ptr:number,value:number){
    setRequestStatus(this.cpu,ptr,value);
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),key=cpu.reg(1),out=cpu.reg(2);
    if(n===14||n===16)return this.open(a,n===16);
    const session=this.sessions.get(a);
    if(!session)return n===1||n===3||n>=5&&n<=13?Err.BadHandle:undefined;
    const {values,notifications}=session;
    switch(n){
      case 1:{
        // CenRep cancellation completes with KUnspecifiedKey, not KErrCancel.
        const ptr=notifications.get(key);
        if(ptr!==undefined){this.status(ptr,unspecifiedKey);notifications.delete(key);}
        return 0;
      }
      case 3:
        // ROM settings do not change. Keep requests pending until cancellation
        // or close, without spinning the active scheduler or waking the host.
        if(!values.has(key))return Err.NotFound;
        cpu.range(out,8);
        if(notifications.has(key))this.status(out,Err.AlreadyExists);
        else{this.status(out,pending);notifications.set(key,out);}
        return 0;
      case 5:case 32:case 33:case 34:
        for(const ptr of notifications.values())this.status(ptr,unspecifiedKey);
        notifications.clear();
        if(n===5)return 0;
        this.sessions.delete(a);
        if(n===32)this.free(a);
        return a;
      case 6:case 7:case 8:case 9:{
        const value=values.get(key);
        if(value===undefined)return Err.NotFound;
        if(n!==9)return Err.Argument; // All exposed settings are TInt.
        cpu.u32(out,value);
        return 0;
      }
      case 10:case 11:case 12:case 13:return Err.PermissionDenied;
    }
  }
}
