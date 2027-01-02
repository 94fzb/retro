// Opt-in offline replay with a local, unmodified SISX. No frames or audio
// are written to disk. The host supplies only keys, time and private saves.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {SymbianKey,KeyChange} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local Sky Force 1.22.0 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'71263de6e77509a3ac2bc905a6011a776061ced259fa79b783d0440de030462b');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0xa020d913);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const actions=new Map<number,KeyChange>();
function press(t:number,key:SymbianKey,hold=3){
  actions.set(t,{key,down:true});actions.set(t+hold,{key,down:false});
}
press(315,'5'); // English
press(361,'5'); // Start game
press(414,'ArrowUp');press(441,'5'); // Easy
press(493,'5'); // Middle ship
press(844,'ArrowLeft',16);
press(875,'ArrowRight',28);
press(933,'SoftLeft',12);press(982,'ArrowLeft',4);press(1018,'5'); // Exit stage
press(1188,'ArrowUp');press(1234,'5',4); // Exit application
const frames=new Map([
  [295,'99aecb391fb91403'], // Language selection
  [351,'c1aa594340673da6'], // Start game selected
  [421,'f1131ff132945b91'], // Easy selected
  [477,'bc5544e9c2208f69'], // Ship selection
  [561,'79fe19e35f1550be'], // Stage 1 briefing
  [841,'3317f0a3551c2f53'], // x=136, 350 points
  [869,'2ebeb5514428ef83'], // x=83, after left
  [911,'a33643e0406b29c7'], // x=175, 425 points after right
  [995,'f48aab4d02fa287b'], // Exit game? Yes
  [1037,'c1aa594340673da6'], // Back to main menu
  [1219,'9562998d834e8e8f'], // Exit selected
]);
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,pkg.uid);saved=JSON.stringify(snapshot);},
};
async function play(){
  let tick=0;
  const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(frames.has(tick)){
      assert(frame&&frame.width===240&&frame.height===320);
      assert.equal(hash(frame.rgba).slice(0,16),frames.get(tick),'LCD at tick '+tick);
      frames.delete(tick);
    }
    assert(++tick<=1320,'guest failed to exit through its menu');
    const event=actions.get(tick);
    return {inputs:event?[event]:[],elapsedUs:50000};
  },bytes,undefined,{clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
  assert.equal(report.exitCode,0,report.reason);
  assert.equal(report.userExitReason,0x100);
  assert.equal(frames.size,0);
  return report;
}
const initial=await play();
assert(saved);
const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
assert.equal(initial.savedFiles,snapshot.files.length);
const prefs=snapshot.files.find(f=>f.path.toLowerCase().endsWith('\\game.cfg'));
assert(prefs);
assert.equal(Buffer.from(prefs.base64,'base64').length,88);
// Restoring the English setting skips the language picker. No key is sent
// until after verifying the actual menu in a new process.
actions.clear();
press(363,'ArrowUp');press(394,'5',4);
frames.set(295,'c1aa594340673da6');
frames.set(379,'9562998d834e8e8f');
const replay=await play();
assert.equal(replay.restoredFiles,snapshot.files.length);
console.log('PASS',pkg.name,pkg.version,'stage 1, left, right, 425 points, menu exit,',
  'restored language, menu exit,',initial.instructions+replay.instructions,'instructions');
