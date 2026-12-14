import assert from 'node:assert/strict';
import {test} from 'node:test';
import {defaultKey,keyboardId,keyboardLayout} from '../src/platform/player/keyboard';

test('only valid program digests opt in, scoped to software and profile',()=>{
  const first='a'.repeat(64),second='b'.repeat(64);
  assert.ok(keyboardId('mrp',first));
  assert.equal(keyboardId('mrp',first),keyboardId('mrp',first.toUpperCase()));
  assert.notEqual(keyboardId('mrp',first),keyboardId('mrp',second));
  assert.notEqual(keyboardId('mrp',first),keyboardId('java',first));
  for(const hash of [undefined,'a'.repeat(63),'g'.repeat(64)])assert.equal(keyboardId('java',hash),undefined);
  assert.equal(keyboardId('firmware',first),undefined);
});

test('initial phone and NES bindings match the host defaults',()=>{
  for(const profile of ['java','mrp','nes'] as const){
    for(const {id,key,aliases} of keyboardLayout(profile,null)){
      assert.equal(defaultKey(profile,key),id);
      for(const alias of aliases)assert.equal(defaultKey(profile,alias),id);
    }
  }
});

test('custom layouts support directional, action and numeric keys',()=>{
  const nes=keyboardLayout('nes',JSON.stringify({A:' ',ArrowRight:'D'}));
  assert.equal(nes.find(b=>b.id==='A')?.key,' ');
  assert.equal(nes.find(b=>b.id==='ArrowRight')?.key,'d');
  for(const profile of ['java','mrp'] as const){
    const phone=keyboardLayout(profile,JSON.stringify({5:'W',SoftRight:'r'}));
    assert.equal(phone.find(b=>b.id==='5')?.key,'w');
    assert.deepEqual(phone.find(b=>b.id==='SoftRight')?.aliases,['F2','Backspace']);
  }
});

test('corrupt settings, reserved keys and collisions fall back to defaults',()=>{
  for(const raw of ['null','{','{"Enter":"Tab"}','{"Enter":"Escape"}','{"Enter":"F2"}','{"Enter":"Backspace"}','{"Enter":"Q"}']){
    assert.deepEqual(keyboardLayout('java',raw),keyboardLayout('java',null));
  }
  assert.deepEqual(keyboardLayout('nes','{"A":"X"}'),keyboardLayout('nes',null));
});
