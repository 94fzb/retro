import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {ArmCpu,RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {Heap} from '../src/core/mrp/heap';
import {ActiveScheduler} from '../src/core/symbian/active';
import {AudioPlayers,type SymbianAudioCommand} from '../src/core/symbian/audio-player';
import {Descriptors} from '../src/core/symbian/descriptors';
import {SymbianDrives} from '../src/core/symbian/drives';
import {FileServer} from '../src/core/symbian/file-server';
import {AudioEngine} from '../src/platform/audio';

const wasm=readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const observer=RAM_BASE+0x100,vtable=observer+32,init=vtable+64,complete=init+64;
const out=RAM_BASE+0x300,path=out+16,clip='C:\\resource\\apps\\test.wav';

// Silent, synthetic 8-bit mono PCM. The default clip lasts exactly 10 ms.
function wave(frames=80,rate=8000){
  const data=Buffer.alloc(44+frames);
  data.write('RIFF');data.writeUInt32LE(data.length-8,4);
  data.write('WAVEfmt ',8);data.writeUInt32LE(16,16);
  data.writeUInt16LE(1,20);data.writeUInt16LE(1,22);
  data.writeUInt32LE(rate,24);data.writeUInt32LE(rate,28);
  data.writeUInt16LE(1,32);data.writeUInt16LE(8,34);
  data.write('data',36);data.writeUInt32LE(frames,40);
  data.fill(128,44);
  return data;
}

async function setup(emit?:(command:SymbianAudioCommand)=>void,source=wave()){
  const cpu=await ArmCpu.create(await wasm,1024*1024);
  const heap=new Heap(cpu,RAM_BASE+0x1000,RAM_BASE+cpu.size);
  const des=new Descriptors(cpu);
  const drives=new SymbianDrives({uid:1,name:'Audio',version:'1',vendor:'Test',warnings:[],files:[
    {path:clip,index:0,operation:1,bytes:source},
  ]});
  const fs=new FileServer(cpu,des,drives);
  drives.write(drives.privatePath+'bad.wav',Uint8Array.of(1,2,3));
  drives.write(drives.privatePath+'long.wav',wave(5000,1));
  cpu.u32(observer,vtable);cpu.u32(vtable,init);cpu.u32(vtable+4,complete);
  des.initBuf16(path,256);
  function name(text:string){des.write16(path,text);return path;}
  const calls:number[][]=[];
  const hooks={notify:async(_address:number)=>{}};
  async function invoke(address:number,...args:number[]){
    calls.push([address,...args]);
    await hooks.notify(address);
    return 0;
  }
  const scheduler=new ActiveScheduler(cpu,invoke);
  const traps=new Map<number,[string,number]>();
  const audio=new AudioPlayers(cpu,fs,size=>heap.alloc(size),ptr=>heap.free(ptr,0),(library,slot)=>{
    const address=TRAP_BASE+4*traps.size;
    traps.set(address,[library,slot]);
    return address;
  },invoke,emit);
  function call(n:number,a:number,b=0,owner=scheduler){
    cpu.reg(0,a);cpu.reg(1,b);
    return audio.call('mediaclientaudio.dll',n,owner);
  }
  function virtual(ptr:number,n:number,b=0){
    const [library,slot]=traps.get(cpu.u32(cpu.u32(ptr)+4*n))!;
    assert.deepEqual([library,slot],['CMdaAudioPlayerUtility',n]);
    cpu.reg(0,ptr);cpu.reg(1,b);
    return audio.call(library,slot,scheduler);
  }
  const interval=(address:number)=>cpu.u32(address+4)*0x100000000+cpu.u32(address);
  function position(ptr:number){
    assert.equal(call(14,ptr,out),0);
    return interval(out);
  }
  const advance=(us:number)=>scheduler.runSlice(16,us);
  return {cpu,heap,call,virtual,name,calls,hooks,scheduler,interval,position,advance};
}

test('CMdaAudioPlayerUtility invokes the observer asynchronously and Play from InitComplete uses the clip duration',async()=>{
  const {cpu,call,virtual,name,calls,hooks,interval,position,advance}=await setup();
  const ptr=call(19,name(clip),observer)!;
  const duration=virtual(ptr,8)!;
  assert.equal(interval(duration),0);
  assert.equal(call(12,ptr,out),-18);
  assert.equal(call(14,ptr,out),-18);
  assert.equal(call(159,ptr,out),1);
  assert.equal(virtual(ptr,3),0,'Play during open must not discard the pending initialization');
  assert.deepEqual(calls,[]);
  hooks.notify=async address=>{
    if(address!==init)return;
    assert.equal(interval(duration),10000);
    assert.equal(call(159,ptr,out),0);
    assert.equal(interval(out),10000);
    assert.equal(call(12,ptr,out),0);
    assert.equal(cpu.u32(out),64000);
    assert.equal(virtual(ptr,3),0);
  };
  assert.deepEqual(await advance(0),{state:'timer',callbacks:1,nowUs:0,nextDueUs:10000});
  assert.deepEqual(calls,[[init,observer,0,duration]]);
  assert.equal((await advance(9999)).callbacks,0);
  assert.equal(position(ptr),9999);
  assert.equal(virtual(ptr,3),0,'duplicate Play does not restart playback');
  assert.deepEqual(await advance(1),{state:'idle',callbacks:1,nowUs:10000});
  assert.deepEqual(calls,[[init,observer,0,duration],[complete,observer,0]]);
  assert.equal(position(ptr),0);
});

test('SetPosition clamps 64-bit offsets, preserves paused state and replaces the pending completion',async()=>{
  const commands:SymbianAudioCommand[]=[];
  const {cpu,call,virtual,name,calls,position,advance}=await setup(c=>commands.push(c));
  const player=call(19,name(clip),observer)!;
  function seek(low:number,high=0){
    cpu.u32(out,low);cpu.u32(out+4,high);
    assert.equal(call(15,player,out),0);
  }
  seek(7800); // Pending initialisation is not cancelled.
  await advance(0);
  assert.equal(position(player),0);
  seek(1,1);assert.equal(position(player),10000);
  seek(0xffffffff,-1);assert.equal(position(player),0);
  virtual(player,3);await advance(5000);
  seek(1000);
  assert.equal(position(player),1000);
  assert.equal((await advance(5000)).callbacks,0);
  assert.equal(call(37,player),0);
  seek(9000);await advance(5000);
  assert.equal(position(player),9000);
  virtual(player,3);
  assert.equal((await advance(1000)).callbacks,1);
  assert.equal(calls.length,2);
  assert.deepEqual(commands.flatMap(c=>c.action==='start'?[c.position]:[]),[0,.001,.009]);
});

test('Pause preserves position, Play resumes for the remaining interval, Stop rewinds paused or playing clips',async()=>{
  const {call,virtual,name,calls,position,advance}=await setup();
  const ptr=call(35,observer)!;
  assert.equal(call(42,ptr,name(clip)),0);
  await advance(0);
  assert.equal(call(37,ptr),-18);
  virtual(ptr,3);
  await advance(3000);
  assert.equal(call(37,ptr),0);
  assert.equal((await advance(20000)).state,'idle');
  assert.equal(position(ptr),3000);
  virtual(ptr,3);
  assert.equal((await advance(6999)).callbacks,0);
  assert.equal(position(ptr),9999);
  assert.equal((await advance(1)).callbacks,1);
  assert.deepEqual(calls.slice(1),[[complete,observer,0]]);
  for(const paused of [false,true]){
    virtual(ptr,3);
    await advance(2000);
    if(paused)call(37,ptr);
    assert.equal(virtual(ptr,4),0);
    assert.equal(position(ptr),0);
    assert.equal((await advance(10000)).callbacks,0);
  }
});

test('OpenFileL replaces pending work and Close or destruction cancels callbacks even after pointer reuse',async()=>{
  const {heap,call,virtual,name,calls,advance}=await setup();
  const ptr=call(19,name('missing.wav'),observer)!;
  call(42,ptr,name(clip));
  assert.equal((await advance(0)).callbacks,1);
  assert.deepEqual(calls,[[init,observer,0,virtual(ptr,8)]]);
  virtual(ptr,3);
  await advance(5000);
  call(42,ptr,name(clip));
  assert.equal(call(36,ptr),0);
  assert.equal((await advance(10000)).callbacks,0);
  assert.equal(call(14,ptr,out),-18);
  call(42,ptr,name(clip));
  assert.equal(virtual(ptr,1),0);
  assert.equal(heap.allocations.has(ptr),false);
  assert.equal(call(40,ptr,out),undefined);
  assert.equal(call(35,observer),ptr);
  assert.equal((await advance(0)).callbacks,0);
  call(42,ptr,name(clip));
  await advance(0);
  virtual(ptr,3);
  assert.equal(virtual(ptr,0),0);
  assert.equal(heap.allocations.has(ptr),true);
  assert.equal((await advance(10000)).callbacks,0);
});

test('missing, invalid and private files report InitComplete errors and Play reports KErrNotReady',async()=>{
  const {call,virtual,name,calls,advance,interval}=await setup();
  const ptr=call(35,observer)!;
  const duration=virtual(ptr,8)!;
  for(const [file,error] of [['missing.wav',-1],['bad.wav',-5],['C:\\private\\00000002\\hidden.wav',-21]] as const){
    calls.length=0;
    assert.equal(call(42,ptr,name(file)),0);
    assert.deepEqual(calls,[]);
    assert.equal((await advance(0)).callbacks,1);
    assert.deepEqual(calls,[[init,observer,error,duration]]);
    assert.equal(interval(duration),0);
    assert.equal(virtual(ptr,3),0);
    assert.equal(calls.length,1);
    assert.equal((await advance(0)).callbacks,1);
    assert.deepEqual(calls[1],[complete,observer,-18]);
  }
});

test('duration and position use two EABI words, volume is clamped and the player belongs to its scheduler',async()=>{
  const {cpu,call,virtual,name,interval,position,advance}=await setup();
  const ptr=call(19,name('long.wav'),observer)!;
  await advance(0);
  const other=new ActiveScheduler(cpu,async()=>0);
  assert.equal(call(36,ptr,0,other),undefined);
  assert.equal(interval(virtual(ptr,8)!),5_000_000_000);
  assert.equal(call(159,ptr,out),0);
  assert.equal(interval(out),5_000_000_000);
  assert.equal(virtual(ptr,9),10);
  for(const [request,value] of [[-1,0],[7,7],[99,10]]){
    assert.equal(virtual(ptr,5,request),0);
    assert.equal(call(40,ptr,out),0);
    assert.equal(cpu.u32(out),value);
  }
  virtual(ptr,3);
  assert.equal((await advance(4_500_000_000)).callbacks,0);
  assert.equal(position(ptr),4_500_000_000);
  assert.equal((await advance(500_000_000)).callbacks,1);
});

test('simultaneous audio completion and CTimer RunL share the same callback budget',async()=>{
  const {cpu,call,virtual,name,calls,scheduler,advance}=await setup();
  const ptr=call(19,name(clip),observer)!;
  await advance(0);
  const timer=RAM_BASE+0x800,table=timer+64,runL=table+64;
  await scheduler.call(887,timer,1);
  cpu.u32(timer,table);cpu.u32(table+16,runL);
  await scheduler.call(881,timer);
  await scheduler.call(424,timer);
  await scheduler.call(885,timer,10000);
  virtual(ptr,3);
  assert.deepEqual(await scheduler.runSlice(1,10000),{state:'budget',callbacks:1,nowUs:10000});
  assert.equal(cpu.u32(timer+4),0);
  assert.deepEqual(calls.slice(1),[[complete,observer,0]]);
  assert.deepEqual(await scheduler.runSlice(1,0),{state:'idle',callbacks:1,nowUs:10000});
  assert.deepEqual(calls.slice(2),[[runL,timer]]);
});

test('an observer exception leaves no stale event and releases the scheduler for subsequent playback',async()=>{
  const {call,virtual,name,calls,hooks,advance}=await setup();
  const ptr=call(19,name(clip),observer)!;
  await advance(0);
  const error=Error('observer failed');
  hooks.notify=async()=>{throw error;};
  virtual(ptr,3);
  await assert.rejects(advance(10000),e=>e===error);
  hooks.notify=async()=>{};
  assert.equal((await advance(0)).callbacks,0);
  virtual(ptr,3);
  assert.equal((await advance(10000)).callbacks,1);
  assert.deepEqual(calls.slice(1),[[complete,observer,0],[complete,observer,0]]);
});

test('scheduled services retain ordering and remove cancelled deadlines',async()=>{
  const {scheduler}=await setup();
  const events:string[]=[];
  const cancel=scheduler.schedule(1,async()=>{events.push('cancelled');});
  cancel();cancel();
  scheduler.schedule(10,async()=>{
    events.push('first');
    scheduler.schedule(0,async()=>{events.push('rearmed');});
  });
  scheduler.schedule(10,async()=>{events.push('second');});
  assert.deepEqual(await scheduler.runSlice(1,9),{state:'timer',callbacks:0,nowUs:9,nextDueUs:10});
  assert.deepEqual(await scheduler.runSlice(1,1),{state:'budget',callbacks:1,nowUs:10,nextDueUs:10});
  assert.deepEqual(events,['first']);
  assert.deepEqual(await scheduler.runSlice(2,0),{state:'idle',callbacks:2,nowUs:10});
  assert.deepEqual(events,['first','second','rearmed']);
  for(const delay of [-1,0.5,Infinity,NaN,Number.MAX_SAFE_INTEGER])
    assert.throws(()=>scheduler.schedule(delay,async()=>{}),/时间/);
  const pending=Array.from({length:256},()=>scheduler.schedule(50,async()=>{}));
  assert.throws(()=>scheduler.schedule(0,async()=>{}),/数量/);
  for(const remove of pending)remove();
  assert.deepEqual(await scheduler.runSlice(),{state:'idle',callbacks:0,nowUs:10});
});

test('live CMda commands drive the shared AudioEngine while the scheduler alone owns completion',async t=>{
  const audio=new AudioEngine({autoTimer:false});
  t.after(()=>audio.dispose());
  const events:SymbianAudioCommand[]=[];
  const {call,virtual,name,advance,hooks,calls,position}=await setup(message=>{
    const copy=structuredClone(message,{transfer:message.action==='create'?[message.bytes.buffer]:[]});
    events.push(copy);
    audio.handle(copy);
  });
  const ptr=call(19,name(clip),observer)!;
  virtual(ptr,5,7);
  hooks.notify=async address=>{
    if(address===init){
      assert.equal(audio.players.get(ptr).level,70);
      virtual(ptr,3);
    }else assert.equal(audio.players.get(ptr).playing,false);
  };
  assert.equal(events.length,0);
  await advance(0);
  const voice=audio.players.get(ptr);
  assert.equal(voice.song.kind,'pcm');
  assert.equal(voice.song.frames,80);
  assert.equal(voice.song.duration,0.01);
  assert(voice.song.samples[0].every((n:number)=>n===0));
  assert.deepEqual(events.map(e=>e.action),['create','volume','start']);
  assert.equal(voice.playing,true);
  assert.equal(voice.loops,1);
  await advance(2500);
  virtual(ptr,3);
  assert.equal(events.length,3);
  assert.equal(call(37,ptr),0);
  assert.equal(voice.playing,false);
  await advance(30000);
  assert.equal(position(ptr),2500);
  virtual(ptr,3);
  assert.equal(voice.position,0.0025);
  assert.equal(voice.playing,true);
  virtual(ptr,5,-1);
  assert.equal(voice.level,0);
  virtual(ptr,5,51);
  assert.equal(voice.level,100);
  assert.equal((await advance(7499)).callbacks,0);
  assert.equal((await advance(1)).callbacks,1);
  assert.deepEqual(calls.slice(1),[[complete,observer,0]]);
  assert.equal(voice.playing,false);
  virtual(ptr,3);
  assert.equal(voice.position,0);
  await advance(2000);
  virtual(ptr,4);
  assert.equal(position(ptr),0);
  assert.equal((await advance(10000)).callbacks,0);
  virtual(ptr,3);
  virtual(ptr,1);
  assert.equal(audio.players.size,0);
  assert.equal((await advance(10000)).callbacks,0);
  assert.deepEqual(events.slice(-3).map(e=>e.action),['start','stop','close']);
  assert(events.every(e=>e.id===ptr&&e.serial===events[0].serial));
});

test('CMda dispatch cancels pending opens and closes the old engine voice on reopen or pointer reuse',async()=>{
  const events:SymbianAudioCommand[]=[];
  const {call,virtual,name,advance,calls}=await setup(event=>events.push(event));
  const ptr=call(19,name(clip),observer)!;
  call(36,ptr);
  await advance(0);
  assert.equal(events.length,0);
  assert.deepEqual(calls,[]);
  for(const file of ['missing.wav','bad.wav','long.wav']){
    call(42,ptr,name(file));
    await advance(0);
    virtual(ptr,3);
    await advance(0);
    call(36,ptr);
  }
  assert.equal(events.length,0);
  call(42,ptr,name(clip));
  await advance(0);
  virtual(ptr,3);
  call(42,ptr,name(clip));
  await advance(0);
  virtual(ptr,1);
  assert.equal(call(19,name(clip),observer),ptr);
  await advance(0);
  call(36,ptr);
  assert.deepEqual(events.map(e=>e.action),
    ['create','volume','start','stop','close','create','volume','close','create','volume','close']);
  assert.equal(new Set(events.filter(e=>e.action==='create').map(e=>e.serial)).size,3);
  assert.equal((await advance(10000)).callbacks,0);
});

test('a disconnected audio sink leaves CMda callbacks and guest time intact',async()=>{
  const {call,virtual,name,advance,calls}=await setup(()=>{throw Error('speaker lost');});
  const ptr=call(19,name(clip),observer)!;
  await advance(0);
  virtual(ptr,3);
  assert.equal((await advance(10000)).callbacks,1);
  assert.deepEqual(calls,[[init,observer,0,virtual(ptr,8)],[complete,observer,0]]);
  assert.equal(call(36,ptr),0);
});

test('OpenDesL and descriptor constructors share asynchronous WAV timing, copy and cancellation',async()=>{
  for(const n of [17,28,38]){
    const events:SymbianAudioCommand[]=[];
    const {cpu,call,virtual,advance,calls,interval}=await setup(event=>events.push(event));
    const samples=wave(),start=path+16;
    cpu.u32(path,0x10000000|samples.length);
    cpu.u32(path+4,start);
    cpu.write(start,samples);
    const player=n===38?call(35,observer)!:call(n,path,observer)!;
    if(n===38)assert.equal(call(38,player,path),0);
    cpu.fill(start,0,samples.length);
    assert.equal(calls.length,0);
    assert.equal(events.length,0);
    await advance(0);
    const duration=virtual(player,8)!;
    assert.deepEqual(calls,[[init,observer,0,duration]]);
    assert.equal(interval(duration),10000);
    const created=events[0];
    assert(created.action==='create');
    assert.deepEqual(created.bytes,new Uint8Array(samples));
    virtual(player,3);
    assert.equal(call(38,player,path),0);
    await advance(10000);
    assert.deepEqual(calls.slice(1),[[init,observer,-5,duration]]);
    assert.equal(interval(duration),0);
    assert.deepEqual(events.map(e=>e.action),['create','volume','start','stop','close']);
    cpu.write(start,samples);
    assert.equal(call(38,player,path),0);
    assert.equal(virtual(player,1),0);
    assert.equal((await advance(0)).callbacks,0);
  }
});

test('pending and active clips share the PCM budget and both release it on close',async()=>{
  const created:number[]=[];
  const {call,virtual,name,advance,calls}=await setup(event=>{
    if(event.action==='create')created.push(event.id);
  },wave(3*1024*1024));
  const open=()=>call(19,name(clip),observer)!;
  const first=open(),second=open(),third=open();
  call(36,second);
  const fourth=open();
  await advance(0);
  assert.deepEqual(created,[first,fourth]);
  assert.equal(calls.length,3);
  assert(calls.every(([,user,result])=>user===observer&&result===0));
  assert.equal(virtual(third,3),0);
  assert.equal((await advance(393216000)).callbacks,1);
  assert.deepEqual(calls.at(-1),[complete,observer,0]);
  call(36,first);
  call(42,third,name(clip));
  await advance(0);
  assert.deepEqual(created,[first,fourth,third]);
});
