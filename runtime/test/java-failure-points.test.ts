import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VM } from '../src/core/j2me/vm';
import { installLibrary } from '../src/core/j2me/library';
import { parseAudio } from '../src/core/j2me/audio-formats';
import { installFileSystem } from '../src/core/j2me/filesystem';

function runtime() {
  const vm = new VM({ properties: {}, midlets: [], files: new Map() });
  installLibrary(vm);
  return vm;
}

test('AMR-NB logo clips have a duration, reject reserved and truncated frames', () => {
  const parse = (...data: number[]) =>
    parseAudio({ type: 'audio/amr', bytes: Uint8Array.of(35, 33, 65, 77, 82, 10, ...data) });
  assert.equal(parse(0x3c, ...Array(31).fill(0), 0x7c).duration, 0.04);
  assert.throws(() => parse(0x3c, 0));
  assert.throws(() => parse(0x64));
});

test('Hashtable compares guest event identifiers, including collisions, update and removal', () => {
  const vm = runtime(),
    table = { map: new Map() };
  const call = (op: string, k: number, v?: number) => {
    const native = [...vm.natives].find(([name]) => name.startsWith('java/util/Hashtable.' + op + '('))![1];
    const query = native.fn(table, [{ className: 'Identifier', k }, v]);
    let step = query.next();
    while (!step.done) {
      const { name, self, args } = step.value;
      assert.ok(name === 'hashCode' || name === 'equals');
      step = query.next(name === 'hashCode' ? 42 : +(self.k === args[0].k));
    }
    return step.value;
  };
  assert.equal(call('put', 1, 10), null);
  assert.equal(call('put', 2, 20), null);
  assert.equal(call('containsKey', 1), 1);
  assert.equal(call('get', 2), 20);
  assert.equal(call('put', 1, 30), 10);
  assert.equal(call('remove', 1), 30);
  assert.equal(call('get', 1), null);
  assert.equal(call('get', 2), 20);
});

test('javaapp stays under the app volume and rejects encoded traversal', () => {
  const vm = runtime();
  vm.nativeClass('javax/microedition/io/StreamConnection');
  installFileSystem(vm, {}, undefined);
  assert.equal(vm.openFile('file:///javaapp:/images/').path, '/MemoryCard/.javaapp/images');
  assert.throws(() => vm.openFile('file:///javaapp:/%2e%2e/file'));
  assert.throws(() => vm.openFile('file:///javaapp:/a%2fb'));
});

test('ByteArrayInputStream sees in-place updates and preserves slice bounds through reset', () => {
  const vm = runtime();
  const call = (key: string, self: any, ...args: any[]) => vm.natives.get('java/io/' + key)!.fn(self, args);
  const data = vm.array('B', 5);
  for (const sliced of [false, true]) {
    const input = {},
      start = sliced ? 1 : 0;
    data.data.fill(0);
    call(
      sliced ? 'ByteArrayInputStream.<init>([BII)V' : 'ByteArrayInputStream.<init>([B)V',
      input,
      data,
      start,
      2
    );
    data.data[start] = 0x12;
    data.data[start + 1] = 0x34;
    const read = (sig: string, ...args: any[]) => call('InputStream.' + sig, input, ...args);
    assert.equal(call('DataInputStream.readUnsignedShort()I', { stream: input }), 0x1234);
    assert.equal(read('available()I'), sliced ? 0 : 3);
    read('reset()V');
    assert.equal(read('read()I'), 0x12);
    assert.equal(read('skip(J)J', 20n), sliced ? 1n : 4n);
    assert.equal(read('read()I'), -1);
  }
});

test('ByteArrayInputStream bulk read handles overlapping source and destination', () => {
  const vm = runtime(),
    input = {},
    data = vm.array('B', 4);
  data.data.splice(0, 4, 10, 20, 30, 40);
  vm.natives.get('java/io/ByteArrayInputStream.<init>([B)V')!.fn(input, [data]);
  assert.equal(vm.natives.get('java/io/InputStream.read([BII)I')!.fn(input, [data, 1, 3]), 3);
  assert.deepEqual(data.data, [10, 10, 20, 30]);
});

test('Hashtable RMS representation uses guest values and handles self reference', () => {
  const vm = runtime();
  const table = { map: new Map() };
  table.map.set('a', { key: 'a', value: '中文' });
  table.map.set('b', { key: 'b', value: table });
  table.map.set('c', { key: 'c', value: vm.object('java/lang/Object') });
  const iterator = vm.findMethod('java/util/Hashtable', 'toString', '()Ljava/lang/String;').fn(table, []);
  assert.equal(iterator.next().value.name, 'toString');
  assert.equal(iterator.next('guest').value, '{a=中文, b=(this Map), c=guest}');
});

test('uncaught Java task failure ends only its timer and logs the cause', () => {
  const vm = runtime();
  const logs: string[] = [];
  vm.host.log = (line: string) => logs.push(line);
  vm.nativeClass('BrokenTask', 'java/util/TimerTask');
  vm.native('BrokenTask', 'run', '()V', () => vm.raise('java/lang/NullPointerException'));
  const task = vm.object('BrokenTask');
  const timer = { tasks: new Set([Object.assign(task, { due: 0, period: 10 })]) };
  vm.timers.add(timer);
  vm.tick(10);
  assert.equal(vm.timers.has(timer), false);
  assert.equal(timer.tasks.size, 0);
  assert.match(logs.join(''), /NullPointerException/);
  assert.ok(!vm.stopped);
  vm.spawn('BrokenTask', 'run', '()V', task);
  assert.throws(() => vm.tick(20), /NullPointerException/);
});

import { installMIDP } from '../src/core/j2me/midp';

test('offline module count uses complete index markers only when omitted', () => {
  for (const count of [undefined, '7']) {
    const vm = runtime();
    vm.jar.properties.localindexfile = 'index.data';
    if (count) vm.jar.properties.modulecount = count;
    vm.jar.files.set('index.data', new TextEncoder().encode('=module=\r\ntext=module=\n=module=\n'));
    installMIDP(vm);
    assert.equal(vm.jar.properties.modulecount, count ?? '2');
    assert.equal(vm.fileProperties?.['fileconn.dir.music'], 'file:///MemoryCard/');
  }
});

import { inverse } from '../src/core/j2me/m3g';
import { loadScene } from '../src/core/j2me/m3g-loader';

test('M3G camera inversion and Nokia vibration on block placement', () => {
  assert.deepEqual(inverse([1,0,0,10, 0,2,0,4, 0,0,1,3, 0,0,0,1]), [1,0,0,-10, 0,.5,0,-2, 0,0,1,-3, 0,0,0,1]);
  assert.throws(() => inverse(Array(16).fill(0)), /Singular/);
  const vm = runtime();
  installMIDP(vm);
  const vibrate = vm.natives.get('com/nokia/mid/ui/DeviceControl.startVibra(IJ)V')!;
  vibrate.fn(null, [100, 200n]);
  assert.throws(() => vibrate.fn(null, [101, 200n]));
  assert.throws(() => loadScene(vm, new Uint8Array(12), () => []), /M3G/);
});

test('queued Canvas repaint completes its barrier after a command switches screens', () => {
  const vm = runtime();
  installMIDP(vm);
  const old = vm.object('javax/microedition/lcdui/Canvas');
  vm.screen = old;
  vm.repaintRequested = true;
  vm.paint();
  assert.equal(vm.painting, true);
  vm.screen = vm.object('javax/microedition/lcdui/Canvas');
  vm.repaintRequested = true;
  vm.tick(50);
  assert.ok(!vm.eventThread);
  assert.equal(vm.painting, false);
  assert.equal(vm.paintCompleted, 1);
  vm.paint();
  assert.equal(vm.events[0].self, vm.screen);
});

test('MOTO E2 softkeys use device codes only in auto mode', () => {
  for (const profile of ['auto', 'nokia', 'generic']) {
    const vm = runtime();
    vm.jar.properties.term = 'E2';
    installMIDP(vm, { profile });
    vm.screen = vm.object('javax/microedition/lcdui/Canvas');
    for (const key of [-6, -7, 53]) {
      vm.input(key, true);
      vm.input(key, false);
    }
    assert.deepEqual(vm.events.map(e => e.args[0]), profile === 'auto'
      ? [-21, -21, -22, -22, 53, 53] : [-6, -6, -7, -7, 53, 53]);
    assert.equal(vm.keys.size, 0);
  }
});

test('private files are reachable only via their own JSR-75 volume', () => {
  const vm=runtime();
  vm.nativeClass('javax/microedition/io/StreamConnection');
  installFileSystem(vm,{},undefined);
  const call=(s:any,name:string,desc:string,...args:any[])=>vm.findMethod(s.className,name,desc).fn(s,args);
  const root=vm.openFile('file:///MemoryCard/');
  const priv=vm.openFile('file:///javaapp:/');
  const file=vm.openFile('file:///javaapp:/data');
  call(file,'create','()V');
  const out=call(file,'openOutputStream','()Ljava/io/OutputStream;');
  call(out,'write','(I)V',1);call(out,'close','()V');
  const ls=(s:any)=>call(s,'list','(Ljava/lang/String;Z)Ljava/util/Enumeration;','*',1).data;
  assert.deepEqual(ls(root),[]);
  assert.deepEqual(ls(priv),['data']);
  assert.equal(call(root,'directorySize','(Z)J',1),0n);
  assert.equal(call(priv,'directorySize','(Z)J',1),1n);
  assert.throws(()=>vm.openFile('file:///MemoryCard/.javaapp/data'));
  assert.throws(()=>call(root,'setFileConnection','(Ljava/lang/String;)V','.javaapp'));
});

test('private file URL has an enumerable root and reports remaining suite space', () => {
  for (const nokia of [false, true]) {
    const vm = runtime();
    vm.nativeClass('javax/microedition/io/StreamConnection');
    installFileSystem(vm, {}, nokia ? [] : undefined);
    const url = vm.fileProperties!['fileconn.dir.private'];
    const invoke = (name: string, self?: any) =>
      vm.natives.get('javax/microedition/io/file/' + name)!.fn(self, []);
    const roots = invoke('FileSystemRegistry.listRoots()Ljava/util/Enumeration;').data;
    assert.ok(roots.includes(url.slice('file:///'.length)));
    const root = vm.openFile(url, 1);
    assert.equal(root.path, '/MemoryCard/.javaapp');
    assert.equal(invoke('FileConnection.availableSize()J', root), 32n * 1024n * 1024n);
  }
  const vm = runtime();
  vm.host.sharedCard = {};
  vm.nativeClass('javax/microedition/io/StreamConnection');
  installFileSystem(vm, {}, []);
  assert.equal(vm.fileProperties!['fileconn.dir.private'], undefined);
});
