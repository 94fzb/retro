import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE} from '../src/core/handset/arm';
import {simulatedBattery,type BatteryState} from '../src/core/handset/devices';
import profile from '../src/core/handset/sim-profile.json' with {type:'json'};
import {Descriptors} from '../src/core/symbian/descriptors';
import {telephonyCall,TelephonyNotifications} from '../src/core/symbian/telephony';
import {probeS60} from '../src/core/symbian/process';
import {readSis} from '../src/core/symbian/sis';
import {exe,sample} from './fixtures/symbian';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const ptr=RAM_BASE+0x200,status=ptr+0x200,pack=status+0x20;
async function setup(readBattery?:()=>BatteryState){
  const cpu=await ArmCpu.create(await wasm,8*1024*1024),des=new Descriptors(cpu);
  const phone=new TelephonyNotifications(cpu);
  function call(n:number,live=false){
    cpu.reg(0,live?RAM_BASE+16:ptr);
    cpu.reg(1,status);cpu.reg(2,pack);
    return telephonyCall(cpu,des,n,live?phone:undefined,readBattery);
  }
  function request(n:number,size:number,readonly=false){
    cpu.u32(status,0x80000001);cpu.u32(status+4,7);
    cpu.u32(pack,(readonly?0x10000000:0x20000000)|size);
    cpu.u32(pack+4,readonly?ptr:size);cpu.u32(pack+8,ptr);
    assert.equal(call(n,true),0);
    assert.equal(cpu.u32(status+4),5);
    return cpu.u32(status)|0;
  }
  return {cpu,des,call,request,phone};
}

test('ETel V1/V2 constructors initialize the SDK-defined boundaries and aligned UTF-16 buffers',async()=>{
  const {cpu,des,call}=await setup();
  for(const [first,size,buffers] of [
    [1,328,[[4,50],[112,50],[220,50]]],[3,8,[]],[9,12,[]],[11,8,[]],[13,8,[]],[15,8,[]],[17,12,[]],
    [21,232,[[12,4],[28,8],[52,32],[124,8],[152,8],[176,16]]],[23,44,[[4,16]]],
    [27,44,[[4,16]]],[29,44,[[4,15]]],[32,12,[]],[36,12,[]],[44,8,[]],
    [152,244,[[12,4],[28,8],[52,32],[124,10],[156,8],[180,20]]],[154,52,[[4,20]]],
  ] as const){
    for(const n of [first,first+1]){
      cpu.fill(ptr,0x55,340);
      assert.equal(call(n),ptr);
      assert.equal(call(62),first>=152?2:1);
      assert.equal(cpu.u32(ptr+size),0x55555555);
      if([3,11,13,32].includes(first))assert.ok(cpu.read(ptr+4,size-4).every(v=>v===0));
      for(const [offset,length] of buffers){
        assert.equal(cpu.u32(ptr+offset+4),length);
        assert.equal(des.read16(ptr+offset),'');
      }
    }
  }
});

test('GetLineStatus reads the voice line synchronously and writes only a valid status package',async()=>{
  const {cpu,call}=await setup();
  call(13);
  cpu.u32(status,0);cpu.u32(status+4,0xdeadbeef);
  cpu.u32(pack,0x20000008);cpu.u32(pack+4,8);cpu.u32(pack+8,ptr);
  assert.equal(call(65),undefined);
  assert.equal(call(65,true),0);
  assert.equal(cpu.u32(ptr+4),1); // EStatusIdle
  assert.equal(cpu.u32(status),0);
  assert.equal(cpu.u32(status+4),0xdeadbeef);
  cpu.u32(ptr+4,0x55);
  for(const line of [1,2,3]){
    cpu.u32(status,line);
    assert.equal(call(65,true),line===3?-6:-5);
  }
  cpu.u32(status,0);
  for(const header of [0x20000007,0x10000008,0x20000009]){
    cpu.u32(pack,header);
    assert.equal(call(65,true),-6);
  }
  cpu.u32(pack,0x20000008);cpu.u32(ptr,2);
  assert.equal(call(65,true),-6);
  assert.equal(cpu.u32(ptr+4),0x55);
});

test('voice and registration changes stay pending per phone until cancellation or destruction',async()=>{
  const {cpu,des,phone,call}=await setup(),other=new TelephonyNotifications(cpu);
  const event=pack+16,second=status+8,third=status+16;
  call(13);
  cpu.u32(pack,0x20000008);cpu.u32(pack+4,8);cpu.u32(pack+8,ptr);
  function notify(code:number,where=status,owner=phone){
    cpu.u32(event,code);cpu.u32(where+4,5);
    cpu.reg(1,where);cpu.reg(2,event);cpu.reg(3,pack);
    assert.equal(telephonyCall(cpu,des,61,owner),0);
    return cpu.u32(where)|0;
  }
  const pending=0x80000001|0;
  assert.equal(notify(6),pending);
  assert.throws(()=>phone.notify(des,status,event,pack),/重复使用/);
  assert.equal(cpu.u32(status)|0,pending);
  assert.equal(cpu.u32(status+4),7);
  assert.equal(notify(6,second),-14); // KErrInUse
  assert.equal(notify(6,second,other),pending);
  assert.equal(notify(11,third),pending);
  cpu.reg(1,13);
  assert.equal(telephonyCall(cpu,des,56,phone),0);
  assert.equal(telephonyCall(cpu,des,56,phone),-1);
  assert.equal(cpu.u32(status)|0,-3);
  assert.equal(cpu.u32(status+4),5);
  assert.equal(cpu.u32(second)|0,pending);
  assert.equal(cpu.u32(third)|0,pending);
  phone.close();other.close();
  assert.equal(cpu.u32(second)|0,-3);
  assert.equal(cpu.u32(third)|0,-3);
  assert.equal(cpu.u32(ptr+4),0); // no spurious status update
});

test('unsupported notifications and invalid packages never create pending subscriptions',async()=>{
  const {cpu,des,phone,call}=await setup(),event=pack+16;
  call(13);
  cpu.u32(pack,0x20000007);cpu.u32(pack+4,8);cpu.u32(pack+8,ptr);
  for(const [code,error] of [[6,-6],[13,-5],[15,-6]]){
    cpu.u32(event,code);
    assert.equal(phone.notify(des,status,event,pack),0);
    assert.equal(cpu.u32(status)|0,error);
    assert.equal(phone.cancel(13),-1);
  }
});

test('shared test SIM supports operator and subscriber reads without announcing a mobile connection',async()=>{
  const {cpu,des,call,request}=await setup(()=>{throw Error('SIM requests must not read battery');});
  assert.equal(call(69),undefined);
  assert.equal(call(56,true),-1);
  call(29);
  assert.equal(request(69,44),0);
  assert.equal(des.read16(ptr+4),profile.imsi);
  call(27);
  assert.equal(request(68,44),0);
  assert.equal(des.read16(ptr+4),profile.operatorName);
  call(44);
  assert.equal(request(79,8),0);
  assert.equal(cpu.u32(ptr+4),1);
  cpu.fill(ptr,0xa5,328);
  for(const n of [64,70,75,76]){
    assert.equal(request(n,328),-18);
    assert.ok(cpu.read(ptr,328).every(v=>v===0xa5));
  }
  assert.equal(call(57,true),undefined); // No dialing.
});

test('GetPhoneId returns the simulated handset profile only in a writable TPhoneIdV1 package',async()=>{
  const {cpu,des,call,request}=await setup();
  call(1);
  cpu.u32(ptr+328,0xdeadbeef);
  const before=cpu.read(ptr,328).slice();
  assert.equal(request(55,327),-6);
  assert.equal(request(55,328,true),-6);
  assert.deepEqual(cpu.read(ptr,328),before);
  assert.equal(request(55,328),0);
  assert.deepEqual([4,112,220].map(off=>des.read16(ptr+off)),['Nokia','6120 classic','000000000000000']);
  assert.equal(cpu.u32(ptr+328),0xdeadbeef);
  cpu.u32(ptr,2);
  assert.equal(request(55,328),-6);
});

test('battery and indicators read the common default and live snapshots without a radio',async()=>{
  const initial=await setup();
  initial.call(17);
  assert.equal(initial.request(67,12),0);
  assert.equal(initial.cpu.u32(ptr+4),simulatedBattery.charging?2:1);
  assert.equal(initial.cpu.u32(ptr+8),simulatedBattery.level*100);
  let battery:BatteryState={level:0.567,charging:true,source:'browser'};
  const {cpu,call,request}=await setup(()=>battery);
  call(18);
  assert.equal(request(67,12),0);
  assert.equal(cpu.u32(ptr+4),2);
  assert.equal(cpu.u32(ptr+8),57);
  call(9);
  assert.equal(request(60,12),0);
  assert.equal(cpu.u32(ptr+4),1);
  assert.equal(cpu.u32(ptr+8),3);
  battery={...battery,charging:false};
  assert.equal(request(60,12),0);
  assert.equal(cpu.u32(ptr+4),0);
});

test('ETel rejects short, read-only and wrong-version packages before writing',async()=>{
  const {cpu,call,request}=await setup();
  call(29);
  const before=cpu.read(ptr,48).slice();
  assert.equal(request(69,43),-6);
  assert.equal(request(69,44,true),-6);
  assert.deepEqual(cpu.read(ptr,48),before);
  cpu.u32(ptr,2);
  assert.equal(request(69,44),-6);
  assert.equal(cpu.u32(ptr),2);
  assert.deepEqual(cpu.read(ptr+4,44),before.subarray(4));
});

test('a synthetic ARM SIS obtains its subscriber ID via CTelephony::NewL and a TDes8 package',async()=>{
  // TRequestStatus at SP, TBuf8<44> at SP+8, TSubscriberIdV1 at SP+16.
  // Return the low byte of the UTF-16 length on success or the ETel error.
  const code=[
    0xe92d4010,0xe24dd040,0xe3a00000,0xe58d0004,
    0,0xe12fff3c,0xe1a04000, // NewL -> r4
    0xe28d0010,0,0xe12fff3c, // construct TSubscriberIdV1
    0xe3a0002c,0xe58d000c,0xe3800203,0xe58d0008, // header = 0x3000002c
    0xe1a00004,0xe1a0100d,0xe28d2008,0,0xe12fff3c,
    0xe59d0000,0xe3500000,0x05dd0014,0xe28dd040,0xe8bd8010,
    53,29,69,
  ];
  const slots=[4,8,17].map((pc,i)=>{
    const slot=24+i;code[pc]=0xe59fc000+4*(slot-pc-2);return slot;
  });
  const pkg=await readSis(sample({app:exe(code,slots,'etel3rdparty.dll')}));
  const report=await probeS60(pkg,await wasm);
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,profile.imsi.length);
});

test('deleting the ARM CTelephony instance cancels an outstanding voice subscription',async()=>{
  // TRequestStatus, TNotificationEvent and TBuf8<8> live at SP, SP+8 and
  // SP+12. The final return value is the negated completion code.
  const code=[
    0xe92d4010,0xe24dd020,0xe3a00000,0xe58d0004,
    0,0xe12fff3c,0xe1a04000, // NewL -> r4
    0xe28d0014,0,0xe12fff3c, // construct TCallStatusV1 in TBuf8
    0xe3a00006,0xe58d0008, // EVoiceLineStatusChange
    0xe3a00008,0xe58d0010,0xe3800203,0xe58d000c,
    0xe1a00004,0xe1a0100d,0xe28d2008,0xe28d300c,0,0xe12fff3c, // NotifyChange
    0xe1a00004,0xe594c000,0xe59cc004,0xe12fff3c, // deleting destructor
    0xe59d0000,0xe2600000,0xe28dd020,0xe8bd8010,
  ];
  const slots=[4,8,20].map((pc,i)=>{
    const slot=code.length;
    code[pc]=0xe59fc000+4*(slot-pc-2);
    code.push([53,13,61][i]);
    return slot;
  });
  const pkg=await readSis(sample({app:exe(code,slots,'etel3rdparty.dll')}));
  const report=await probeS60(pkg,await wasm);
  assert.equal(report.reason,undefined);
  assert.equal(report.exitCode,3); // -KErrCancel
});
