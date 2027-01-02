import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';
import type {S60Link} from './linker';
import {simulatedPhone} from './telephony';

// ETelU.DEF, ETEL.H, et_cli.cpp and Common TSY MmTsy_names.h.
// One local voice line, no call control or radio. Only the simulated
// PhoneTsy module can be opened; no guest module name ever reaches the OS.
const moduleName='PhoneTsy',phone='DefaultPhone',line='Voice1';
const enum Err {NotFound=-1,NoMemory=-4,Argument=-6,BadHandle=-8,AlreadyExists=-11,InUse=-14}
type Kind='phone'|'line';
interface Subsession {server:number;kind:Kind}

export class Etel {
  private readonly servers=new Map<number,boolean>();
  private readonly subs=new Map<number,Subsession>();
  private readonly tables=new Map<Kind,number>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly nextHandle:()=>number,private readonly allocate:(n:number)=>number,
    private readonly virtual:S60Link['virtual']){}

  close(handle:number){
    if(!this.servers.delete(handle))return false;
    for(const [id,sub] of this.subs)if(sub.server===handle)this.subs.delete(id);
    return true;
  }

  private construct(ptr:number,kind:Kind){
    const {cpu}=this;
    // vptr, RSubSessionBase session and handle, iTelSession, iPtrHolder.
    // The synchronous subset has no outstanding descriptor holders.
    cpu.range(ptr,20);
    let table=this.tables.get(kind);
    if(!table){
      table=this.allocate(8);
      cpu.u32(table,this.virtual('etel.dll',kind==='phone'?105:91));
      cpu.u32(table+4,this.virtual('etel.dll',kind==='phone'?115:100));
      this.tables.set(kind,table);
    }
    cpu.fill(ptr,0,20);cpu.u32(ptr,table);
    return ptr;
  }

  private lookup(ptr:number,kind:Kind){
    const id=this.cpu.u32(ptr+8),sub=this.subs.get(id);
    if(sub?.kind===kind&&sub.server===this.cpu.u32(ptr+4))return sub;
  }

  private open(ptr:number,owner:number,name:number,fromPhone:boolean,kind:Kind){
    const {cpu}=this;
    cpu.range(ptr,20);
    if(this.lookup(ptr,kind))return Err.InUse;
    const server=fromPhone?this.lookup(owner,'phone')?.server:cpu.u32(owner);
    if(!server||!this.servers.has(server))return Err.BadHandle;
    if(!this.servers.get(server))return Err.NotFound;
    const expected=kind==='phone'?phone:fromPhone?line:phone+'::'+line;
    if(this.des.read16(name).toLowerCase()!==expected.toLowerCase())return Err.NotFound;
    if(this.subs.size>=256)return Err.NoMemory;
    const id=this.nextHandle();
    cpu.u32(ptr+4,server);cpu.u32(ptr+8,id);cpu.u32(ptr+12,fromPhone?cpu.u32(owner+12):owner);
    this.subs.set(id,{kind,server});
    return 0;
  }

  private server(n:number,ptr:number,b:number,c:number){
    const {cpu,des}=this,handle=cpu.u32(ptr);
    if(n===29){
      if(this.servers.has(handle))return Err.InUse;
      if((b|0)<-1)return Err.Argument;
      if(this.servers.size>=64)return Err.NoMemory;
      const id=this.nextHandle();
      this.servers.set(id,false);cpu.u32(ptr,id);
      return 0;
    }
    const loaded=this.servers.get(handle);
    if(loaded===undefined)return Err.BadHandle;
    if(n===168||n===170){
      if(des.read16(b).replace(/\.tsy$/i,'').toLowerCase()!==moduleName.toLowerCase())return Err.NotFound;
      if(n===168&&loaded)return Err.AlreadyExists;
      if(n===170){
        if(!loaded)return Err.NotFound;
        for(const sub of this.subs.values())if(sub.server===handle)return Err.InUse;
      }
      this.servers.set(handle,n===168);
      return 0;
    }
    if(n===167){cpu.u32(b,Number(loaded));return 0;}
    if(!loaded||b!==0)return Err.NotFound;
    if(n===165){des.write16(c,moduleName);return 0;}
    // RTelServer::TPhoneInfo, TName = TBuf<128> (264 bytes).
    cpu.range(c,276);
    cpu.u32(c,3); // ENetworkTypeMobileDigital, not a registration claim.
    des.initBuf16(c+4,128);des.write16(c+4,phone);
    cpu.u32(c+268,1);cpu.u32(c+272,0);
    return 0;
  }

  call(n:number){
    const {cpu,des}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    switch(n){
      case 30:case 31:cpu.u32(a,0);return a;
      case 29:case 165:case 166:case 167:case 168:case 170:return this.server(n,a,b,c);
      case 103:case 104:return this.construct(a,'line');
      case 108:case 109:return a; // RPhone::TPhoneInfo has an empty constructor.
      case 116:case 117:return this.construct(a,'phone');
      case 113:case 97:case 98:return this.open(a,b,c,n===98,n===113?'phone':'line');
      case 99:case 114:{
        cpu.range(a,20);
        if(this.lookup(a,n===99?'line':'phone'))this.subs.delete(cpu.u32(a+8));
        cpu.fill(a+4,0,16);return 0;
      }
      case 261:case 262:
        // ETEL.H RPhone::TPhoneInfo and TStatus. The simulated phone
        // has an idle local TSY, but no modem or network registration.
        if(!this.lookup(a,'phone'))return Err.BadHandle;
        cpu.range(b,n===262?8:4);
        cpu.u32(b,1); // EDetectedNotPresent
        if(n===262)cpu.u32(b+4,1); // EModeIdle
        return 0;
      case 256:case 257:case 260:
        if(!this.lookup(a,'phone'))return Err.BadHandle;
        if(n!==256){cpu.u32(b,n===257?1:0x80);return 0;} // KCapsVoice
        if(b!==0)return Err.NotFound;
        cpu.range(c,272);
        cpu.u32(c,simulatedPhone.status);cpu.u32(c+4,4);
        des.initBuf16(c+8,128);des.write16(c+8,line);
        return 0;
      case 245:case 246:case 247:case 253:case 255:
        if(!this.lookup(a,'line'))return Err.BadHandle;
        if(n===245)return Err.NotFound; // No calls to enumerate.
        cpu.u32(b,n===246?simulatedPhone.calls:n===247?simulatedPhone.hook:n===253?4:simulatedPhone.status);
        return 0;
    }
  }
}
