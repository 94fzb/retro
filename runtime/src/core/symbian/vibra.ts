import type {ArmCpu} from '../handset/arm';
import type {S60Link} from './linker';

// SymbianSource/oss.FCL.sf.os.devicesrv, resourcemgmt/hwresourcesmgr/vibra/
// eabi/HWRMVibraClientU.DEF, inc/HWRMVibra.h and src/HWRMVibraImpl.cpp.
// Only NewL/NewLC are callable exports. All other operations use the EABI
// vtable after CBase's two destructors and Extension_.
const enum Err {General=-2,NoMemory=-4,NotSupported=-5,Argument=-6,InUse=-14,AccessDenied=-21}
const maxDuration=Math.floor(0x7fffffff/1000)-1;
const deviceLimit=2000,defaultPulse=40;

/** One process-local virtual motor. Undefined means no device, null means
 * a disabled user profile. The host owns permission and final rate limits. */
export class Vibra {
  private readonly clients=new Set<number>();
  private reserved=0;
  private owner=0;
  private until=0;

  constructor(private readonly cpu:ArmCpu,private readonly allocate:(size:number)=>number,
              private readonly free:(address:number)=>void,private readonly virtual:S60Link['virtual'],
              private readonly pushCleanup:(ptr:number)=>void,private readonly leave:(reason:number)=>never,
              private readonly now:()=>number,private readonly vibrate?:((ms:number)=>void)|null){}

  private create(ordinal:number){
    if(this.vibrate===undefined)this.leave(Err.NotSupported);
    if(this.clients.size>=32)this.leave(Err.NoMemory);
    // Observer forms use the same client. No observer callbacks are issued.
    const ptr=this.allocate(4+16*4);
    if(!ptr)this.leave(Err.NoMemory);
    this.cpu.u32(ptr,ptr+4);
    for(let slot=0;slot<16;slot++){
      const target=slot===2?this.virtual('euser.dll',2129):this.virtual('CHWRMVibra',slot);
      this.cpu.u32(ptr+4+4*slot,target);
    }
    this.clients.add(ptr);
    if(ordinal>=3)this.pushCleanup(ptr);
    return ptr;
  }

  private stop(){
    if(!this.owner)return;
    this.owner=0;
    if(this.now()<this.until){
      try{this.vibrate?.(0);}catch{ /* A disappearing host motor is already stopped. */ }
    }
  }

  private start(ptr:number,duration:number,intensity:number,pulse=false){
    if(duration<0||duration>maxDuration||intensity<(pulse?1:-100)||intensity>100)this.leave(Err.Argument);
    if(!this.vibrate)this.leave(Err.AccessDenied);
    if(this.reserved&&this.reserved!==ptr)this.leave(Err.InUse);
    if(!intensity){this.stop();return 0;}
    // Symbian's zero duration means continuous vibration. Bound it like
    // every other start. Only cancellation sends zero to the browser.
    const ms=Math.min(deviceLimit,duration||(pulse?defaultPulse:deviceLimit));
    try{this.vibrate(ms);}catch{this.leave(Err.General);}
    this.owner=ptr;
    this.until=this.now()+ms;
    return 0;
  }

  call(library:string,n:number):number|undefined{
    if(library==='hwrmvibraclient.dll'&&n>=1&&n<=4)return this.create(n);
    const ptr=this.cpu.reg(0);
    if(library!=='CHWRMVibra'||!this.clients.has(ptr))return;
    const b=this.cpu.reg(1)|0,c=this.cpu.reg(2)|0;
    if(this.owner&&this.now()>=this.until)this.owner=0;
    switch(n){
      case 0:case 1: // complete and deleting destructor
        if(this.owner===ptr)this.stop();
        if(this.reserved===ptr)this.reserved=0;
        this.clients.delete(ptr);
        if(n===1)this.free(ptr);
        return n===1?0:ptr;
      case 3:case 4: // ReserveVibraL: no privileged background reservation
        if(n===4&&c)this.leave(Err.AccessDenied);
        if(this.reserved&&this.reserved!==ptr)this.leave(Err.InUse);
        this.reserved=ptr;
        return 0;
      case 5: // ReleaseVibra
        if(this.reserved===ptr){this.reserved=0;if(this.owner===ptr)this.stop();}
        return 0;
      case 6:case 7:return this.start(ptr,b,n===7?c:100);
      case 8: // StopVibraL
        if(this.reserved&&this.reserved!==ptr)this.leave(Err.InUse);
        this.stop();return 0;
      case 9:case 15:return this.vibrate?1:2; // VibraSettings and VibraFeedbackSettings
      case 10:return !this.vibrate?1:this.owner?3:2; // not allowed / on / stopped
      case 11:case 12:case 13:return this.start(ptr,n===11?defaultPulse:b,n===13?c:100,true);
      case 14:return 0; // feedback observer, no notifications
    }
  }

  close(){
    this.stop();
    this.reserved=0;
    this.clients.clear();
  }
}
