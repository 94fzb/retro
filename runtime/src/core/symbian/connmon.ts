import {setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';

// SymbianSource/oss.FCL.sf.mw.ipconnmgmt: connectionmonitor/EABI/
// ConnMon_EKA2U.def, src/RConnMon.cpp and connection_monitor_server_api/rconnmon.h.
const enum Err {NotFound=-1,NoMemory=-4,NotSupported=-5,Argument=-6,BadHandle=-8,Overflow=-9}
const enum Attribute {IapId=102,NetworkId=103,ClientInfo=401,NetworkNames=402,IapAvailability=403}
const enum Bearer {All=0,Wlan=2000004,Lan=2000005}
interface Session {handle:number;enumerated:boolean}

/** Read-only view of the single CommDB Internet IAP. Enabling the HTTP
 * bridge makes the IAP available, but only a started ESock connection is
 * active. Neither operation scans the host network or starts a connection. */
export class ConnMon {
  private readonly sessions=new Map<number,Session>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
    private readonly nextHandle:()=>number,private readonly online:boolean,
    private readonly linkOpen:()=>boolean,private readonly sid=0){}

  private packaged(id:number,attribute:number,out:number){
    let bytes:Uint8Array;
    switch(attribute){
      case Attribute.NetworkNames:
        if(id!==Bearer.Wlan&&id!==Bearer.All)return Err.NotSupported;
        // TConnMonNetworkNames contains ten TBuf8<32> entries followed
        // by mode, signal strength and padding. Our LAN exposes no SSIDs.
        bytes=new Uint8Array(4+10*44);
        for(let pos=4;pos<bytes.length;pos+=44){bytes[pos+3]=0x30;bytes[pos+4]=32;}
        break;
      case Attribute.IapAvailability:
        bytes=new Uint8Array(4+25*4);
        if(this.online&&(id===Bearer.All||id===Bearer.Lan))bytes[0]=bytes[4]=1;
        break;
      case Attribute.ClientInfo:
        if(id!==1||!this.online||!this.linkOpen())return Err.NotFound;
        bytes=new Uint8Array(4+10*4);
        if(this.sid){
          bytes[0]=1;
          new DataView(bytes.buffer).setUint32(4,this.sid,true);
        }
        break;
      default:return Err.NotSupported;
    }
    if((this.cpu.u32(out)>>>28)<2)return Err.Argument;
    if(this.cpu.u32(out+4)<bytes.length)return Err.Overflow;
    this.des.write8(out,String.fromCharCode(...bytes));
    return 0;
  }

  call(n:number):number|undefined{
    const {cpu}=this,a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2),d=cpu.reg(3);
    const session=this.sessions.get(a);
    if(n===10){ // ConnectL is idempotent.
      if(session&&cpu.u32(a)===session.handle)return 0;
      if(!session&&this.sessions.size>=32)return Err.NoMemory;
      const handle=this.nextHandle();
      cpu.u32(a,handle);
      this.sessions.set(a,{handle,enumerated:false});
      return 0;
    }
    if(n===9){
      this.sessions.delete(a);cpu.u32(a,0);return 0;
    }
    const valid=session&&cpu.u32(a)===session.handle;
    if(n===18){ // GetConnectionInfo uses one-based indices from the last enumeration.
      if(!valid)return Err.BadHandle;
      if(b!==1||!session.enumerated)return Err.Argument;
      if(!this.linkOpen())return Err.NotFound;
      cpu.range(c,4);cpu.range(d,4);
      cpu.u32(c,1);cpu.u32(d,0); // ESock exposes no subconnections.
      return 0;
    }
    if(n!==5&&n!==7&&n!==14)return;
    const status=n===7?c:cpu.argument(5);
    cpu.range(status,8);
    let result=0;
    if(!valid)result=Err.BadHandle;
    else if(n===7){
      const active=this.online&&this.linkOpen();
      cpu.u32(b,Number(active));session.enumerated=active;
    }else if(c)result=Err.NotFound;
    else if(n===14)result=this.packaged(b,d,cpu.argument(4));
    else if(b!==1||!this.online||!this.linkOpen())result=Err.NotFound;
    else if(d===Attribute.IapId||d===Attribute.NetworkId)cpu.u32(cpu.argument(4),1);
    else result=Err.NotSupported;
    // All answers are local. Complete the request before WaitForRequest
    // without resetting EActive or invoking RunL on the current stack.
    setRequestStatus(cpu,status,result);
    return 0;
  }
}
