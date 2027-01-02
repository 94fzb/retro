import type {ArmCpu} from '../handset/arm';
import type {LoadedE32} from './e32-loader';
import type {ScreenFrame} from './display';
import type {TextInputRequest} from '../handset/text-input';

// SymbianSource e32keys.h and W32STD.H. The D-pad centre is EKeyDevice3.
const keys={
  ArrowLeft:[0xf807,0x0e],ArrowRight:[0xf808,0x0f],ArrowUp:[0xf809,0x10],ArrowDown:[0xf80a,0x11],
  SoftLeft:[0xf842,0xa4],SoftRight:[0xf843,0xa5],Enter:[0xf845,0xa7],
  Clear:[8,1],'*':[42,0x85],'#':[35,0x7f],
} as const;
export type SymbianKey=keyof typeof keys|'0'|'1'|'2'|'3'|'4'|'5'|'6'|'7'|'8'|'9';
export function isSymbianKey(key:string):key is SymbianKey{
  return Object.hasOwn(keys,key)||/^[0-9]$/.test(key);
}
export interface KeyChange {key:SymbianKey;down:boolean}
export interface HostInput {
  inputs:KeyChange[];
  scale?:number;
  sharp?:boolean;
  edit?:{point?:{x:number;y:number}};
  reply?:{id:number;accepted:boolean;value:string};
}
export type FrameHost=(frame?:ScreenFrame,editor?:TextInputRequest)=>Promise<HostInput&{elapsedUs:number}>;

// kernel/eka/include/e32event.h and common/us_evnt.cpp. The one-byte
// iType shares a word with pointer/device flags. Preserve those flags.
export function setRawScan(cpu:ArmCpu,address:number,type:number,scan:number,ticks:number){
  cpu.range(address,16);
  cpu.write(address,[type]);
  cpu.u32(address+4,ticks);
  cpu.u32(address+8,scan);
  cpu.u32(address+12,0);
}

// A keypad probe can feed alphanumeric scans to its own editor. No
// command keys (softkeys, centre, Enter), pointer or power/system events.
// Fn and unmapped scans carry down/up only, with no translated character.
export function rawKey(type:number,scan:number){
  if(type!==3&&type!==4)return;
  if(scan!==0x18&&scan!==0x19&&(scan<0x30||scan>=0x60))return;
  const code=scan<=0x39&&scan>=0x30?scan:scan>=0x41&&scan<=0x5a?scan+32:0;
  return {scan,code,down:type===3};
}

// CCoeAppUi::HandleWsEventL precedes the control stack. Use this route
// only for a guest override in a loaded E32 image. Imported base handlers
// already have their normal control-stack path below.
export function windowKeyOverride(cpu:ArmCpu,appUi:number,modules:Iterable<Pick<LoadedE32,'entry'|'image'>>){
  if(!appUi)return;
  const handler=cpu.u32(cpu.u32(appUi)+4*4),thumb=handler&1;
  if(!thumb&&handler%4)return;
  for(const {entry,image} of modules){
    const base=entry-image.entryPoint;
    if(handler>=base&&handler-thumb+(thumb?2:4)<=base+image.codeSize)return handler;
  }
}

export async function sendKey(cpu:ArmCpu,address:number,appUi:number,change:KeyChange,
    invoke:(entry:number,...args:number[])=>Promise<number>,targets?:()=>number[],windowKey?:(type:number)=>Promise<void>){
  const {key,down}=change;
  const pair=Object.hasOwn(keys,key)?keys[key as keyof typeof keys]:
    /^[0-9]$/.test(key)?[key.charCodeAt(0),key.charCodeAt(0)]:undefined;
  if(!pair)return;
  return dispatchScan(cpu,address,{code:pair[0],scan:pair[1],down},
    windowKey??(type=>offerEvent(cpu,address,appUi,type,invoke,targets?.())));
}

export async function sendScan(cpu:ArmCpu,address:number,appUi:number,
    key:{code:number;scan:number;down:boolean},
    invoke:(entry:number,...args:number[])=>Promise<number>,targets?:()=>number[],allowed?:()=>boolean){
  return dispatchScan(cpu,address,key,type=>offerEvent(cpu,address,appUi,type,invoke,targets?.()),allowed);
}

async function dispatchScan(cpu:ArmCpu,address:number,{code,scan,down}:{code:number;scan:number;down:boolean},
    dispatch:(type:number)=>Promise<void>,allowed?:()=>boolean){
  // CCoeAppUi::HandleKeyEventL receives one 16-byte TKeyEvent per event.
  // The character is only present on EEventKey, after EEventKeyDown.
  for(const type of down?(code?[3,1]:[3]):[2]){
    if(allowed&&!allowed())return;
    cpu.u32(address,type===1?code:0);
    cpu.u32(address+4,scan);
    cpu.u32(address+8,0);
    cpu.u32(address+12,0);
    await dispatch(type);
  }
}

// COEAUI.CPP and APGTASK.H. EEventUser is reserved for system events
// and has a different virtual signature from application-specific events.
// Never forward PowerMgmt-only codes sent as ordinary user events.
export async function handleWsEvent(cpu:ArmCpu,address:number,appUi:number,
    invoke:(entry:number,...args:number[])=>Promise<number>,targets:()=>number[],
    softkey?:(key:'SoftLeft'|'SoftRight')=>Promise<boolean>){
  const type=cpu.u32(address)|0;
  if(type>=1&&type<=3){
    // A CBA handles the translated EEventKey. Its command must not swallow
    // the preceding EEventKeyDown or the release sent through the AppUi.
    if(type===1&&softkey){
      const code=cpu.u32(address+16);
      const key=code===keys.SoftLeft[0]?'SoftLeft':code===keys.SoftRight[0]?'SoftRight':undefined;
      if(key&&await softkey(key))return 0;
    }
    await offerEvent(cpu,address+16,appUi,type,invoke,targets());
  }
  else if(type===1000){
    const id=cpu.u32(address+16);
    if(id<100||id>199)await invoke(cpu.u32(cpu.u32(appUi)+10*4),appUi,address);
  }else if(type>1000)await invoke(cpu.u32(cpu.u32(appUi)+11*4),appUi,type,address);
  else return;
  return 0;
}

// CCoeEnv::SimulateKeyEventL also accepts application-defined event codes.
// Deliver the existing TKeyEvent unchanged and only inside this process.
export async function offerEvent(cpu:ArmCpu,address:number,appUi:number,type:number,
    invoke:(entry:number,...args:number[])=>Promise<number>,targets:number[]=[]){
  cpu.range(address,16);
  for(const control of targets)
    if(await invoke(cpu.u32(cpu.u32(control)+3*4),control,address,type))return;
  await invoke(cpu.u32(cpu.u32(appUi)+7*4),appUi,address,type);
}
