import { test } from 'node:test';
import assert from 'node:assert/strict';
import { VM } from '../src/core/j2me/vm';
import { installLibrary } from '../src/core/j2me/library';
import { installMicro3D } from '../src/core/j2me/micro3d';
import { texture, model, actions } from '../src/core/j2me/micro3d-data';

test('Micro3D rejects truncated model, action and texture data', () => {
  for (const parse of [model, actions, texture]) assert.throws(() => parse(Uint8Array.of(77, 66, 5, 0)));
});

test('Micro3D camera basis, scale and depth ordering', () => {
  const vm = new VM({ properties: {}, midlets: [], files: new Map() });
  installLibrary(vm);
  vm.width = vm.height = 12;
  let pixels: Int32Array;
  installMicro3D(vm, (_g, op, [data]) => {
    assert.equal(op, 'drawRGB');
    pixels = data;
  });
  const root = 'com/mascotcapsule/micro3d/v3/';
  function call(o: any, op: string, ...args: any[]) {
    const method = [...vm.natives].find(
      ([key, m]) => key.startsWith(o.className + '.' + op + '(') && m.args.length === args.length
    );
    assert.ok(method, op);
    return method[1].fn(o, args);
  }
  function create(name: string, ...args: any[]) {
    const obj = vm.object(root + name);
    call(obj, '<init>', ...args);
    return obj;
  }
  const v = (...a: number[]) => create('Vector3D', ...a);
  const m = create('AffineTrans');
  call(m, 'lookAt', v(0, 0, -8), v(0, 0, 1), v(0, -1, 0));
  assert.equal(m.fields.get(m.className + '.m00I'), 4096);
  const layout = create('FigureLayout');
  call(layout, 'setAffineTrans', m);
  const g = create('Graphics3D');
  call(g, 'bind', {});
  for (const z of [0, 5]) {
    call(
      g,
      'renderPrimitives',
      null,
      0,
      0,
      layout,
      null,
      0x3000000,
      1,
      { data: [1, 1, z, 1, 8, z, 8, 1, z] },
      null,
      { data: [z ? 0xff00 : 0xff] },
      null
    );
  }
  call(g, 'flush');
  assert.equal(pixels![26] >>> 0, 0xff0000ff);
  assert.equal(pixels![11], 0);
});
