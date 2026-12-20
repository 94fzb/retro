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
