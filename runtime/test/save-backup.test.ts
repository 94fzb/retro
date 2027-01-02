import {test} from 'node:test';
import assert from 'node:assert/strict';
import {sha256Hex} from '../src/core/sha256';
import {NES_ENGINE} from '../src/core/nes/rom';
import {saveBackups,saveKey} from '../src/platform/save-backup';

const hash='ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const metadata={version:1,sha256:hash,name:'演示'};
const rms={...metadata,format:'retro-software-rms',stores:{score:{nextId:2,records:{1:[-128,0,255]}}}};
const mrp={...metadata,format:'retro-software-mrp',data:{version:1,files:{'save/score.dat':[1,255]},directories:['save']}};
const nes={...metadata,format:'retro-nes-state',snapshot:{engine:NES_ENGINE,state:{mapper:0}}};

test('SHA-256 respects the selected byte range and legacy save keys',async()=>{
  const bytes=new TextEncoder().encode('!abc!');
  assert.equal(await sha256Hex(bytes.subarray(1,4)),hash);
  assert.equal(saveKey('j2me',hash),hash);
  assert.equal(saveKey('mrp',hash),'mrp:'+hash);
  assert.equal(saveKey('nes:battery',hash),'nes:battery:'+hash);
  assert.equal(saveKey('nes:state',hash),'nes:state:'+hash);
});

test('read and write the v1 JSON used by the plugin, independent of display name',()=>{
  const json=(value:unknown)=>JSON.parse(JSON.stringify(value));
  assert.deepEqual(saveBackups.j2me.read(hash,{...rms,name:'renamed.jar'}),rms.stores);
  assert.deepEqual(json(saveBackups.mrp.read(hash,mrp)),mrp.data);
  assert.deepEqual(saveBackups.nes.read(hash,nes),nes.snapshot);
  assert.deepEqual(json(saveBackups.j2me.create(hash,'演示',rms.stores)),rms);
  assert.deepEqual(json(saveBackups.mrp.create(hash,'演示',mrp.data)),mrp);
  assert.deepEqual(json(saveBackups.nes.create(hash,'演示',nes.snapshot)),nes);
});

test('Java and MRP JSON files round-trip legacy payloads and reject stale or oversized imports',async()=>{
  for(const [codec,backup,limit,platform] of [
    [saveBackups.j2me,rms,24,'JAR'],[saveBackups.mrp,mrp,80,'MRP'],
  ] as const){
    const payload='stores' in backup?backup.stores:backup.data;
    const blob=codec.blob(hash,backup.name,payload);
    assert.equal(blob.type,'application/json');
    assert.deepEqual(JSON.parse(await blob.text()),backup);
    assert.deepEqual(JSON.parse(JSON.stringify(await codec.readFile(hash,blob))),payload);
    await assert.rejects(codec.readFile('f'.repeat(64),blob),new RegExp('不属于当前 '+platform));
    const huge={size:limit*1024*1024+1,text:()=>assert.fail('read oversized backup')} as unknown as Blob;
    await assert.rejects(codec.readFile(hash,huge),/备份文件过大/);
    const task=new AbortController();
    const reading=codec.readFile(hash,blob,task.signal);
    task.abort();
    await assert.rejects(reading,{name:'AbortError'});
    await assert.rejects(codec.readFile(hash,new Blob(['{'])),SyntaxError);
  }
});

test('reject mismatched software, format, version and missing data before restoration',()=>{
  for(const [platform,backup] of [['j2me',rms],['mrp',mrp],['nes',nes]] as const){
    const {read}=saveBackups[platform];
    assert.throws(()=>read('',{...backup,sha256:''}),/SHA-256/);
    assert.throws(()=>read('1'.repeat(64),backup),/软件版本/);
    assert.throws(()=>read(hash,{...backup,version:2}),/存档版本/);
    assert.throws(()=>read(hash,{...backup,format:'other'}),/平台/);
    assert.throws(()=>read(hash,{...metadata,format:backup.format}),/内容/);
  }
  assert.throws(()=>saveBackups.j2me.read(hash,{...rms,stores:{x:{nextId:1,records:{1:[0]}}}}),/存档/);
  assert.throws(()=>saveBackups.mrp.read(hash,{...mrp,data:{...mrp.data,files:{'../bad':[2]}}}),/路径/);
  assert.throws(()=>saveBackups.nes.read(hash,{...nes,snapshot:{engine:'other',state:{}}}),/内核/);
  assert.throws(()=>saveBackups.nes.read(hash,{...nes,snapshot:{engine:NES_ENGINE,state:null}}),/内容/);
});

test('running software validates before stop and cancels stale imports and exports',async()=>{
  const {transferRunningSave}=await import('../src/platform/software-backup');
  for(const [platform,backup] of [['java',rms],['mrp',mrp]] as const){
    let revision=0,stops=0;
    const host={
      revision:()=>revision,
      stop(){stops++;revision++;queueMicrotask(()=>revision++);},
      async restart(){assert.fail('stale transfer restarted an application');},
    };
    const file=new File([JSON.stringify(backup)],'test.save.json');
    await assert.rejects(transferRunningSave(platform,'f'.repeat(64),'test',host,file),/不属于当前/);
    const reading=transferRunningSave(platform,hash,'test',host,file);
    revision++;
    await reading;
    assert.equal(stops,0);
    const exporting=transferRunningSave(platform,hash,'test',host);
    revision++;
    await exporting;
    // stop() schedules a different launch while pending saves drain.
    await transferRunningSave(platform,hash,'test',host,file);
    assert.equal(stops,1);
  }
});
