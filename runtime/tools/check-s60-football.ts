// Offline replay with the original Real Football 2009 package. No bundled assets.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {SymbianKey,KeyChange} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local Real Football 2009 1.0.5 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'147ce70ffc18ccf04dcd7111a4490ec610ed4b062928723149265f371ff32a49');
const pkg=await readSis(bytes);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const actions=new Map<number,KeyChange>();
function press(t:number,key:SymbianKey,hold=3){
  actions.set(t,{key,down:true});actions.set(t+hold,{key,down:false});
}
press(225,'Enter');press(240,'ArrowDown');press(252,'Enter'); // English, sound off
press(930,'Enter');press(990,'Enter'); // Title, exhibition
press(1045,'Enter');press(1070,'Enter'); // Germany vs Poland
press(1090,'SoftLeft',4);press(1155,'SoftLeft',4);press(1200,'Enter',4);
press(1490,'SoftRight');press(1550,'SoftRight',10);press(1610,'Enter',6);
press(2245,'SoftLeft',5);press(2265,'5',4);press(2274,'ArrowRight',18);
press(2302,'SoftLeft',20);press(2349,'Enter',12);press(2393,'5',20);press(2420,'ArrowUp',35);
press(2497,'SoftRight',10);press(2555,'SoftLeft',8); // Pause
press(2597,'ArrowUp',4);press(2620,'Enter',4);
press(2642,'ArrowUp',5);press(2666,'Enter',4); // Quit match
press(2712,'ArrowUp',4);press(2738,'Enter',4);
press(2774,'ArrowUp',5);press(2800,'Enter',4); // Exit

const frames=new Map([
  [209,'94a967d110b37a24'], // Language
  [1060,'0c77cc71b3af1fea'], // Teams
  [1200,'919ce0e2de3bac99'], // Start match
  [2245,'1d6a0f8edb6435d3'], // Kickoff
  [2497,'45e4644026dc9dc3'], // Play, clock 00:58
  [2597,'515a2dc776d481fc'], // Pause
  [2642,'5c2122c2151fa83d'], // Confirm quit
  [2712,'8d0afb7508979531'], // Main menu
  [2774,'2ac5c49bffce9cb7'], // Confirm exit
]);
let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,536985185);return saved?JSON.parse(saved):undefined;},
  async save(sid,snapshot){assert.equal(sid,536985185);saved=JSON.stringify(snapshot);},
};
async function play(){
  let tick=0,last:Uint8Array|undefined;
  const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(frame)last=frame.rgba;
    tick++;
    if(frames.has(tick)){
      assert(last);
      assert.equal(hash(last).slice(0,16),frames.get(tick),'LCD at tick '+tick);
      frames.delete(tick);
    }
    assert(tick<=2900,'game failed to exit through its menu');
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
assert.equal(initial.savedFiles,19);
const preferences=snapshot.files.find(f=>f.path.toLowerCase().endsWith('\\rfbsav'));
assert(preferences);
const size=Buffer.from(preferences.base64,'base64').length;
console.log('PASS match and normal exit, settings',size);
assert.equal(size,8822);
// The game asks for language and sound again. Check that the saved drive
// was attached, then reach the main menu and exit a fresh process.
actions.clear();
frames.set(250,'94a967d110b37a24');
frames.set(1050,'1757f4fcd577a462');
press(250,'Enter');press(266,'ArrowDown');press(278,'Enter');press(1000,'Enter');
press(1050,'ArrowUp',4);press(1076,'Enter',4);
press(1112,'ArrowUp',5);press(1138,'Enter',4);
const replay=await play();
assert.equal(replay.restoredFiles,snapshot.files.length);
console.log('PASS',pkg.name,pkg.version,'Germany vs Poland, kickoff, 00:58, pause, quit,',
  replay.restoredFiles,'files restored, main menu, normal exit');
