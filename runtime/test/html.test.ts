import test from 'node:test';
import assert from 'node:assert/strict';
import {archive} from './fixtures/jar';
import {checkHtmlPackageSize,htmlExtension,unpackHtml} from '../src/platform/html/package';
import {htmlBackup,readHtmlBackup,storageLimit,validateHtmlSave} from '../src/platform/html/saves';

const entry='<!DOCTYPE html><title>启动</title>';

test('HTML accepts extensionless files and selects the nearest ZIP entry',async()=>{
  for(const name of ['demo.HTm','demo.HTML?ext=.jar','demo.zip#test'])assert.ok(htmlExtension(name));
  assert.equal(htmlExtension('other?file=.html'),false);
  assert.equal((await unpackHtml(Buffer.from(entry),'opaque')).html,entry);
  const game=await unpackHtml(archive([
    ['game/sub/index.html','ignored'],['game/INDEX.HTML',entry],['game/./assets/app.js','test'],
  ]),'opaque');
  assert.equal(game.entry,'game/INDEX.HTML');
  assert.equal(game.html,entry);
  assert.ok(!game.files.has(game.entry));
  assert.equal(game.files.get('game/assets/app.js')?.type,'text/javascript');
});

test('HTML refuses malformed text, oversized packages and ambiguous or unsafe ZIPs',async()=>{
  for(const text of ['<html-bad>','<html>\0','<html>'+'<'.repeat(250000)]){
    await assert.rejects(unpackHtml(Buffer.from(text),'x.htm'),/HTML/);
  }
  assert.throws(()=>checkHtmlPackageSize(2**32),/过大/);
  await assert.rejects(unpackHtml(Buffer.from(entry),'x.zip?ext=.html'),/ZIP/);
  await assert.rejects(unpackHtml(archive([['help.html',entry]]),'x.zip'),/index.html/);
  for(const path of ['../outside','dir\\..\\path','/abs','C:/abs','./index.html']){
    const file=archive([['index.html',entry],[path,'test']]);
    await assert.rejects(unpackHtml(file,'x.zip'),/路径/);
  }
});

test('HTML v1 backups include only localStorage, with exact hash, string and quota checks',async()=>{
  const hash='a'.repeat(64);
  const localStorage=Object.fromEntries([['score','7'],['__proto__','kept']]);
  const json=await htmlBackup(hash,'demo',{localStorage,sessionStorage:{round:'1'}}).text();
  assert.deepEqual(JSON.parse(json),{format:'retro-html-storage',version:1,sha256:hash,name:'demo',localStorage});
  assert.deepEqual(readHtmlBackup(hash,json),{localStorage,sessionStorage:{}});
  assert.throws(()=>readHtmlBackup('b'.repeat(64),json),/不属于/);
  assert.throws(()=>readHtmlBackup(hash,json.replace('"7"','7')),/无效/);
  assert.throws(()=>validateHtmlSave({localStorage,sessionStorage:{a:'x'.repeat(storageLimit)}}),/过大/);
});
