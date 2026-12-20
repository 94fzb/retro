// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHash} from 'node:crypto';
import {manifests, parseManifest, parseSteps, selectSamples, verifySample} from '../tools/mrp-export.js';

test('both MRP export layouts validate sizes when present and always require SHA-256', () => {
  const bytes = Uint8Array.of(1, 2, 3);
  const hash = createHash('sha256').update(bytes).digest('hex');
  for (const [name, count] of manifests) {
    const size = name.includes('v2') ? '' : '  大小: 3';
    const line = (i: number) => '- id: test-' + i + '  分类: 测试  包: test.mrp' + size + '  sha256: ' + hash;
    const text = Array.from({length: count}, (_, i) => line(i)).join('\r\n');
    const rows = parseManifest(text, name);
    assert.equal(rows.length, count);
    assert.equal(rows[0].size, size ? 3 : undefined);
    verifySample(rows[0], bytes);
    assert.throws(() => verifySample(rows[0], Uint8Array.of(1, 2, 4)), /不匹配/);
    assert.throws(() => verifySample({...rows[0], size: 1}, bytes), /不匹配/);
    assert.throws(() => parseManifest(text.replace('test-0', 'test-1'), name), /重复/);
    assert.throws(() => parseManifest(text.replace(hash, 'None'), name), /缺少/);
    assert.throws(() => parseManifest(line(0), name), /不完整/);
    assert.equal(selectSamples(rows, []).length, 1);
    assert.equal(selectSamples(rows, ['test-2'])[0].id, 'test-2');
  }
});

test('selects by ID or unique hash prefix and rejects ambiguity', () => {
  const rows = [{id:'a',sha256:'f'.repeat(64)},{id:'b',sha256:'f'.repeat(8)+'e'.repeat(56)}];
  assert.equal(selectSamples(rows, ['b', 'ffffffffe']).length, 1);
  assert.throws(() => selectSamples(rows, ['ffffffff']), /唯一/);
  assert.throws(() => selectSamples(rows, ['unknown']), /唯一/);
});

test('MRP replay bounds keys, time and number of steps', () => {
  assert.deepEqual(parseSteps('100,0:20,17:60'), [
    {key: undefined, delay: 100}, {key: 0, delay: 20}, {key: 17, delay: 60}
  ]);
  for (const invalid of ['', '-1', '27:10', '1:2:3', '180000,1', '1,'.repeat(256) + '1'])
    assert.throws(() => parseSteps(invalid), /步骤/);
});
