// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE,TRAP_BASE} from '../src/core/mrp/cpu';
import {MrpFiles} from '../src/core/mrp/files';
import {readMrp} from '../src/core/mrp/package';
import {makeSmsPlugin,needsSmsPlugin} from '../src/core/mrp/sms-plugin';
import {MrpVM} from '../src/core/mrp/vm';
import {app} from './mrp-fixture';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const ascii = (s:string) => new TextEncoder().encode(s);
const dependency = ascii('MRPGCMAP\0\0\0\0netpay.mrp\0\0plugins\0smsend.ext\0\0verdload.ext\0');
const pluginPath = 'plugins/netpay.mrp';

// Insert an inert game.ext alongside the fixture's RETURN-only startup script.
function game(big=false) {
  const original = app(240,320,big?2:1), entry = ascii('game.ext\0');
  const extra = entry.length+16;
  const bytes = new Uint8Array(original.length+extra+dependency.length);
  const word = (offset:number,value:number) => new DataView(bytes.buffer).setUint32(offset,value,true);
  bytes.set(original.subarray(0,265));
  word(4,265+extra-8); word(8,bytes.length); word(253,265+extra);
  word(265,entry.length); bytes.set(entry,269);
  word(269+entry.length,original.length+extra); word(273+entry.length,dependency.length);
  bytes.set(original.subarray(265),265+extra);
  bytes.set(dependency,original.length+extra);
  return bytes;
}

async function registerPlugin(vm:MrpVM,ext:Uint8Array) {
  const c=vm.cpu;
  const base=vm.allocate(ext.length);
  c.write(base,ext); c.u32(base,vm.table); c.u32(base+4,0);
  vm.loadingBase=base;
  assert.equal(await vm.invoke(base+8,[1]),0);
  assert.equal(c.u32(base+4),vm.state);
  assert.ok(vm.heap.allocations.get(vm.state)>=20);
  return base;
}

for (const big of [false,true]) {
  const order = big?'BE':'LE';
  test(order+' native SMS returns success locally and reports once after the call',async()=>{
    const effects:unknown[]=[];
    const record=(...args:unknown[])=>{effects.push(args);};
    const vm=await MrpVM.create(await wasm,{http:record,datagram:record,store:record,log:record});
    await vm.load(app(240,320,big?2:1));
    const c=vm.cpu;
    const phone=vm.putString('10000'), message=vm.putString('sample');
    const unicode=vm.allocate(4);
    c.write(unicode,Uint8Array.of(0,65,0,0));
    const events:number[][]=[];
    vm.script.globals.set('dealevent',(...args:number[])=>events.push(args));
    // Tail-call the real API through the guest function table.
    const code=vm.allocate(4);
    c.u32(code,0xe12fff13); // bx r3
    const send=(p:number,q:number,flags:number)=>vm.invoke(code,[p,q,flags,c.u32(vm.table+0xec)]);
    assert.equal(await send(phone,message,0),0);
    assert.equal(await send(phone,unicode,9),0);
    await vm.tick();
    assert.deepEqual(events,[]);
    assert.equal(await send(phone,message,24),0);
    assert.equal(await send(phone,unicode,17),0);
    assert.deepEqual(events,[]);
    await vm.pause(); await vm.tick();
    assert.deepEqual(events,[]);
    await vm.resume(); await vm.tick();
    assert.deepEqual(events,[[9,0,0,0]]);
    await vm.tick(); await vm.tick();
    assert.deepEqual(events,[[9,0,0,0],[9,0,0,0]]);
    const last=RAM_BASE+c.size-1;
    c.write(last,Uint8Array.of(65));
    for(const [p,q,flags] of [[0,message,16],[phone,0,16],[phone,last,17],[last,message,16],
        [phone,0xffffffff,16],[phone,vm.putString(''),16],[phone,message,31],[phone,message,32]]) {
      assert.equal(await send(p,q,flags),-1);
    }
    await vm.tick();
    assert.equal(events.length,2);
    assert.equal(await vm.api(0xf0),-1);
    assert.deepEqual(effects,[]);
    assert.deepEqual(Object.keys(vm.files.data.files),[]);
  });

  test(order+' missing external SMS dependency loads a local MRPG that passes game input through',async()=>{
    const vm=await MrpVM.create(await wasm);
    await vm.load(game(big));
    const fs=vm.files;
    const fd=await fs.open('PLUGINS\\NetPay.mrp',1);
    assert.ok(fd);
    const plugin=await readMrp(fs.read(fd,fs.length(pluginPath))!);
    fs.close(fd);
    assert.equal(plugin.appId,480010);
    assert.equal(plugin.platform,big?2:1);
    assert.deepEqual([...plugin.files.keys()],['smsend.ext']);
    assert.equal(await fs.open(pluginPath,2|16),0);
    assert.equal(await fs.remove(pluginPath),-1);
    assert.deepEqual(fs.data.directories,[]);
    // Run the same registration and event entry points the loader uses.
    const ext=plugin.files.get('smsend.ext')!;
    const base=await registerPlugin(vm,ext);
    for(const code of [6,8,0,4,5])assert.equal(await vm.callback(code),0);
    assert.equal(await vm.callback(1),1);
    const extended=await vm.callback(10);
    assert.ok(extended>=base+8 && extended<base+ext.length);
    assert.equal(await vm.invoke(extended,[]),1);
  });

  test(order+' legacy loader registers the local SMS handler and only answers an empty status query',async()=>{
    const vm=await MrpVM.create(await wasm);
    await vm.load(game(big));
    const plugin=await readMrp(makeSmsPlugin(!big));
    await registerPlugin(vm,plugin.files.get('smsend.ext')!);
    const c=vm.cpu,desc=vm.allocate(56),handler=await vm.callback(10);
    c.fill(desc,0,56);
    c.u32(vm.state+12,desc);
    c.u32(desc,0x7fd854eb);
    c.u32(desc+28,vm.state);
    c.u32(desc+48,handler);
    const calls:number[][]=[];
    // Stand in for the SDK dispatcher, keeping the actual guest calling convention.
    const init=()=>c.call(vm.helper,[vm.state,0,0,0,0,0],id=>{
      assert.equal(id,0);
      assert.equal(c.reg(13)%8,0);
      calls.push(Array.from({length:8},(_,i)=>c.argument(i)));
      return 0;
    });
    assert.equal(await init(),0); // no dispatcher
    c.u32(desc+40,TRAP_BASE);
    for(const offset of [0,28,48]){
      const saved=c.u32(desc+offset);
      c.u32(desc+offset,0);
      assert.equal(await init(),0);
      c.u32(desc+offset,saved);
    }
    assert.deepEqual(calls,[]);
    assert.equal(await init(),0);
    assert.deepEqual(calls,[[1,0x24,10,handler,0,0,0,2]]);
    const query=[0x31,0,0,0,0,0,vm.state,handler];
    assert.equal(await vm.invoke(handler,query),0);
    for(const index of [0,1,2,3,4,5,7]){
      const other=query.slice();
      other[index]++;
      assert.equal(await vm.invoke(handler,other),1);
    }
    assert.equal(await vm.callback(1),1);
    assert.equal(vm.sms.takeResult(),false);
    assert.deepEqual(vm.files.data.files,{});
  });
}

test('script SMS preparation encodes binary data with the MR alphabet and padding',async()=>{
  const vm=await MrpVM.create(await wasm);
  await vm.load(app());
  const encode=(bytes:string)=>vm.script.event('_strCom',[501,bytes]);
  assert.deepEqual(await encode('\x1c\xee\xff'),['Dh/x']);
  assert.deepEqual(await encode('\0'),['aa==']);
  assert.deepEqual(await encode('\xff\xff'),['xxy=']); // indices 63, 63, 60
  await assert.rejects(encode('a'.repeat(65537)),/编码参数无效/);
  await assert.rejects(vm.script.event('_strCom',[599,'']),/未支持/);
});

test('phone.sendSms handles script strings locally and defers nested results',async()=>{
  const vm=await MrpVM.create(await wasm);
  await vm.load(app());
  const send=(...args:unknown[])=>vm.script.call(vm.script.globals.get('phone').get('sendSms'),args,{left:100,depth:0});
  let received=0;
  vm.script.globals.set('dealevent',async(type:number,result:number)=>{
    assert.equal(type,9);assert.equal(result,0);
    if(++received===1)assert.deepEqual(await send('10000','nested',16),[0]);
  });
  assert.deepEqual(await send('', 'test',16),[-1]);
  assert.deepEqual(await send('10000',null,16),[-1]);
  assert.deepEqual(await send('10000','\0',17),[-1]);
  assert.deepEqual(await send('10000','sample','24'),[-1]);
  assert.deepEqual(await send('10000','\0A',9),[0]);
  assert.deepEqual(await send('10000','test',24),[0]);
  await vm.tick(); assert.equal(received,1);
  await vm.tick(); assert.equal(received,2);
  await vm.tick(); assert.equal(received,2);
  for(let i=0;i<64;i++)assert.deepEqual(await send('10000','test',16),[0]);
  assert.deepEqual(await send('10000','test',16),[-1]);
  vm.stop();
  assert.equal(vm.sms.takeResult(),false);
  assert.deepEqual(await send('10000','test',0),[-1]);
});

test('SMS results cannot follow a guest into another package',async()=>{
  const vm=await MrpVM.create(await wasm);
  await vm.load(app(),{stores:{version:1,directories:[],files:{'next.mrp':Array.from(app())}}});
  const old=vm.sms;
  assert.equal(old.script('10000','sample',16),0);
  vm.cpu.u32(vm.table+0x190,vm.putString('next.mrp'));
  vm.cpu.u32(vm.statePointer,3);
  await vm.settleRestart();
  assert.notEqual(vm.sms,old);
  assert.equal(old.takeResult(),false);
  assert.equal(vm.sms.takeResult(),false);
});

test('other downloads, embedded plugins, existing saves and ambiguous folders are untouched',async()=>{
  const files=new Map([['game.ext',dependency]]);
  assert.equal(needsSmsPlugin(files,new Set()),true);
  assert.equal(needsSmsPlugin(files,new Set(['game.ext'])),false);
  for(const name of ['netpay.mrp','PLUGINS/NETPAY.MRP','smsend.ext','smsend.mrp']){
    assert.equal(needsSmsPlugin(new Map(files).set(name,Uint8Array.of(1)),new Set()),false);
  }
  for(const partial of [dependency.slice(0,-1),ascii('MRPGCMAP\0\0\0\0recommend.mrp\0\0plugins\0recommend.ext\0\0verdload.ext\0')]){
    assert.equal(needsSmsPlugin(new Map([['game.ext',partial]]),new Set()),false);
  }
  const vm=await MrpVM.create(await wasm);
  const stores={version:1,directories:['PLUGINS'],files:{'PLUGINS/NetPay.mrp':[1,2,3]}};
  await vm.load(game(),{stores});
  assert.equal(vm.files.length(pluginPath),3);
  assert.equal(vm.files.mounted.has(pluginPath),false);
  assert.deepEqual(vm.files.data.files['PLUGINS/NetPay.mrp'],[1,2,3]);
  const fs=new MrpFiles({version:1,directories:['PLUGINS','Plugins'],files:{}});
  assert.equal(fs.mountSmsPlugin(makeSmsPlugin(true)),false);
});

test('read-only plugin and split resources coexist without entering the save',async()=>{
  const fs=new MrpFiles({});
  const archive={folder:'game',name:'res.pak',bytes:Uint8Array.of(7)};
  assert.ok(fs.mountResource(archive));
  assert.ok(fs.mountSmsPlugin(makeSmsPlugin(true)));
  assert.ok(await fs.open('game/save',2|8));
  assert.deepEqual(fs.data.directories,['game']);
  assert.equal(fs.info('plugins'),2);
  assert.ok(await fs.open('plugins/other',2|8));
  assert.deepEqual(fs.data.directories,['game','plugins']);
  assert.deepEqual(Object.keys(fs.data.files),['game/save','plugins/other']);
  const restored=new MrpFiles(fs.data);
  assert.ok(restored.mountResource(archive));
  assert.ok(restored.mountSmsPlugin(makeSmsPlugin(true)));
  assert.deepEqual(restored.list('plugins'),['netpay.mrp','other']);
});
