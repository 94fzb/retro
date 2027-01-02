// Run with node --import tsx tools/check-s60-ucplayer.ts path/to/ucplayer-220.sis
// Offline, private C: and E: only. No online recommendations or media playback.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {SymbianKey,KeyChange} from '../src/core/symbian/input';
import {SettingDisplay} from '../src/core/symbian/setting-display';

assert(process.argv[2],'Supply a local UCPlayer 2.2.0 SIS');
const bytes=await readFile(process.argv[2]);
assert.equal(createHash('sha256').update(bytes).digest('hex'),'ea4836593c4a646a67e037fc4df9d7cacf750e573715b2587c17c0339c306a2b');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0xa6965ed6);
assert.equal(pkg.version,'2.2.0');
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,pkg.uid);saved=JSON.stringify(snapshot);},
};

async function play(reopen:boolean){
  const actions=new Map<number,KeyChange>();
  function press(tick:number,key:SymbianKey){
    actions.set(tick,{key,down:true});
    actions.set(tick+1,{key,down:false});
  }
  if(!reopen)press(3,'SoftRight'); // Decline "Get recommended video?"
  press(20,'SoftLeft');press(26,'ArrowDown');
  if(reopen){
    press(36,'Enter'); // Open File
    press(46,'ArrowDown');press(56,'Enter'); // private E:
    press(66,'SoftRight');press(76,'SoftRight');
  }else{
    press(36,'ArrowDown');press(48,'Enter'); // Local List [1]
    press(60,'SoftRight');press(72,'SoftRight');
  }
  press(84,'SoftLeft');press(96,'ArrowUp');press(108,'Enter'); // Exit [0]

  // Node has no OffscreenCanvas. Observe the same menu labels the browser
  // renderer receives without changing application code or menu state.
  const labels:string[]=[],draw=SettingDisplay.prototype.draw;
  SettingDisplay.prototype.draw=function(frame,model,icons){
    const current=model.rows[model.selected-(model.window?.first??0)];
    const label=current?.label??model.title;
    if(label!==labels.at(-1))labels.push(label);
    return draw.call(this,frame,model,icons);
  };
  let tick=0,firstFrame=0;
  try{
    const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
      assert(++tick<=130,'UCPlayer failed to exit through its own menu');
      if(!firstFrame&&frame&&frame.rgba.some(v=>v!==255)){
        assert.equal(frame.width,240);assert.equal(frame.height,320);
        firstFrame=tick;
      }
      const action=actions.get(tick);
      return {inputs:action?[action]:[],elapsedUs:50000};
    },bytes);
    assert.equal(report.exitCode,0,report.reason);
    assert.equal(firstFrame,reopen?1:4,'the recommendation prompt must be skipped after restoring settings');
    assert(tick>=108);
    assert.deepEqual(labels,['Video Search','Open File',...(reopen?
      ['手机存储','存储卡','E:\\','存储卡']:['Local List [1]','手机存储']),'Video Search','Exit [0]']);
    assert.equal(report.savedFiles,1);
    return report;
  }finally{SettingDisplay.prototype.draw=draw;}
}

const first=await play(false);
assert(saved);
const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
assert.equal(snapshot.files[0].path.toLowerCase(),'c:\\private\\a6965ed6\\ucplayersetting.ini');
assert(snapshot.files[0].base64.length);
const second=await play(true);
assert.equal(second.restoredFiles,snapshot.files.length);
console.log('PASS',pkg.name,pkg.version,'Local List, exit, UCPlayerSetting.ini restored, Open File, private E:, exit,',
  first.instructions+second.instructions,'instructions');
