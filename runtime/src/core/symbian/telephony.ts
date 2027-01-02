// Etel3rdParty.h, etel3rdparty.dll.def. Only the shared, offline test SIM
// and battery are visible here. An HTTP bridge does not imply a mobile radio.
import {pending,setRequestStatus} from './request-status';
import {simulatedBattery,type BatteryState} from '../handset/devices';
import profile from '../handset/sim-profile.json' with {type:'json'};
import type {ArmCpu} from '../handset/arm';
import type {Descriptors} from './descriptors';

// Shared simulated handset state. Local voice-line enumeration is independent
// of cellular registration, battery reporting and the browser HTTP bridge.
export const simulatedPhone=Object.freeze({
  sim:profile,registration:1, // CTelephony::ENotRegisteredNoService
  calls:0,status:1,hook:1, // RCall and CTelephony both use EStatusIdle=1.
  // Every installation sees the same synthetic profile, never a host identifier.
  manufacturer:'Nokia',model:'6120 classic',serial:'000000000000000',
});

// All TEtelISVType subclasses begin with a 32-bit version. Embedded TBuf<N>
// descriptors have 8 header bytes and N UTF-16 units, padded to word alignment.
function construct(cpu:ArmCpu,des:Descriptors,n:number,addr:number){
  const init=(size:number,version=1)=>{
    cpu.fill(addr,0,size);
    cpu.u32(addr,version);
  };
  switch(n){
    case 1:case 2: // TPhoneIdV1
      init(328);
      for(let i=0;i<3;i++)des.initBuf16(addr+4+i*108,50);
      break;
    case 9:case 10: // TIndicatorV1
    case 17:case 18: // TBatteryInfoV1
    case 32:case 33: // TCallSelectionV1: EVoiceLine, EActiveCall
    case 36:case 37: // TSignalStrengthV1
      init(12);break;
    case 3:case 4: // TCallCapsV1: no hold/resume/swap
    case 11:case 12: // TCallParamsV1: EIdRestrictDefault
    case 13:case 14: // TCallStatusV1: EStatusUnknown until queried
    case 15:case 16: // TFlightModeV1
    case 44:case 45: // TNetworkRegistrationV1
      init(8);break;
    case 21:case 22:case 152:case 153:{ // TNetworkInfoV1 and V2
      const v2=n>=152;
      init(v2?244:232,v2?2:1);
      for(const [at,len] of [[12,4],[28,8],[52,32],[124,v2?10:8],[v2?156:152,8],[v2?180:176,v2?20:16]])
        des.initBuf16(addr+at,len);
      break;
    }
    case 23:case 24: // TNetworkNameV1
    case 27:case 28: // TOperatorNameV1
    case 29:case 30: // TSubscriberIdV1
      init(44);des.initBuf16(addr+4,n>=29?15:16);break;
    case 154:case 155: // TNetworkNameV2
      init(52,2);des.initBuf16(addr+4,20);break;
    default:return;
  }
  return addr;
}

function writableV1(cpu:ArmCpu,des:Descriptors,pack:number,size:number){
  // TPckg<T> is a writable TDes8 of sizeof(T) bytes. Validate the outer
  // descriptor first, then rebuild inline TBufs instead of trusting pointers
  // in caller-provided memory.
  try{
    if((cpu.u32(pack)>>>28)<2)return;
    const {ptr,length}=des.source(pack,1);
    if(length>=size&&ptr%4===0&&cpu.u32(ptr)===1)return ptr;
  }catch{return;}
}

function output(cpu:ArmCpu,des:Descriptors,n:number,pack:number,readBattery:()=>BatteryState){
  const size=n===55?328:n===79?8:n===68||n===69?44:12;
  const addr=writableV1(cpu,des,pack,size);
  if(addr===undefined)return -6; // KErrArgument, no partial output
  switch(n){
    case 55: // CTelephony::GetPhoneId(TRequestStatus&, TPhoneIdV1Pckg&)
      construct(cpu,des,1,addr);
      des.write16(addr+4,simulatedPhone.manufacturer);
      des.write16(addr+112,simulatedPhone.model);
      des.write16(addr+220,simulatedPhone.serial);
      break;
    case 60: // KIndChargerConnected and KIndNetworkAvailable
      cpu.u32(addr+4,Number(readBattery().charging));
      cpu.u32(addr+8,3);
      break;
    case 67:{ // EPoweredByBattery or EBatteryConnectedButExternallyPowered
      const {level,charging}=readBattery();
      cpu.u32(addr+4,charging?2:1);
      cpu.u32(addr+8,Math.round(Math.max(0,Math.min(1,level))*100));
      break;
    }
    case 68:case 69:
      des.initBuf16(addr+4,n===68?16:15);
      des.write16(addr+4,n===68?simulatedPhone.sim.operatorName:simulatedPhone.sim.imsi);
      break;
    case 79:cpu.u32(addr+4,simulatedPhone.registration);break;
  }
  return 0;
}


// The simulated voice line and registration never change. Keep one request
// per event and CTelephony instance pending until CancelAsync or destruction,
// rather than waking a self-rearming CActive on every scheduler slice.
export class TelephonyNotifications {
  private readonly requests=new Map<number,number>();
  constructor(private readonly cpu:ArmCpu){}

  notify(des:Descriptors,status:number,eventPtr:number,pack:number){
    const {cpu}=this;
    cpu.range(status,8);
    // Completing a second request in the same TRequestStatus would wake
    // the first observer and leave a stale subscription behind.
    for(const active of this.requests.values())
      if(active===status)throw Error('S60 电话通知请求状态重复使用');
    let event:number;
    try{event=cpu.u32(eventPtr);}catch{return setRequestStatus(cpu,status,-6);}
    // EVoiceLineStatusChange, ENetworkRegistrationStatusChange. Both
    // packages have a V1 header followed by a 32-bit enum.
    const cancel=event===6?13:event===11?26:undefined;
    if(cancel===undefined)return setRequestStatus(cpu,status,event<=14?-5:-6);
    if(writableV1(cpu,des,pack,8)===undefined)return setRequestStatus(cpu,status,-6);
    if(this.requests.has(cancel))return setRequestStatus(cpu,status,-14); // KErrInUse
    this.requests.set(cancel,status);
    return setRequestStatus(cpu,status,pending);
  }

  cancel(id:number){
    const status=this.requests.get(id);
    if(status===undefined)return -1;
    this.requests.delete(id);
    if(this.cpu.u32(status)===pending)setRequestStatus(this.cpu,status,-3); // KErrCancel
    return 0;
  }

  close(){
    for(const id of this.requests.keys())this.cancel(id);
  }
}

export function telephonyCall(cpu:ArmCpu,des:Descriptors,n:number,live:TelephonyNotifications|undefined,
  readBattery:()=>BatteryState=()=>simulatedBattery):number|undefined{
  const addr=cpu.reg(0);
  if(n<53||n>=152)return construct(cpu,des,n,addr);
  if(n===62)return cpu.u32(addr); // TEtelISVType::VersionId
  if(!live)return;
  if(n===56)return live.cancel(cpu.reg(1));
  if(n===61)return live.notify(des,cpu.reg(1),cpu.reg(2),cpu.reg(3));
  if(n===65){ // GetLineStatus(const TPhoneLine&, TDes8&) is synchronous.
    let line:number;
    try{line=cpu.u32(cpu.reg(1));}catch{return -6;}
    if(line!==0)return line<=2?-5:-6; // Only EVoiceLine is present.
    const out=writableV1(cpu,des,cpu.reg(2),8);
    if(out===undefined)return -6;
    cpu.u32(out+4,simulatedPhone.status);
    return 0;
  }
  const status=cpu.reg(1);
  let result:number;
  switch(n){
    case 55:case 60:case 67:case 68:case 69:case 79:
      cpu.range(status,8);
      result=output(cpu,des,n,cpu.reg(2),readBattery);break;
    case 64:case 70:case 75:case 76:
      // No flight mode, signal or current serving network.
      // Leave the application's output package untouched.
      result=-18;break;
    default:return;
  }
  return setRequestStatus(cpu,status,result);
}
