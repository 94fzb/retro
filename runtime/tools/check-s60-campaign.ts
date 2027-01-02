// Opt-in offline replay using a caller-supplied, original BIA3D 1.0.2 SISX.
// The test reads rendered HUD pixels. It does not patch guest code or state.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {SymbianKey,KeyChange} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local BIA3D 1.0.2 SISX');
const bytes=await readFile(process.argv[2]);
assert.equal(createHash('sha256').update(bytes).digest('hex'),'1d1e46ceef5e5e445a991d9534044315fdcfc044936095a955d3c56a04ff279a');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0x200086f4);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const actions=new Map<number,KeyChange>();
function press(step:number,key:SymbianKey,hold=1){
  actions.set(step,{key,down:true});actions.set(step+hold,{key,down:false});
}
press(300,'SoftRight'); // Sound off
for(const step of [365,414,463,504,556])press(step,'Enter');
for(const step of [573,588,603,618,657])press(step,'5');
press(632,'ArrowUp',20);
// Pause, quit mission, confirm. Then exit from the game's own main menu.
function exitGame(){
  press(670,'SoftRight');
  for(const t of [715,786,898,975])press(t,'ArrowUp');
  for(const t of [752,820,938,1000])press(t,'Enter');
}
exitGame();
// Match the bright HUD glyphs only. The waypoint moves left by 3 px while advancing.
function glyphHash(rgba:Uint8Array,left:number,top:number,right:number,bottom:number){
  let text='';
  for(let y=top;y<bottom;y++)for(let x=left;x<right;x++)text+=rgba[(240*y+x)*4]>150?'1':'0';
  return createHash('sha256').update(text).digest('hex').slice(0,16);
}
const ammo={90:'d447dd3123c18891',89:'51c975ec6a65add1',88:'7433e6187e1c6488'};
const distance={21:'8331724a40b67452',17:'c9fff23d7510912a'};
const checkpoints=new Map<number,{rounds:keyof typeof ammo;metres:keyof typeof distance}>([
  [611,{rounds:90,metres:21}],
  [631,{rounds:89,metres:21}],
  [654,{rounds:89,metres:17}],
  [664,{rounds:88,metres:17}],
]);
// A fresh CPU, heap, drives and deserialized snapshot on every launch.
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,pkg.uid);saved=JSON.stringify(snapshot);},
};
async function play(resume:boolean){
  let step=0,checked=0,menu=false;
  const result=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(step===390){
      assert(frame&&frame.width===240&&frame.height===320);
      // Only the restored game offers CONTINUE above CAMPAIGN.
      assert.equal(glyphHash(frame.rgba,79,75,161,89),resume?'2eac43cd4e0e3a27':'aa17f888f5abe6cb');
      menu=true;
    }
    const expected=checkpoints.get(step);
    if(expected){
      assert(frame&&frame.width===240&&frame.height===320);
      assert.equal(glyphHash(frame.rgba,189,307,214,316),ammo[expected.rounds],'ammo at frame '+step);
      if(!resume)assert.equal(glyphHash(frame.rgba,117,136,144,146),distance[expected.metres],'distance at frame '+step);
      checked++;
    }
    assert(++step<=1045,'guest failed to exit through its menu');
    const key=actions.get(step);
    return {inputs:key?[key]:[],elapsedUs:50000};
  },bytes);
  assert.equal(result.exitCode,0,result.reason);
  assert(menu&&step>1000);
  assert.equal(checked,checkpoints.size);
  return result;
}
const result=await play(false);
assert(saved);
const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
const data=snapshot.files.find(f=>f.path.toLowerCase().endsWith('\\data.sav'));
assert(data);
assert.equal(Buffer.from(data.base64,'base64').length,30016);
actions.clear();
press(300,'SoftRight');press(365,'Enter');press(427,'Enter'); // CONTINUE
press(482,'Enter');press(529,'Enter');
checkpoints.clear();
checkpoints.set(500,{rounds:89,metres:21});
checkpoints.set(550,{rounds:88,metres:21});
exitGame();
const replay=await play(true);
assert.equal(replay.restoredFiles,snapshot.files.length);
console.log('PASS',pkg.name,pkg.version,'first mission, 90 → 89 → 88 rounds, 21 m → 17 m, normal exit,',
  replay.restoredFiles,'files restored, CONTINUE, 89 → 88 rounds, normal exit',result.instructions+replay.instructions,'instructions');
