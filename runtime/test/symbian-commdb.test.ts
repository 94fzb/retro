import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {CommDb} from '../src/core/symbian/commdb';
import {Descriptors} from '../src/core/symbian/descriptors';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const table=RAM_BASE+256,column=table+128,output=column+128,pref=output+128,other=pref+256;

async function setup(provisioned=false,available=provisioned){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+4096,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const cleanup:number[]=[],traps:[string,number][]=[],bases=new Set<number>();
  const db=new CommDb(cpu,des,n=>heap.alloc(n),p=>heap.free(p,0),
    (lib,n)=>TRAP_BASE+4*(traps.push([lib,n])-1),(p,base)=>{cleanup.push(p);if(base)bases.add(p);},
    (code,name)=>{throw Error(name+' '+code);},provisioned,available);
  const dispatch=(library:string)=>(n:number,a=0,b=0,c=0,d=0)=>{
    cpu.reg(0,a);cpu.reg(1,b);cpu.reg(2,c);cpu.reg(3,d);
    return db.call(library,n);
  };
  function destroy(ptr:number,slot=1){
    const fn=cpu.u32(cpu.u32(ptr)+4*slot);
    const [lib,n]=traps[(fn-TRAP_BASE)/4];
    cpu.reg(0,ptr);
    assert.equal(db.call(lib,n),ptr);
  }
  des.initBuf16(table,48);des.write16(table,'IAP');
  des.initBuf16(column,48);des.write16(column,'Id');
  return {db,cpu,heap,cleanup,bases,des,call:dispatch('commdb.dll'),ap:dispatch('apengine.dll'),
    data:dispatch('commsdat.dll'),destroy};
}

test('CommDB opens empty tables and proxy views but an unprovisioned IAP table is unavailable with any filter',async()=>{
  const {cpu,call,cleanup,destroy,heap,des}=await setup();
  for(const owner of [call(27,1)!,call(153)!]){
    assert.ok(owner);
    assert.deepEqual(cleanup,[]);
    des.write16(table,'IAP');
    assert.throws(()=>call(31,owner,table),/OpenTableLC -18$/);
    assert.throws(()=>call(36,owner,table,column,12),/OpenTableLC -18$/);
    assert.throws(()=>call(108,owner,0xffffffff,1),/OpenIAPTableViewMatchingBearerSetLC -18$/);
    assert.deepEqual(cleanup,[]);
    des.write16(table,'OutgoingGPRS');
    des.write16(column,'Id');
    const all=call(31,owner,table)!;
    const match=call(36,owner,table,column,12)!;
    des.write16(column,'DialOutISP');
    const proxies=call(125,owner,12,column)!;
    assert.deepEqual(cleanup,[all,match,proxies]);
    while(cleanup.length){
      const view:number=cleanup.pop()!;
      for(const op of [18,19,20])assert.equal(call(op,view),-1);
      cpu.fill(output,0xaa,128);
      for(const op of [38,40,42,44,45,50]){
        const depth:number=cleanup.length;
        assert.throws(()=>call(op,view,column,output),/ReadL -1$/);
        assert.equal(cleanup.length,depth);
        assert.ok(cpu.read(output,128).every(byte=>byte===0xaa));
      }
      destroy(view);
      assert.equal(call(18,view),-8);
      assert.equal(call(82,view),undefined);
    }
    destroy(owner);
  }
  assert.equal(heap.allocations.size,0);
});

test('CommDB rejects invalid bearer filters and old views stay invalid after database address reuse',async()=>{
  const {call,cleanup,destroy,heap}=await setup();
  const owner=call(153)!;
  assert.throws(()=>call(108,owner,0,1),/-6$/);
  assert.throws(()=>call(108,owner,1,3),/-6$/);
  assert.throws(()=>call(36,owner,table,0),/越界/);
  assert.equal(heap.allocations.size,1);
  assert.deepEqual(cleanup,[]);
  assert.throws(()=>call(108,owner,0x40,0),/-18$/);
  const view=call(125,owner,12,column)!;
  assert.equal(cleanup.pop(),view);
  assert.equal(call(81,owner),owner);
  assert.throws(()=>call(31,owner,table),/-8$/);
  const reopened=call(153)!;
  assert.equal(reopened,owner);
  assert.equal(call(18,view),-8);
  assert.equal(call(82,view),view);
  destroy(reopened,0);
  assert.ok(heap.allocations.has(reopened),'D1 leaves allocation ownership to the caller');
  heap.free(reopened,0);
  assert.equal(heap.allocations.size,0);
});

test('CommDB NewL reports ECommDbOpened independently of bearer availability',async()=>{
  const {cpu,call,heap,destroy}=await setup(true,false);
  for(const n of [131,154,155]){
    cpu.u32(output,0xffffffff);
    const db=call(n,n===154?output:1,output)!;
    assert.equal(cpu.u32(output),n===155?0xffffffff:2);
    const view=call(31,db,table)!;
    assert.equal(call(22,view,output),-21);
    for(const write of [71,73,76,79])assert.throws(()=>call(write,view,column,output),/-18$/);
    assert.equal(cpu.u32(output),n===155?0xffffffff:2);
    assert.equal(call(18,view),0);
    destroy(view);destroy(db);
    assert.equal(call(22,view,output),-8);
  }
  assert.throws(()=>call(131,1,0),/越界/);
  assert.equal(heap.allocations.size,0);
});

test('offline CommDB retains the default profile but offers no available bearer',async()=>{
  const {db,call,des}=await setup(true,false);
  const owner=call(27,1)!,view=call(31,owner,table)!;
  assert.equal(call(18,view),0);
  des.write16(column,'Name');des.initBuf16(output,32);
  assert.equal(call(45,view,column,output),0);
  assert.equal(des.read16(output),'Internet');
  assert.equal(db.isDefaultAccessPoint('Internet'),true);
  assert.throws(()=>call(108,owner,0xffffffff,1),/-18$/);
});

test('online CommDB enumerates a single direct IAP and opens linked records by Id',async()=>{
  const {db,call,cpu,des,cleanup,heap,destroy}=await setup(true);
  const owner=call(27,1)!;
  des.write16(table,'iap');
  const iap=call(31,owner,table)!;
  function readUint(view:number,key:string){
    des.write16(column,key);
    assert.equal(call(50,view,column,output),0);
    return cpu.u32(output);
  }
  function readText(view:number,key:string){
    des.write16(column,key);
    des.initBuf16(output,48);
    assert.equal(call(45,view,column,output),0);
    return des.read16(output);
  }
  cpu.u32(output,0xdeadbeef);
  assert.throws(()=>call(50,iap,column,output),/ReadL -1$/);
  assert.equal(cpu.u32(output),0xdeadbeef);
  assert.equal(call(18,iap),0);
  assert.equal(readUint(iap,'ID'),1);
  assert.equal(db.isDefaultAccessPoint('Internet'),false);
  assert.equal(readText(iap,'Name'),'Internet');
  assert.equal(db.isDefaultAccessPoint('Internet'),true);
  assert.equal(db.isDefaultAccessPoint('Other'),false);
  for(const [link,target] of [['IAPService','LANService'],['IAPBearer','LANBearer'],['IAPNetwork','Network']]){
    const id=readUint(iap,link);
    assert.equal(id,1);
    if(link!=='IAPNetwork')assert.equal(readText(iap,link+'Type'),target);
    des.write16(table,target);
    des.write16(column,'Id');
    const row=call(36,owner,table,column,id)!;
    assert.equal(call(18,row),0);
    assert.equal(readUint(row,'Id'),id);
    assert.equal(readText(row,'Name'),target==='LANBearer'?'LAN':'Internet');
    assert.equal(call(19,row),-1);
    assert.equal(cleanup.pop(),row);
    destroy(row);
  }
  des.write16(column,'IAPServiceType');
  assert.equal(call(40,iap,column,output),0);
  assert.equal(cpu.u32(output),10);
  des.initBuf8(output,48);
  assert.equal(call(44,iap,column,output),0);
  assert.equal(des.read8(output),'LANService');
  for(const key of ['Missing','__proto__','constructor']){
    des.write16(column,key);
    assert.throws(()=>call(45,iap,column,output),/ReadL -1$/);
    assert.equal(des.read8(output),'LANService');
  }
  assert.equal(call(19,iap),-1);
  assert.throws(()=>call(50,iap,column,output),/ReadL -1$/);
  assert.equal(call(20,iap),0);
  assert.equal(readUint(iap,'IAPNetwork'),1);
  assert.equal(call(20,iap),-1);
  assert.equal(call(18,iap),0);
  destroy(owner);
  assert.equal(call(18,iap),-8);
  assert.throws(()=>call(50,iap,column,output),/ReadL -8$/);
  assert.deepEqual(cleanup,[iap]);
  destroy(cleanup.pop()!);
  assert.equal(heap.allocations.size,0);
});

test('outgoing packet clients can read the virtual IAP service as an owned HBufC and match its APN',async()=>{
  const {call,des,cleanup,bases,destroy,heap}=await setup(true);
  const owner=call(153)!;
  const view=call(108,owner,0x0a,1)!;
  assert.equal(call(18,view),0);
  des.write16(column,'IAPServiceType');
  const text=call(42,view,column)!;
  assert.equal(des.read16(text),'OutgoingGPRS');
  assert.equal(cleanup.pop(),text);
  assert.ok(!bases.has(text)&&bases.has(view));
  des.write16(table,des.read16(text));
  heap.free(text);
  des.write16(column,'Id');
  const service=call(36,owner,table,column,1)!;
  assert.equal(call(18,service),0);
  des.initBuf16(output,48);
  for(const [key,value] of [['Name','Internet'],['APN','internet'],['IpGateway','0.0.0.0']]){
    des.write16(column,key);
    assert.equal(call(45,service,column,output),0);
    assert.equal(des.read16(output),value);
  }
  while(cleanup.length)destroy(cleanup.pop()!);
  destroy(owner);
  assert.equal(heap.allocations.size,0);
});

test('online CommDB filters profiles by field, bearer and direction without an implicit proxy',async()=>{
  const {call,cpu,des,cleanup,destroy,heap}=await setup(true);
  const owner=call(153)!;
  const first=(n:number,b:number,c:number,d=0)=>call(18,call(n,owner,b,c,d)!);
  for(const direction of [0,1,2]){
    for(const bearer of [4,0x20,0x40,0xffffffff])assert.equal(first(108,bearer,direction),0);
    for(const bearer of [1,0x10])assert.equal(first(108,bearer,direction),-1);
    assert.equal(first(108,2,direction),direction===2?-1:0);
  }
  assert.throws(()=>call(108,owner,4,3),/-6$/);
  assert.throws(()=>call(108,owner,0,1),/-6$/);
  assert.equal(first(36,table,column,2),-1);
  assert.equal(first(36,table,column,1),0);
  des.write16(column,'IAPServiceType');
  des.initBuf16(output,48);
  des.write16(output,'LANService');
  assert.equal(first(34,table,column,output),0);
  des.initBuf8(output,48);
  des.write8(output,'LANService');
  assert.equal(first(35,table,column,output),0);
  des.write8(output,'OutgoingGPRS');
  assert.equal(first(35,table,column,output),-1);
  des.write16(table,'LANService');
  des.write16(column,'IpAddrFromServer');
  assert.equal(first(33,table,column,0),-1);
  assert.equal(first(33,table,column,1),0);
  assert.equal(call(38,cleanup.at(-1)!,column,output),0);
  assert.equal(cpu.u32(output),1);
  assert.equal(first(125,1,table),-1);
  for(const key of ['IncomingGPRS','Proxies','Unknown']){
    des.write16(table,key);
    assert.equal(first(31,table,0),-1);
  }
  for(const key of ['ConnectionPreferences','WAPIPBearer']){
    des.write16(table,key);
    des.write16(column,'IAP');
    assert.equal(first(36,table,column,1),0);
  }
  while(cleanup.length)destroy(cleanup.pop()!);
  destroy(owner);
  assert.equal(heap.allocations.size,0);
});

test('APEngine reads the stored outgoing preference even offline and borrows its database',async()=>{
  for(const [provisioned,available] of [[false,false],[true,false],[true,true]]){
    const {call,ap,cpu,cleanup,heap,destroy}=await setup(provisioned,available);
    const owner=call(27,1)!;
    assert.throws(()=>ap(79,0),/NewLC -8$/);
    const handler=ap(79,owner)!;
    assert.deepEqual(cleanup,[handler]);
    cpu.reg(13,other);
    cpu.u32(other,output+4);
    cpu.u32(other+4,output+8);
    cpu.fill(output,0xaa,12);
    for(const [rank,dir] of [[1,2],[2,1]])assert.throws(()=>ap(75,handler,rank,dir,output),/IapTypeL -1$/);
    if(provisioned){
      cpu.u32(other+4,0);
      assert.throws(()=>ap(75,handler,1,1,output),/越界/);
      assert.ok(cpu.read(output,12).every(byte=>byte===0xaa));
      cpu.u32(other+4,output+8);
      assert.equal(ap(75,handler,1,1,output),0);
      assert.deepEqual([cpu.u32(output),cpu.u32(output+4),cpu.u32(output+8)],[4,3,1]);
    }else{
      assert.throws(()=>ap(75,handler,1,1,output),/IapTypeL -1$/);
      assert.ok(cpu.read(output,12).every(byte=>byte===0xaa));
    }
    destroy(owner);
    assert.throws(()=>ap(75,handler,1,1,output),/IapTypeL -8$/);
    destroy(cleanup.pop()!);
    assert.equal(heap.allocations.size,0);
  }
});

test('WLAN power settings use a private edit until commit and release the writer on cancel or destruction',async()=>{
  for(let run=0;run<2;run++){
    const {call,des,cpu,cleanup,heap,destroy}=await setup(true);
    const owner=call(153)!;
    const iap=call(31,owner,table)!;
    assert.equal(call(69,iap),-1);
    assert.equal(call(18,iap),0);
    assert.equal(call(69,iap),-21);
    des.write16(table,'WLANDeviceTable');
    des.write16(column,'WlanDeviceSettingsType');
    const reader=call(36,owner,table,column,1)!;
    const writer=call(31,owner,table)!;
    assert.equal(call(18,reader),0);
    assert.equal(call(18,writer),0);
    des.write16(column,'WlanPowerMode');
    const read=()=>{
      assert.equal(call(38,reader,column,output),0);
      return cpu.u32(output);
    };
    assert.equal(read(),1);
    assert.throws(()=>call(71,writer,column,output),/WriteBoolL -18$/);
    assert.equal(call(37,writer),-18);
    cpu.u32(other,0);
    for(const end of [3,37]){
      assert.equal(call(69,writer),0);
      assert.equal(call(69,reader),-14);
      assert.equal(call(19,writer),-14);
      assert.throws(()=>call(38,writer,column,output),/ReadL -14$/);
      assert.throws(()=>call(71,writer,table,other),/WriteBoolL -1$/);
      assert.equal(call(71,writer,column,other),0);
      assert.equal(read(),1);
      assert.equal(call(end,writer),0);
      assert.equal(read(),end===3?1:0);
    }
    assert.equal(call(69,writer),0);
    cpu.u32(other,1);
    assert.equal(call(71,writer,column,other),0);
    destroy(cleanup.pop()!);
    assert.equal(read(),0);
    cpu.u32(output,1);
    assert.equal(call(50,reader,column,output),0);
    assert.equal(cpu.u32(output),0);
    assert.equal(call(69,reader),0);
    assert.equal(call(37,reader,0,1),0);
    assert.equal(call(69,reader),-21);
    while(cleanup.length)destroy(cleanup.pop()!);
    destroy(owner);
    assert.equal(heap.allocations.size,0);
  }
});

test('TCommDbConnPref setters and getters are independent and Compare ignores unset fields',async()=>{
  const {call}=await setup();
  assert.equal(call(169,pref),pref);
  assert.equal(call(206,other),other);
  for(const [set,get,value] of [[160,171,0x42],[162,148,3],[163,149,1],[164,151,15],[165,152,7]]){
    assert.equal(call(get,pref),0);
    assert.equal(call(set,pref,value),0);
    assert.equal(call(get,pref),value);
    assert.equal(call(get,other),0);
  }
  assert.equal(call(146,pref,other),0);
  call(164,other,10);call(165,other,8);call(163,other,1);
  assert.equal(call(146,pref,other),-2);
  call(169,pref);
  assert.equal(call(151,pref),0);
  assert.equal(call(151,other),10);
});

test('CApSelect filters the stored WAP profile independently of a live connection',async()=>{
  for(const available of [false,true]){
    const {call,ap,cpu,cleanup,heap,des,destroy,bases}=await setup(true,available);
    const db=call(27,1)!;
    assert.throws(()=>ap(180,0,16,32,1),/NewLC -8$/);
    assert.throws(()=>ap(180,db,64,32,1),/NewLC -312$/);
    assert.throws(()=>ap(180,db,16,0,1),/NewLC -311$/);
    assert.deepEqual(cleanup,[]);
    // Opera Mini and Opera Mobile request WLAN only. The virtual LAN has no SSIDs.
    const wlan=ap(180,db,16,32,1)!;
    assert.equal(ap(171,wlan),0);
    assert.equal(ap(179,wlan),0);
    assert.equal(ap(184,wlan),0);
    assert.equal(ap(176,wlan),undefined);
    assert(bases.has(wlan));
    const all=ap(180,db,16,0xffffffff,1)!;
    assert.equal(ap(179,all),1);
    assert.equal(ap(171,all),1);
    assert.equal(ap(167,all),64);
    assert.equal(ap(176,all),1);
    assert.equal(ap(212,all),1);
    const name=ap(177,all)!;
    assert.equal(des.read16(name),'Internet');
    assert.throws(()=>des.write16(name,'wrong'),/只读/);
    assert.equal(ap(184,all),0);
    assert.equal(ap(183,all),1);
    assert.equal(ap(185,all),0);
    assert.equal(ap(177,all),name);
    assert.deepEqual(cleanup,[wlan,all]);
    cpu.reg(13,other);
    for(const [n,isp,ip,vpn,count] of [[181,16,2,2,0],[182,16,1,0,0],[236,16,1,1,1],
        [236,4,1,2,1],[236,8,1,2,0],[236,32,1,2,0],[236,2,1,2,0]]){
      cpu.u32(other,ip);
      cpu.u32(other+4,vpn);
      cpu.u32(other+8,1);
      assert.equal(ap(179,ap(n,db,isp,8,1)!),count);
    }
    destroy(db);
    assert.equal(ap(171,all),undefined);
    while(cleanup.length)destroy(cleanup.pop()!);
    assert.equal(heap.allocations.size,0);
  }
});

test('CApUtils maps only stored WAP and IAP identifiers and rejects stale borrowed databases',async()=>{
  for(const provisioned of [false,true]){
    const {call,ap,cleanup,heap,destroy}=await setup(provisioned,false);
    const db=call(153)!;
    const utils=ap(159,db)!;
    assert.deepEqual(cleanup,[utils]);
    assert.equal(ap(144,utils,1),Number(provisioned));
    assert.equal(ap(151,utils,1),Number(provisioned));
    assert.equal(ap(146,utils,1),provisioned?64:32);
    assert.equal(ap(151,utils,2),0);
    assert.equal(ap(146,utils,2),32);
    assert.equal(ap(189,utils),undefined);
    for(const n of [147,154,155]){
      if(provisioned)assert.equal(ap(n,utils,1),1);
      else assert.throws(()=>ap(n,utils,1),/CApUtils -1$/);
      assert.throws(()=>ap(n,utils,2),/CApUtils -1$/);
    }
    const all=ap(180,db,16,8,1)!;
    assert.equal(ap(171,all),Number(provisioned));
    destroy(db);
    const replacement=call(153)!;
    assert.equal(replacement,db);
    assert.throws(()=>ap(154,utils,1),/CApUtils -8$/);
    destroy(replacement);
    while(cleanup.length)destroy(cleanup.pop()!);
    assert.equal(heap.allocations.size,0);
  }
});

test('CommsDat v1.1 IAP sets materialize the shared profile through MMetaDatabase and own their snapshots',async()=>{
  const {cpu,heap,data,des,cleanup,destroy}=await setup(true,false);
  assert.equal(data(30),0x10101);
  assert.throws(()=>data(39,0x10201),/CMDBSession::NewL -5$/);
  const session=data(39,data(30))!;
  assert.deepEqual(cleanup,[]);
  const set=heap.alloc(40);
  assert.equal(data(92,set,0x02800000),set);
  assert.equal(data(128,set),0x02ffff00);
  assert.equal(cpu.u32(set+16),0);
  assert.equal(cpu.u32(set+28),8);
  assert.throws(()=>data(55,set+4,0),/LoadL -8$/);
  for(let n=0;n<2;n++){
    assert.equal(data(55,set+4,session),0);
    assert.equal(cpu.u32(set+16),1);
    assert.equal(cpu.u32(set+24),1);
    const record=cpu.u32(cpu.u32(set+20));
    assert.equal(data(127,record),1);
    assert.equal(data(125,record+16),1);
    assert.equal(data(125,record+32),0);
    assert.equal(des.read16(cpu.u32(record+32+12)),'Internet');
    assert.equal(des.read16(cpu.u32(record+48+12)),'LANService');
    assert.equal(des.read16(cpu.u32(record+84+12)),'LANBearer');
    for(const offset of [64,100,120])assert.equal(cpu.u32(record+offset+12),1);
    assert.equal(heap.allocations.size,4);
  }
  destroy(session);
  assert.throws(()=>data(55,set+4,session),/LoadL -8$/);
  assert.equal(data(97,set),set);
  assert.equal(cpu.u32(set+16),0);
  assert.equal(heap.allocations.size,1);
  heap.free(set);
});

test('CommsDat rejects missing or unsupported tables and preserves pending request ownership',async()=>{
  const {cpu,heap,data,cleanup,destroy}=await setup(false);
  const session=data(41,data(30))!;
  assert.deepEqual(cleanup,[session]);
  assert.throws(()=>data(92,0,0x02800000),/越界/);
  const set=heap.alloc(40);
  for(const [id,error] of [[0x02800000,-1],[0x03000000,-5]]){
    assert.equal(data(94,set,id),set);
    assert.throws(()=>data(55,set+4,session),new RegExp('LoadL '+error+'$'));
    assert.equal(cpu.u32(set+16),0);
    assert.equal(data(98,set),set);
  }
  assert.equal(data(92,set,0x02800000),set);
  assert.equal(data(53,set+4,0,output),-1);
  cpu.u32(output+4,1);
  assert.equal(data(53,set+4,session,output),0);
  assert.equal(cpu.u32(output),0x80000001);
  assert.equal(cpu.u32(output+4),3);
  assert.equal(data(53,set+4,session,output),-14);
  assert.equal(data(52,set+4,session,output),0);
  assert.equal(cpu.u32(output)|0,-3);
  assert.equal(cpu.u32(output+4),1);
  assert.equal(data(53,set+4,session,output),0);
  destroy(cleanup.pop()!);
  assert.equal(cpu.u32(output)|0,-3);
  assert.equal(data(229,set+4),set);
  assert.equal(heap.allocations.size,0);
});
