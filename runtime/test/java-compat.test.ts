import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readJar, readArchive, crc32 } from '../src/core/j2me/jar';
import { VM } from '../src/core/j2me/vm';
import { installOptionalApis } from '../src/core/j2me/optional-apis';
import { installNokiaGraphics } from '../src/core/j2me/nokia-graphics';

function archive(entries: string[][]) {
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
