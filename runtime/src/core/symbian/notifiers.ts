import {setRequestStatus} from './request-status';
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';

// EABI: kernel/eka/eabi/euseru.def, bluetooth/btextnotifiers/inc/BTExtNotifiers*.h,
// bluetoothmgmt/{bluetoothclientlib/inc/bttypes.h,btmgr/Inc/btdevice.h}.
const deviceSelection=0x100069d1;
const enum Err {Cancel=-3,NoMemory=-4,NotSupported=-5,BadHandle=-8,InUse=-14,NotReady=-18}

/** Local RNotifier sessions. No host device access, pairing or transport. */
export class Notifiers {
  private readonly sessions=new Set<number>();
  constructor(private readonly cpu:ArmCpu,private readonly des:Descriptors,
              private readonly nextHandle:()=>number,private readonly notice:(message:string)=>void){}

  close(handle:number):boolean{return this.sessions.delete(handle);}

  private complete(status:number,result:number){
    return setRequestStatus(this.cpu,status,result);
  }

  private start(valid:boolean,uid:number){
    if(!valid)return Err.BadHandle;
    if(uid!==deviceSelection)return Err.NotSupported;
    this.notice('蓝牙不可用，未发送。');
    return Err.Cancel;
  }

  call(library:string,n:number):number|undefined {
    const {cpu}=this;
    const a=cpu.reg(0),b=cpu.reg(1),c=cpu.reg(2);
    if(library==='bluetooth.dll')return this.bluetooth(n,a,b);
    if(library==='btextnotifiers.dll')return this.params(n,a,b);
    if(library==='sdpdatabase.dll'){
      // bluetooth/btsdp/EABI/sdpdatabaseU.DEF. Probing for a local SDP
      // server should not open a dialog before actual device selection.
      if(n===141||n===142){cpu.u32(a,0);return a;} // RSdp
      if(n===140)return cpu.u32(a)?Err.InUse:Err.NotReady;
      return;
    }
    if(library!=='euser.dll'||(n!==2064&&(n<1420||n>1435)))return;
    if(n===1434||n===1435){
      cpu.fill(a,0,20); // RSessionBase, empty TPtr8 and null combined buffer.
      cpu.u32(a+4,0x20000000);
      return a;
    }
    const handle=cpu.u32(a),valid=this.sessions.has(handle);
    switch(n){
      case 1432: { // Connect
        if(handle)return Err.InUse;
        if(this.sessions.size>=32)return Err.NoMemory;
        const id=this.nextHandle();
        this.sessions.add(id);
        cpu.u32(a,id);
        return 0;
      }
      case 1430:
        this.close(handle);
        cpu.u32(a,0);
        return 0;
      case 1422:case 1423:return this.start(valid,b);
      case 1424:return this.start(valid,c); // DLL UID precedes notifier UID.
      case 1428:case 1429: // StartNotifierAndGetResponse, leave response untouched.
        cpu.range(b,8);
        return this.complete(b,this.start(valid,n===1429?cpu.reg(3):c));
      case 1431:return this.complete(cpu.argument(6),valid?Err.Cancel:Err.BadHandle);
      case 2064:return this.complete(b,valid?Err.NotSupported:Err.BadHandle);
      case 1420:case 1425:return valid?0:Err.BadHandle; // Already completed.
      default:return valid?Err.NotSupported:Err.BadHandle;
    }
  }

  private bluetooth(n:number,a:number,b:number) {
    const {cpu}=this;
    switch(n){
      case 13:cpu.write(a+16,cpu.read(b,8));return 0; // TBTSockAddr::SetBTAddr
      case 15:case 17:case 44:case 46: // TBTSockAddr / TRfcommSockAddr
        this.des.initBuf8(a,32);
        cpu.u32(a,0x30000000|28); // family, port, TBTDevAddr, TBTServiceSecurity
        cpu.u32(a+8,0x101);
        cpu.fill(a+12,0,24);
        cpu.write(a+28,[0x10]); // EMitmNotRequired
        return a;
      case 231:case 235: // TUUID(TUint32), Bluetooth base UUID in network order
        cpu.write(a,[b>>>24,b>>>16&255,b>>>8&255,b&255,0,0,0x10,0,0x80,0,0,0x80,0x5f,0x9b,0x34,0xfb]);
        return a;
      case 233:case 237:cpu.fill(a,0,16);return a;
      case 287:case 289:{
        const left=cpu.read(a,16),right=cpu.read(b,16);
        const equal=left.every((byte,i)=>byte===right[i]);
        return Number(n===287?equal:!equal);
      }
    }
  }

  private params(n:number,a:number,b:number) {
    const {cpu}=this;
    switch(n){
      // TBTDeviceResponseParams: address (8), TBuf<248> (504),
      // device class (12), valid address/name/class flags, trailing padding.
      case 14:case 15:
        cpu.fill(a,0,536);
        this.des.initBuf16(a+8,248);
        return a;
      case 24:return a+8;
      case 25:return cpu.u32(a+524);
      case 26:return cpu.u32(a+528);
      case 13:return cpu.u32(a+532);
      case 27:return a;
      // TBTDeviceSelectionParams: device class (12), TUUID (24),
      // valid class and UUID flags. TUUID equality ignores its padding.
      case 22:case 23:cpu.fill(a,0,44);return a;
      case 21:
        cpu.write(a+12,cpu.read(b,24));
        cpu.u32(a+40,1);
        return 0;
      case 20:return a+12;
      case 19:return cpu.u32(a+36);
      case 17:return cpu.u32(a+40);
    }
  }
}
