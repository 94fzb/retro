// Local deterministic replay of the unmodified MicroPool 5.9.0 installer.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {SymbianKey,KeyChange} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local MicroPool 5.9.0 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'98263c76b12ef40e960abe024831d189318cffca4f96818a251e1c985f3e5bc6');
const pkg=await readSis(bytes);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const actions=new Map<number,KeyChange>();
function press(t:number,key:SymbianKey,hold=3){
  actions.set(t,{key,down:true});actions.set(t+hold,{key,down:false});
}
press(28,'Enter',4);
press(75,'ArrowDown',20); // Pull the cue back and release to break
press(105,'Enter',15);press(144,'5',10);
press(185,'SoftRight',4);press(202,'SoftLeft'); // Confirm abort
press(229,'SoftRight'); // Exit from the menu
const frames=new Map([
  [15,'fc7725fcb51ffb79'], // US-8 menu
  [43,'cde9dd11bfe093bf'], // Full rack
  [85,'2f6eb9a67a453679'], // Cue drawn back
  [113,'1c67043f9ac7e2c5'], // Rack separated
  [169,'451d124f0102791a'], // Balls rolling
]);
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,536907770);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,536907770);saved=JSON.stringify(snapshot);},
};
async function play(){
  let tick=0;
  const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(frames.has(tick)){
      assert(frame&&frame.width===240&&frame.height===320);
      assert.equal(hash(frame.rgba).slice(0,16),frames.get(tick),'LCD at tick '+tick);
      frames.delete(tick);
    }
    assert(++tick<=260,'game failed to exit through its menu');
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
assert.equal(initial.savedFiles,1);
const prefs=snapshot.files.find(f=>f.path.toLowerCase().endsWith('\\micropools60_5_09.ini'));
assert(prefs);
const length=Buffer.from(prefs.base64,'base64').length;
assert.equal(length,131);
actions.clear();
frames.set(15,'fc7725fcb51ffb79');
press(28,'SoftRight');
const replay=await play();
assert.equal(replay.restoredFiles,1);
console.log('PASS',pkg.name,pkg.version,'US-8 break, abort and normal exit,',
  'reloaded INI',length,'bytes and exited from menu');
