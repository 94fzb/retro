// Optional offline replay. Only consumes a local, unmodified SISX.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {KeyChange,SymbianKey} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local Prince of Persia HD 1.0.4 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'07e96c96cb04cccd2a4a2c1ea3068c3ccfff2ceedb5e4ec24b8b952c7c0d239f');
const pkg=await readSis(bytes);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const actions=new Map<number,KeyChange>();
function press(t:number,key:SymbianKey,duration=1){
  actions.set(t,{key,down:true});actions.set(t+duration,{key,down:false});
}
press(300,'SoftRight'); // Sound off
for(const t of [355,415,473])press(t,'5'); // Title, New Game, first difficulty
press(589,'5',41); // Hold to skip the opening cutscene
press(704,'ArrowRight',42);
press(780,'5');
press(802,'ArrowRight',62);
press(939,'SoftLeft');
for(const t of [971,998,1024,1051,1077])press(t,'ArrowDown',4);
press(1104,'5',4); // EXIT
press(1148,'SoftLeft',3); // Confirm quit

// Compare actual LCD output. Include the frame after the expensive ledge
// transition and the first platform above the tutorial's jump prompt.
const frames=new Map([
  [383,'0dc286c1a3470474'], // main menu
  [440,'17451fe380877267'], // difficulty
  [555,'69c440699cac0e35'], // chapter 1 loaded
  [698,'ec746913b8a1d821'], // level start
  [755,'dd918a3dc1270b36'], // next wall
  [840,'f221268998489c1a'], // climbing
  [912,'5fe66b1a50d85826'], // standing on the upper platform
  [955,'383463cd31f65fb4'], // pause
  [1098,'3e7d1fb02ce96b11'], // EXIT selected
  [1126,'bc2682b75cfb6312'], // exit confirmation
]);
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,0x2001ef02);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,0x2001ef02);saved=JSON.stringify(snapshot);},
};
async function play(){
  let tick=0;
  const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(frames.has(tick)){
      assert(frame&&frame.width===240&&frame.height===320);
      assert.equal(hash(frame.rgba).slice(0,16),frames.get(tick),'LCD at tick '+tick);
      frames.delete(tick);
    }
    assert(++tick<=1200,'guest failed to exit through its menu');
    const event=actions.get(tick);
    return {inputs:event?[event]:[],elapsedUs:50000};
  },bytes,undefined,{clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
  assert.equal(report.exitCode,0,report.reason);
  assert.equal(frames.size,0);
  return report;
}
const initial=await play();
assert(saved);
const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
const data=snapshot.files.find(f=>f.path.toLowerCase().endsWith('\\data.sav'));
assert(data);
assert.equal(Buffer.from(data.base64,'base64').length,1291);
// CONTINUE opens the chapter directly, with no difficulty prompt. The
// checkpoint is the beginning of this chapter, not the ledge at exit.
actions.delete(473);
actions.delete(474);
frames.set(383,'a931696a16c2d257'); // CONTINUE selected
frames.set(440,'20bef24ca4b280ec'); // chapter 1
frames.set(698,'de10bb03092cc07a'); // level start
frames.set(755,'f5ce3faf11ba2f06'); // next wall
frames.set(840,'cfd68a99e49f0d82'); // climbing
frames.set(912,'5d72b09a111904fd'); // back on the platform
const replay=await play();
assert.equal(replay.restoredFiles,snapshot.files.length);
console.log('PASS',pkg.name,pkg.version,'chapter 1, move, jump, climb, normal exit,',
  'restored CONTINUE, repeat climb and exit.',initial.instructions+replay.instructions,'instructions');
