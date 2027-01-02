// Opt-in offline input replay for a caller-supplied original SISX. No audio,
// network, card or vibration. Keep only a private snapshot in memory.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {SymbianKey,KeyChange} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local Tetris 4.24.63 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'82fa3e79c0c6cc47383f23d5cdabb1fe956358d763a63a3b88c670a2fba23bc9');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0x2000d852);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const actions=new Map<number,KeyChange>();
function press(t:number,key:SymbianKey,hold=2){
  actions.set(t,{key,down:true});actions.set(t+hold,{key,down:false});
}
press(130,'Enter');press(460,'Enter'); // English, Play Now
press(640,'Enter');press(665,'SoftLeft'); // Marathon tutorial
press(711,'ArrowLeft');press(718,'ArrowLeft');press(726,'Enter'); // move twice, rotate
press(734,'ArrowDown',12);press(749,'ArrowDown',13); // soft drop
press(767,'SoftRight');press(814,'ArrowUp');press(824,'Enter'); // Pause, Exit
press(860,'SoftLeft');press(888,'Enter'); // confirm discard of current round
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,pkg.uid);saved=JSON.stringify(snapshot);},
};
async function play(frames:Map<number,string>){
  let tick=0,lcd:string|undefined;
  const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(frame){
      assert.equal(frame.width,240);
      assert.equal(frame.height,320);
      lcd=hash(frame.rgba).slice(0,16);
    }
    assert(++tick<=920,'guest failed to exit');
    if(frames.has(tick)){
      assert.equal(lcd,frames.get(tick),'LCD at tick '+tick);
      frames.delete(tick);
    }
    const event=actions.get(tick);
    return {inputs:event?[event]:[],elapsedUs:50000};
  },bytes,undefined,{vibrate:null,clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
  assert.equal(report.exitCode,0,report.reason);
  assert.equal(frames.size,0);
  return report;
}
const initial=await play(new Map([
  [130,'aae6de886dc50898'], // language selection
  [460,'5c9c60efcd5b2b21'], // menu
  [665,'91d5dc44b9dfdceb'], // tutorial
  [711,'37407db42864e58f'], // first piece
  [718,'a90f977271ee817b'], // left
  [726,'07f76c24afb3e066'], // left again
  [734,'cf3ef6ff446c310c'], // rotated
  [749,'3c7b0d5459b53667'], // 11 points
  [767,'e101c8a67194a259'], // 17 points
  [814,'72a21ce01c0d474b'], // pause
  [824,'fcc3e7ce9c738223'], // exit selected
  [888,'fedffdb3d1e4a927'], // confirm exit
]));
assert(saved);
const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
assert.equal(initial.savedFiles,snapshot.files.length);
assert(snapshot.files.some(f=>f.path.toLowerCase().endsWith('\\app.bin')));
// The game explicitly discards the unfinished round. The saved language
// should skip the chooser and return directly to the English main menu.
actions.clear();
press(310,'ArrowUp');press(339,'ArrowUp');press(352,'Enter');press(412,'Enter');
const replay=await play(new Map([
  [310,'19f204673c002eeb'], // main menu before the first input
  [352,'c343e6fd9dd56aed'], // exit selected
  [412,'730ecff34e9686f9'], // exit confirmation
]));
assert.equal(replay.restoredFiles,snapshot.files.length);
console.log('PASS',pkg.name,pkg.version,'Marathon, left twice, rotate, drop, 17 points, pause, exit,',
  'English menu restored, normal exit,',initial.instructions+replay.instructions,'instructions');
