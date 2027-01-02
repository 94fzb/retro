// Offline replay of a caller-supplied original Hex-A-Hop package. Use only
// the guest display, keypad and a private in-memory drive snapshot.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {KeyChange,SymbianKey} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local Hex-A-Hop 1.0.0 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'43d3c6d0d79f5517083545f3e76252156532ed225000ee40e975f45d7a5ca8ce');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0xa00007b3);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,pkg.uid);saved=JSON.stringify(snapshot);},
};

// Capture the last visible LCD before each key. The guest uses a rotated
// display, so pressing the physical right arrow moves the cursor upwards.
async function play(sequence:[number,SymbianKey,string][]){
  const inputs=new Map<number,KeyChange>();
  const screens=new Map<number,string>();
  for(const [tick,key,expected] of sequence){
    screens.set(tick,expected);
    inputs.set(tick,{key,down:true});
    inputs.set(tick+3,{key,down:false});
  }
  let tick=0,lcd:string|undefined;
  const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(frame){
      assert.equal(frame.width,240);
      assert.equal(frame.height,320);
      lcd=hash(frame.rgba).slice(0,16);
    }
    assert(++tick<=320,'guest failed to exit');
    if(screens.has(tick)){
      assert.equal(lcd,screens.get(tick),'LCD at tick '+tick);
      screens.delete(tick);
    }
    const event=inputs.get(tick);
    return {inputs:event?[event]:[],elapsedUs:50000};
  },bytes,undefined,{vibrate:null,clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
  assert.equal(report.exitCode,0,report.reason);
  assert.equal(screens.size,0);
  return report;
}
const initial=await play([
  [20,'SoftLeft','00e52f6ba33c974c'], // Start New Game
  [50,'SoftLeft','457853685c9f5ad4'], // controls
  [78,'SoftLeft','1a04c15c12df9490'], // objective
  [103,'3','bd6c258c5a739796'], // first level, on the grey tile
  [120,'2','3a73d8200559bdf3'], // landed on green
  // The guest seeds particles from heap addresses. FBS now maps its pixels
  // in a separate chunk. Both hashes include the remaining tile fragments.
  [137,'2','f5346cf8c0b92b39'], // first tile gone
  [154,'2','52a5dfe5f53d5746'], // second tile gone
  [175,'Clear','7f33374863d05b17'], // across three green tiles
  [193,'ArrowRight','e86d797a91ae563d'], // Paused
  [209,'SoftLeft','ca00f0779c51f8bb'], // Return to Title
  [233,'ArrowRight','b99042b64bb773eb'],
  [252,'SoftLeft','3eb1e4254f50a9a2'], // Quit
  [271,'ArrowRight','f3068222f8d6927f'], // No
  [290,'SoftLeft','dcc0ffade40e78e3'], // Yes
]);
assert(saved);
const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
assert.equal(initial.savedFiles,1);
assert.equal(snapshot.files[0].path.toLowerCase(),'c:\\data\\hexahop\\sdl.ini');
assert.equal(Buffer.from(snapshot.files[0].base64,'base64').length,122);
// Only SDL settings were saved. Returning to the title discarded the level.
const reopened=await play([
  [20,'ArrowRight','00e52f6ba33c974c'],
  [34,'SoftLeft','3eb1e4254f50a9a2'],
  [50,'ArrowRight','f3068222f8d6927f'],
  [64,'SoftLeft','dcc0ffade40e78e3'],
]);
assert.equal(reopened.restoredFiles,1);
assert.equal(reopened.savedFiles,1);
console.log('PASS',pkg.name,pkg.version,'first level, four jumps, pause, quit, reload SDL settings and quit,',
  initial.instructions+reopened.instructions,'instructions');
