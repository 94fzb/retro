// Local Node replay of the supplied reader. These LCD hashes cover menus
// without browser text rasterization. This does not test opening a book.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60} from '../src/core/symbian/process';
import type {KeyChange,SymbianKey} from '../src/core/symbian/input';

assert(process.argv[2],'Supply a local Anyview 1.0.1 SISX');
const bytes=await readFile(process.argv[2]);
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');
assert.equal(hash(bytes),'d77abaf5fc4608acfcf56c301b69965135cdd02ccbedd3056da9377b4e8df4aa');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0xe7de2f34);
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const actions=new Map<number,KeyChange>();
function press(t:number,key:SymbianKey){
  actions.set(t,{key,down:true});actions.set(t+3,{key,down:false});
}
press(21,'Enter');press(51,'SoftRight'); // Recent books and back
press(92,'SoftLeft');press(124,'ArrowDown');press(146,'ArrowDown');
press(172,'Enter');press(203,'ArrowDown'); // Reading preferences, Night mode
press(241,'SoftRight');press(292,'SoftRight'); // Back, exit
const home='c4c2cd5339a0bbbc';
const frames=new Map([
  [2,home],[21,'75bc47a0a3c0bbb1'],[51,home],
  [92,'a3b8c1dd50d81794'],[124,'751d11f98830caf6'],[146,'94abc8a1308927f2'],
  [172,'3af2fd0bcb1aa3ad'],[203,'8a440f822de49489'],[241,home],
]);
async function launch(){
  let tick=0,checked=0;
  const report=await probeS60(pkg,wasm,undefined,undefined,async frame=>{
    if(frames.has(tick)){
      assert(frame&&frame.width===240&&frame.height===320);
      assert.equal(hash(frame.rgba).slice(0,16),frames.get(tick),'LCD at tick '+tick);
      checked++;
    }
    assert(++tick<=330,'guest failed to exit via the softkey');
    const event=actions.get(tick);
    return {inputs:event?[event]:[],elapsedUs:50000};
  },bytes,undefined,{clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
  assert.equal(report.exitCode,0,report.reason);
  assert.equal(checked,frames.size);
  assert(tick>=292);
}
await launch();
await launch();
console.log('PASS',pkg.name,pkg.version,'two cold launches, recent books, settings, move, exit. No book opened.');
