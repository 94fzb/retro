import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VM, JavaThrow } from '../src/core/j2me/vm';
import { installLibrary } from '../src/core/j2me/library';
import { installSax } from '../src/core/j2me/sax';
import { movie } from '../src/core/j2me/video';
import { installM3G } from '../src/core/j2me/m3g';

function runtime() {
  const vm = new VM({ files: new Map(), properties: {}, midlets: [] });
  installLibrary(vm);
  return vm;
}
test('SAX delivers names, attributes, character data and rejects DTDs', () => {
  const vm = runtime();
  installSax(vm);
  const parse = (s: string) =>
    Array.from(
      vm
        .findMethod(
          'javax/xml/parsers/SAXParser',
          'parse',
          '(Ljava/io/InputStream;Lorg/xml/sax/helpers/DefaultHandler;)V'
        )
        .fn({}, [{ pos: 0, data: new TextEncoder().encode(s) }, {}])
    ) as any[];
  const calls = parse('<rss id="3">中&amp;文</rss>');
  assert.deepEqual(
    calls.map((c) => c.name),
    ['startDocument', 'startElement', 'characters', 'endElement', 'endDocument']
  );
  assert.equal(calls[1].args[2], 'rss');
  assert.equal(calls[1].args[3].items[0].Value, '3');
  assert.equal(String.fromCharCode(...calls[2].args[0].data), '中&文');
  assert.throws(() => parse('<!DOCTYPE a><a/>'), JavaThrow);
  assert.throws(() => parse('<rss>'), JavaThrow);
});
test('Inherited interface declarations resolve across levels', () => {
  const vm = runtime();
  for (const [name, parent] of [
    ['Base', ''],
    ['Mid', 'Base'],
    ['Leaf', 'Mid'],
  ]) {
    vm.nativeClass(name, 'java/lang/Object', parent ? [parent] : []);
    vm.classes.get(name).access = 0x200;
  }
  vm.native('Base', 'leave', '(I)V', () => {});
  assert.equal(vm.findMethod('Leaf', 'leave', '(I)V').owner.name, 'Base');
  assert.throws(() => vm.findMethod('Leaf', 'other', '()V'));
});
test('M3G rotates and projects a triangle through the MIDP target', () => {
  const vm = runtime(),
    out: any[] = [];
  vm.width = 240;
  vm.height = 320;
  installM3G(vm, (_, op, args) => out.push([op, args]));
  const invoke = (owner: string, name: string, desc: string, s: any, ...args: any[]) =>
    vm.findMethod('javax/microedition/m3g/' + owner, name, desc).fn(s, args);
  const camera: any = {};
  invoke('Camera', '<init>', '()V', camera);
  invoke('Camera', 'setPerspective', '(FFFF)V', camera, 90, 1, 1, 10);
  const mesh: any = {
    pos: [0, 0, -2],
    opacity: 1,
    vb: { v: { buf: [-1, -1, 0, 1, -1, 0, 0, 1, 0], n: 3 }, bias: [0, 0, 0], scale: 1 },
    apps: [{}],
    strips: [{ first: 0, lengths: [3] }],
  };
  invoke('Mesh', 'setOrientation', '(FFFF)V', mesh, 90, 0, 0, 1);
  invoke(
    'Graphics3D',
    'render',
    '(Ljavax/microedition/m3g/World;)V',
    { target: {} },
    { camera, children: [mesh] }
  );
  assert.equal(out[1][0], 'fillTriangle');
  assert.deepEqual(out[1][1].map(Math.round), [180, 240, 180, 80, 60, 160]);
});
test('MP4 metadata from local movie and track boxes', () => {
  const b = Buffer.alloc(144);
  const box = (pos: number, n: number, name: string) => {
    b.writeUInt32BE(n, pos);
    b.write(name, pos + 4);
  };
  box(0, 144, 'moov');
  box(8, 36, 'mvhd');
  b.writeUInt32BE(1000, 28);
  b.writeUInt32BE(2000, 32);
  box(44, 100, 'trak');
  box(52, 92, 'tkhd');
  b.writeUInt16BE(176, 136);
  b.writeUInt16BE(144, 140);
  assert.deepEqual(movie(b), { width: 176, height: 144, duration: 2 });
  assert.throws(() => movie(b.subarray(0, 90)));
});
