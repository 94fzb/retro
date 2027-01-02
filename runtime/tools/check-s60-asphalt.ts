// Offline replay. Supply the original SISX. No packaged assets or network.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {KeyChange,SymbianKey} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local Asphalt 2 1.0.1 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'dbaaeaf1ad009d87c54cf91974bca49ddd17f8f0c7e7893957d93477c1298925');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0x20008629);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));

let saved:string|undefined;
const store:DriveStore={
  async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
  async save(sid,data){assert.equal(sid,pkg.uid);saved=JSON.stringify(data);},
};
async function play(race:boolean){
  const inputs=new Map<number,KeyChange>();
  function press(t:number,key:SymbianKey,hold=3){
    inputs.set(t,{key,down:true});inputs.set(t+hold,{key,down:false});
  }
  press(155,'SoftRight'); // No sound
  press(183,'5'); // Title
  // Compare complete RGBA frames from the guest's mapped RGB565 display.
  const screens=new Map([
    [143,'952de88f2d5630c4d289515360c966d6eabacfc26e9f77c06ff1295416e8a0c2'], // Enable sound?
    [183,'e7290155c6fd5aa4d58e880a7a583d79a011a15f2e41c1e97f5d9f39a14320e1'], // Instant Play selected
  ]);
  if(race){
    press(218,'5');press(255,'5'); // Instant Play, skip intro
    press(362,'ArrowRight',8);press(386,'ArrowLeft',8);
    press(410,'SoftLeft');press(437,'ArrowUp'); // Pause, Exit
    press(459,'5');press(488,'5'); // Confirm exit from the running race
    screens.set(235,'2f72f23eb9d853b5e54bc7c77239fd6dfba57692a1d543e2d6a639510a322090'); // Starting grid, lap 1/2
    screens.set(360,'d4623651ede673685cfac35bcecfefbb8dcf6b1267299936f6474eaa99cfc293'); // Before steering
    screens.set(380,'8a7ecd1cc9ebed0e47570171790cb6445841b23b6eea3aa6347758634c6c4c53'); // Turn right
    screens.set(405,'e3f0c7a7e746164dcf2152777f956435882926b055a6e66af2ae5515b2685a06'); // Steer back left
    screens.set(414,'42364894ac1a912e7dc0e3adc24bfb553ac0b71f6dcff035c9250987a129b52a'); // Pause, volume 0/16
    screens.set(440,'1d81089b189a4533a9ee399d12c98deac2a48113735a2213147462af7ef69bbf'); // Exit selected
    screens.set(460,'cea5c2a4503f8f459b753bbbec54d68e02c025ac6933d366f8987bf4ea268933'); // Confirm exit over the race
  }else{
    press(205,'ArrowUp');press(226,'5');press(251,'5');
    screens.set(205,'ce3e64fad70a5e988b8652ed4a81dad6c727c01db42e4d453fa1a3916061c202'); // Exit selected on main menu
    screens.set(226,'30e2699421aa4ed5de3c1c613c48ddd2545bb5162a083fdfb1ba7f4c901416a0'); // Confirm exit over the title
  }
  let tick=0;
  const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
    if(screens.has(tick)){
      assert(frame&&frame.width===240&&frame.height===320,'missing LCD at tick '+tick);
      assert.equal(frame.rgba.byteLength,240*320*4);
      assert.equal(hash(frame.rgba),screens.get(tick),'LCD RGBA at tick '+tick);
      screens.delete(tick);
    }
    assert(++tick<=(race?520:280),'game failed to exit through its menu');
    const event=inputs.get(tick);
    return {inputs:event?[event]:[],elapsedUs:50000};
  },bytes,undefined,{vibrate:null,clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
  assert.equal(report.exitCode,0,report.reason);
  assert.equal(screens.size,0);
  assert(saved);
  const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
  assert.equal(report.savedFiles,snapshot.files.length);
  return {report,files:snapshot.files};
}

const first=await play(true);
const path='c:\\private\\20008629\\retro-stdio\\a2\\user.';
assert.equal(first.files.length,1);
assert.equal(first.files[0].path.toLowerCase(),path+'dat');
const data=Buffer.from(first.files[0].base64,'base64');
assert.equal(data.length,9765);
assert.equal(hash(data),'27335f521e42775f303e7b373c94bc8cbdc5c34377d0ad2bf92ef7c4d1d3b8b2');
// Exiting mid-race persists the profile. A fresh process on the same
// drive must preserve those bytes and produce its own backup on exit.
const second=await play(false);
assert.equal(second.report.restoredFiles,1);
assert.equal(second.files.length,2);
for(const ext of ['dat','bak']){
  const file=second.files.find(f=>f.path.toLowerCase()===path+ext);
  assert(file);
  assert.equal(file.base64,first.files[0].base64);
}
console.log('PASS',pkg.name,pkg.version,'Instant Play, steer right and left, pause, exit,',
  'restore profile, exit and verify user.bak,',first.report.instructions+second.report.instructions,'instructions');
