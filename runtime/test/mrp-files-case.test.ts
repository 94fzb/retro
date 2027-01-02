// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MrpFiles,encodeMrpFilename } from '../src/core/mrp/files';

test('MRP keeps strict GBK filename encoding, euro, embedded NUL and extension characters',()=>{
  assert.deepEqual(encodeMrpFilename('A\0中丂€'),Uint8Array.of(65,0,0xd6,0xd0,0x81,0x40,0x80));
  assert.deepEqual(encodeMrpFilename(''),new Uint8Array());
  assert.throws(()=>encodeMrpFilename('📁'),/MRP 文件名无法编码为 GBK/);
});

test('MRP scene lookup preserves original file spelling across reopen and save', async () => {
  const f = new MrpFiles({});
  assert.equal(await f.mkdir('Game'), 0);
  assert.equal(await f.mkdir('GAME'), -1);
  const fd = await f.open('game/uid.scene', 10);
  assert.ok(fd);
  await f.write(fd, Uint8Array.of(12, 34));
  f.close(fd);
  const saved = new MrpFiles(f.data);
  assert.equal(saved.changeDirectory('gAmE'), 0);
  assert.equal(saved.info('UID.scene'), 1);
  const input = await saved.open('UID.scene', 1);
  assert.deepEqual(saved.read(input, 2), Uint8Array.of(12, 34));
  assert.equal(await saved.remove('uid.SCENE'), -1);
  saved.close(input);
  assert.deepEqual(saved.list(''), ['uid.scene']);
  assert.equal(saved.length('C:/mythroad/GAME/UID.SCENE'), 2);
  assert.throws(() => saved.info('../UID.scene'), /越界/);
  assert.throws(() => saved.info('g\x11.tmp'), /无效/);
});

test('keep distinct legacy names and refuse ambiguous aliases', async () => {
  const f = new MrpFiles({version:1, directories:[], files:{'A.bin':[1], 'a.bin':[2,3]}});
  assert.equal(f.length('A.bin'), 1);
  assert.equal(f.length('a.bin'), 2);
  await assert.rejects(f.remove('A.BIN'), /不唯一/);
  f.mount('App.mrp', Uint8Array.of(7));
  assert.equal(await f.open('app.MRP', 10), 0);
  assert.equal(await f.remove('APP.mrp'), -1);
});
