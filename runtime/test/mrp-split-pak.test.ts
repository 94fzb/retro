// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {MrpFiles} from '../src/core/mrp/files';
import {readMrp} from '../src/core/mrp/package';
import {readSplitPak} from '../src/core/mrp/split-pak';
import {mrpScreen} from '../src/core/mrp/screen';

const ascii = (text: string) => new TextEncoder().encode(text);
const archive = Uint8Array.of(
  0,0,0,3, 11,12,13,
  0,1,0,2, 0,0,0,1,0,0,0,0, 0,0,0,2,0,0,0,1,
  ...ascii('a\nb\n'), 0,0,0,0,0,0,0,1,
);
function entries(bytes = archive) {
  return new Map([
    ['game.ext',ascii('code\0map.pak\0%sres%d.pak\0')],
    ['chk0.xchk',bytes.slice(5)],
    ['chk1.xchk',bytes.slice(0,5)],
    ['res.list',ascii('file1 = chk1.xchk\r\nfile0 = chk0.xchk\r\n')],
  ]);
}
const parse = (files = entries(), dup = '', filename = 'Game.mrp') =>
  readSplitPak(filename, files, new Set([dup]));

function layoutArchive(width: number, height: number) {
  const bytes = new Uint8Array(104), v = new DataView(bytes.buffer);
  v.setUint32(0,64);
  for (const id of [0,1]) {
    const base = 4 + id*32;
    bytes.set([id,2,4,0,255,1],base);
    [width,height,4,7,width-8,height-14].forEach((value,i)=>v.setUint16(base+18+i*2,value,true));
    v.setUint32(72+id*8,32);
    v.setUint32(76+id*8,id*32);
    v.setUint32(96+id*4,id);
  }
  v.setUint16(68,1);
  v.setUint16(70,2);
  bytes.set(ascii('0.f\n1.f\n'),88);
  return bytes;
}

test('two matching root forms give a screen size only after the entire PAK has been validated', () => {
  const pkg = (bytes: Uint8Array) => ({
    files: entries(bytes), packageFilename: 'Game.mrp', width: 0, height: 0, duplicates: new Set<string>()
  });
  for (const [width,height] of [[176,220],[240,320]]) {
    const app = pkg(layoutArchive(width,height));
    assert.deepEqual(mrpScreen(app), {width,height,source:'包内界面布局'});
    assert.deepEqual(mrpScreen({...app,width:320,height:240}), {width:320,height:240,source:'包头'});
    app.duplicates.add('chk0.xchk');
    assert.equal(mrpScreen(app),undefined);
  }
  assert.equal(mrpScreen(pkg(layoutArchive(170,210))),undefined);
  for (const offset of [4,6,18,40,54,62,88,92,103]) {
    const bytes = layoutArchive(176,220);
    bytes[offset] ^= 1;
    assert.equal(mrpScreen(pkg(bytes)),undefined,'changed byte '+offset);
  }
  const conflict = layoutArchive(176,220);
  conflict.set(layoutArchive(240,320).subarray(36,68),36);
  assert.equal(mrpScreen(pkg(conflict)),undefined);
});

test('header filename is separate from the display title and resource order follows res.list', async () => {
  const bytes = new Uint8Array(240);
  const view = new DataView(bytes.buffer);
  bytes.set(ascii('MRPG'));
  view.setUint32(4,232,true);
  view.setUint32(8,240,true);
  view.setUint32(12,240,true);
  bytes.set(ascii('Game.mrp'),16);
  bytes.set(ascii('Demo'),28);
  const pkg = await readMrp(bytes);
  assert.equal(pkg.name,'Demo');
  assert.equal(pkg.packageFilename,'Game.mrp');
  assert.deepEqual(readSplitPak(pkg.packageFilename,entries(),pkg.duplicates),
    {folder:'Game',name:'map.pak',bytes:archive});
  assert.ok(parse(entries(),'start.mr'));
});

test('reject incomplete, ambiguous or out of order resources and unsafe names', () => {
  const missing = entries();
  missing.delete('chk0.xchk');
  assert.equal(parse(missing),undefined);
  for (const key of ['res.list','chk0.xchk','chk1.xchk']) assert.equal(parse(entries(),key),undefined);
  for (const name of ['../a.mrp','game/one.mrp','a.mrp\0','a.jar']) assert.equal(parse(entries(),'',name),undefined);
  for (const ext of ['a/b.pak\0','one.pak\0two.pak\0','bad.pak','%s.pak\0','']) {
    assert.equal(parse(entries().set('game.ext',ascii(ext))),undefined);
  }
  assert.equal(parse(entries().set('res.list',ascii('file0 = chk0.xchk\nfile1 = chk1.xchk'))),undefined);
  assert.equal(parse(entries().set('chk2.xchk',ascii('extra'))),undefined);
  for (const [index, value] of [[0,255],[8,2],[10,3],[14,4],[26,0],[27,47],[29,97],[30,0],[38,2]]) {
    const bad = archive.slice();
    bad[index] = value;
    assert.equal(parse(entries(bad)),undefined,'index '+index);
  }
});

test('virtual archive remains read-only, does not use save space and supports sibling saves', async () => {
  const f = new MrpFiles({});
  const before = f.diskSpace;
  assert.equal(f.mountResource(parse()!),true);
  assert.equal(f.info('GAME'),2);
  assert.deepEqual(f.list('game'),['map.pak']);
  assert.equal(f.info('other/map.pak'),8);
  assert.equal(f.info('game/other.pak'),8);
  assert.equal(f.length('game/MAP.pak'),archive.length);
  assert.deepEqual(f.diskSpace,before);
  assert.deepEqual(f.data.directories,[]);
  assert.ok(await f.open('unrelated',2|8));
  assert.deepEqual(f.data.directories,[]);
  assert.equal(f.changeDirectory('gAme'),0);
  const id = await f.open('MAP.pak',1);
  assert.deepEqual(f.read(id,100),archive);
  assert.equal(await f.write(id,ascii('bad')),-1);
  f.close(id);
  assert.equal(await f.open('map.pak',2|16),0);
  assert.equal(await f.remove('MAP.pak'),-1);
  assert.equal(await f.rename('map.pak','x'),-1);
  assert.equal(await f.remove('/Game',true),-1);
  assert.throws(()=>f.info('../map.pak'),/越界/);
  const out = await f.open('save',2|8);
  assert.equal(await f.write(out,Uint8Array.of(5)),1);
  const saved = new MrpFiles(f.data);
  assert.deepEqual(saved.data.directories,['Game']);
  assert.deepEqual(saved.list('GAME'),['save']);
  assert.equal(saved.mountResource(parse()!),true);
  assert.deepEqual(saved.data.files['Game/save'],[5]);
});

test('existing and ambiguous paths prevent a derived mount, including failed saves', async () => {
  for (const [directories,files] of [
    [[],{game:[7]}], [['GAME','Game'],{}], [['game','game/map.pak'],{}],
    [['GAME'],{'GAME/Map.PAK':[4,2]}],
  ] as const) {
    const f = new MrpFiles({version:1,directories,files});
    assert.equal(f.mountResource(parse()!),false);
    assert.equal(f.mounted.size,0);
    assert.equal(JSON.stringify(f.data.files),JSON.stringify(files));
  }
  const f = new MrpFiles({},()=>{throw Error('disk');});
  f.mount('Game/map.pak',Uint8Array.of(8));
  assert.equal(f.mountResource(parse()!),false);
  assert.equal(f.length('Game/map.pak'),1);
  const empty = new MrpFiles({},()=>{throw Error('disk');});
  assert.ok(empty.mountResource(parse()!));
  assert.equal(await empty.open('game/save',2|8),0);
  assert.deepEqual(empty.data.directories,[]);
  assert.deepEqual(empty.list('Game'),['map.pak']);
});
