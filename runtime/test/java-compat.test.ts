import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readJar, readArchive, crc32 } from '../src/core/j2me/jar';
import { VM } from '../src/core/j2me/vm';
import { installOptionalApis } from '../src/core/j2me/optional-apis';
import { installNokiaGraphics } from '../src/core/j2me/nokia-graphics';

function archive(entries: [string, string | Buffer][]) {
  const files: Buffer[] = [],
    directory: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text),
      header = Buffer.alloc(30),
      central = Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    central.writeUInt32LE(0x02014b50);
    for (const [pos, value] of [
      [14, crc32(data)],
      [18, data.length],
      [22, data.length],
    ])
      header.writeUInt32LE(value, pos);
    header.writeUInt16LE(name.length, 26);
    header.copy(central, 10, 8, 30);
    central.writeUInt32LE(offset, 42);
    files.push(header, Buffer.from(name), data);
    directory.push(central, Buffer.from(name));
    offset += header.length + name.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(Buffer.concat(directory).length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...directory, end]);
}
const manifest = ['META-INF/MANIFEST.MF', 'MIDlet-1: Test,,Main'];
test('only identical JAR metadata may repeat', async () => {
  const jar = archive([manifest, manifest]);
  assert.equal((await readJar(jar)).midlets[0].entry, 'Main');
  await assert.rejects(readArchive(jar), /重复/);
  await assert.rejects(readJar(archive([manifest, [manifest[0], 'Other']])), /冲突/);
  await assert.rejects(readJar(archive([manifest, ['Main.class', 'a'], ['Main.class', 'a']])), /重复/);
});
test('large Java resource collections retain bounded entry counts', async () => {
  const entries = Array.from({ length: 9045 }, (_, i) => [String(i), '']);
  assert.equal((await readJar(archive([manifest, ...entries]))).files.size, 9046);
  await assert.rejects(readJar(archive([...entries, ...entries])), /条目过多/);
});
test('optional device services do not expose real capabilities', () => {
  const vm = new VM({ properties: {}, files: new Map() });
  vm.nativeClass('java/lang/Object', null);
  installOptionalApis(vm);
  const call = (k: string, s: any, ...args: any[]) => vm.natives.get(k)!.fn(s, args);
  assert.equal(call('com/nokia/mid/ui/VirtualKeyboard.isVisible()Z', null), 0);
  assert.deepEqual(
    call('javax/microedition/io/PushRegistry.listConnections(Z)[Ljava/lang/String;', null, 0).data,
    []
  );
  const uuid = 'javax/bluetooth/UUID',
    a = vm.object(uuid),
    b = vm.object(uuid);
  call(uuid + '.<init>(J)V', a, 0x1101n);
  call(uuid + '.<init>(Ljava/lang/String;Z)V', b, '1101', 1);
  assert.equal(call(uuid + '.equals(Ljava/lang/Object;)Z', a, b), 1);
  assert.equal(a.uuid, '0000110100001000800000805F9B34FB');
});
test('DirectGraphics reads signed RGB565 rows with negative stride', () => {
  const vm = new VM({ properties: {}, files: new Map() });
  vm.images = new Map([
    [
      1,
      {
        width: 1,
        height: 2,
        surface: { getContext: () => ({ getImageData: () => ({ data: [255, 0, 0, 255, 0, 255, 0, 255] }) }) },
      },
    ],
  ]);
  installNokiaGraphics(vm, { arrayRegion: () => {}, draw: () => {}, anchor: () => {} });
  const pixels = vm.array('S', 2);
  vm.natives
    .get('com/nokia/mid/ui/DirectGraphics.getPixels([SIIIIIII)V')!
    .fn({ graphics: { target: 1, tx: 0, ty: 0 } }, [pixels, 1, -1, 0, 0, 1, 2, 565]);
  assert.deepEqual(pixels.data, [2016, -2048]);
});

import { declaredJavaScreen, readJavaScreen } from '../src/core/j2me/jar';
import {resolveHandsetScreen,validateMrpFrame} from '../src/platform/handset/resolution';
import {createRuntimeSettings} from '../src/platform/handset/settings';
import {app} from './mrp-fixture';
test('the plugin and standalone loader use manual, package, then host dimensions in that order',async()=>{
  const settings=createRuntimeSettings();
  const jar=archive([[manifest[0],manifest[1]+'\r\nSEMC-Screen-Size: 176,220']]);
  const options={fallback:'320x240'};
  assert.equal((await resolveHandsetScreen('j2me',jar,settings.getSnapshot(),options)).resolution,'176x220');
  assert.equal((await resolveHandsetScreen('j2me',jar,settings.getSnapshot(),{
    ...options,jad:'MIDlet-Screen-Size: 132x176',
  })).resolution,'132x176');
  settings.update('screen',{resolution:'128x160'});
  assert.equal((await resolveHandsetScreen('j2me',jar,settings.getSnapshot(),options)).resolution,'128x160');
  const mrp=app(176,208);
  assert.equal((await resolveHandsetScreen('mrp',mrp,settings.getSnapshot(),options)).resolution,'128x160');
  settings.update('screen',{resolution:'auto'});
  const declared=await resolveHandsetScreen('mrp',mrp,settings.getSnapshot(),options);
  assert.equal(declared.resolution,'176x208');
  assert.equal(declared.allowResize,false);
  settings.update('screen',{resolution:'240x320'});
  const manual=await resolveHandsetScreen('mrp',mrp,settings.getSnapshot(),options);
  assert.equal(manual.resolution,'240x320');
  assert.equal(manual.allowResize,false);
  settings.update('screen',{resolution:'auto'});
  assert.deepEqual(await resolveHandsetScreen('mrp',mrp,settings.getSnapshot(),options),declared);
  const fallback=await resolveHandsetScreen('mrp',app(),settings.getSnapshot(),options);
  assert.equal(fallback.resolution,'320x240');
  assert.equal(fallback.allowResize,true);
  const pixels={width:128,height:160,rgba:new Uint8ClampedArray(128*160*4)};
  validateMrpFrame(fallback,pixels);
  for(const screen of [manual,declared])assert.throws(()=>validateMrpFrame(screen,pixels),/尺寸/);
  assert.throws(()=>validateMrpFrame(fallback,{...pixels,rgba:pixels.rgba.subarray(1)}),/尺寸/);
  assert.throws(()=>validateMrpFrame(fallback,{width:128,height:128,rgba:new Uint8ClampedArray(128*128*4)}),/尺寸/);
  await assert.rejects(resolveHandsetScreen('mrp',app(),settings.getSnapshot(),{fallback:'1x2'}),/分辨率/);
});
test('Java screen selection respects JAD, folded JAR attributes and bounds', async () => {
  const jar = archive([[manifest[0], manifest[1] + '\r\nSEMC-Screen-Size: 176,\r\n 220']]);
  assert.deepEqual(await readJavaScreen(jar), { width: 176, height: 220, key: 'semc-screen-size' });
  assert.equal((await readJavaScreen(jar, 'Nokia-MIDlet-Original-Display-Size: 128,160'))?.width, 128);
  assert.equal((await readJavaScreen(jar, 'SEMC-Screen-Size: 0x0'))?.height, 220);
  for (const value of ['', '176x0', '65535,320', '240x320foo', '999,999'])
    assert.equal(declaredJavaScreen({ 'midlet-screen-size': value }), null);
  assert.equal(declaredJavaScreen({ 'nokia-midlet-target-display-size': '360,640' }), null);
});
test('interned strings have VM-local reentrant monitors', () => {
  const vm = new VM({ properties: {}, files: new Map() });
  const a = { id: 1 },
    b = { id: 2 };
  for (const lock of ['default', '']) {
    assert.ok(vm.acquire(lock, a));
    assert.ok(vm.acquire(lock, a));
    vm.release(lock, a);
    assert.equal(vm.acquire(lock, b), false);
    vm.release(lock, a);
    assert.ok(vm.acquire(lock, b));
    vm.release(lock, b);
  }
});

import { createRuntimeSettings } from '../src/platform/handset/settings';
test('Java starts in automatic mode and explicit overrides survive reopening settings', () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const saved = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => saved.set(key, value),
    },
  });
  try {
    for(const [j2me,mrp,expected] of [
      [{resolution:'176x208'}, {}, '176x208'],
      [{autoResolution:true,resolution:'320x240'}, {autoResolution:false,resolution:'240x320'}, '240x320'],
      [{resolution:'320x240'}, {resolution:'320x240'}, '320x240'],
      [{resolution:'320x240'}, {resolution:'240x400'}, 'auto'],
    ]){
      saved.set('retro-runtime:preferences:v1',JSON.stringify({j2me,mrp}));
      assert.equal(createRuntimeSettings().getSnapshot().screen.resolution,expected);
    }
    saved.clear();
    const settings = createRuntimeSettings();
    assert.equal(settings.getSnapshot().screen.resolution, 'auto');
    settings.update('screen', { resolution: '240x320' });
    assert.equal(createRuntimeSettings().getSnapshot().screen.resolution, '240x320');
    settings.update('screen', { resolution:'auto' });
    assert.equal(createRuntimeSettings().getSnapshot().screen.resolution, 'auto');
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous);
    else Reflect.deleteProperty(globalThis, 'localStorage');
  }
});

test('infer compact displays only from consistent UI assets without a declaration', async () => {
  const png = Buffer.from('89504e470d0a1a0a0000000d4948445200000080000000a0', 'hex');
  const jpeg = Buffer.from('ffd8ffe000040000ffc0000b0800dc00b001011100ffd9', 'hex');
  const pair = archive([['res/back.png', png], ['res/splash.png', png]]);
  assert.equal((await readJavaScreen(pair))?.width, 128);
  assert.equal((await readJavaScreen(pair, 'MIDlet-Screen-Size: 240x320'))?.width, 240);
  assert.equal((await readJavaScreen(archive([['images/menu_bg.jpg', jpeg]])))?.height, 220);
  assert.equal(await readJavaScreen(archive([['res/splash.png', png]])), null);
  assert.equal(await readJavaScreen(archive([['images/menu_bg.jpg', jpeg], ['res/back.png', png]])), null);
  assert.equal(await readJavaScreen(archive([['images/menu_bg.jpg', jpeg.subarray(0, 14)]])), null);
  assert.equal((await readJavaScreen(archive([
    ['images/menu_bg.jpg', jpeg], ['META-INF/MANIFEST.MF', 'SEMC-Screen-Size: 320,240']
  ])))?.width, 320);
});

test('N-Gage QD target in description is weaker than declared screen sizes', async () => {
  const qd = manifest[1] + '\r\nMIDlet-Description: Adventure for ngage QD';
  const jar = archive([[manifest[0],qd]]);
  assert.deepEqual(await readJavaScreen(jar),{width:176,height:208,key:'N-Gage QD 机型推断'});
  assert.equal((await readJavaScreen(jar,'MIDlet-Screen-Size: 240x320'))?.width,240);
  assert.equal((await readJavaScreen(archive([[manifest[0],qd+'\r\nSEMC-Screen-Size: 240,320']])))?.height,320);
});

test('CHAPI invocation can be prepared and a missing handler is catchable on exit', () => {
  const vm = new VM({properties:{}, files:new Map()});
  vm.nativeClass('java/lang/Object', null);
  vm.nativeClass('java/io/IOException');
  installOptionalApis(vm);
  const base = 'javax/microedition/content/';
  const request = vm.object(base+'Invocation');
  const call = (signature:string,...args:any[]) => vm.natives.get(base+'Invocation.'+signature)!.fn(request,args);
  call('<init>()V');
  assert.equal(call('getResponseRequired()Z'),1);
  call('setResponseRequired(Z)V',0);
  assert.equal(call('getResponseRequired()Z'),0);
  for(const field of ['URL','Type','Action']){
    call('set'+field+'(Ljava/lang/String;)V',field);
    assert.equal(call('get'+field+'()Ljava/lang/String;'),field);
  }
  const data=vm.array('B',2);
  call('setData([B)V',data);
  assert.equal(call('getData()[B'),data);
  const invoke=vm.natives.get(base+'Registry.invoke(L'+base+'Invocation;)Z')!;
  assert.throws(()=>invoke.fn(vm.object(base+'Registry'),[request]),
    (e:any)=>e.object?.className===base+'ContentHandlerException');
  assert.equal(call('getStatus()I'),1);
});
