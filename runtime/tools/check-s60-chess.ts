// Opt-in offline replay for original SISX files. No guest patches, shared
// drive, phone contacts or network. Only the local drive snapshot survives.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import type {KeyChange,SymbianKey} from '../src/core/symbian/input';

assert(process.argv[2],'Supply local Chess and/or Chinese Chess 2.0.1 SISX files');
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const hash=(data:Uint8Array)=>createHash('sha256').update(data).digest('hex');

for(const path of process.argv.slice(2)){
  const bytes=await readFile(path),pkg=await readSis(bytes);
  const chinese=pkg.uid===0x20000447;
  assert.equal(pkg.uid,chinese?0x20000447:0x2000043e);
  assert.equal(hash(bytes),chinese?'7663e48665e7077562942dbd23f573dd43f502ea08df068cfd33d05cb37286a4':
    '6847788d5d4a1785437e4a4a2d0e92239cebfd7024a4d9914ff5a7d9eb079a8e');

  const actions=new Map<number,KeyChange>();
  function press(t:number,key:SymbianKey){
    actions.set(t,{key,down:true});actions.set(t+1,{key,down:false});
  }
  // Check only the board. The lower section contains ticking clocks.
  const afterReply=chinese?'1ee65fef9f36045d':'a3f37d99c27a1e7b';
  const boards=new Map<number,string>(chinese?[
    [89,'ce42a2d67e6727f5'], // initial position
    [105,'0484ca17d83638a7'], // red pawn selected
    [135,'116779544e4f93a0'], // pawn advances
    [255,afterReply], // opponent's cannon captures the horse
  ]:[
    [89,'1333a3f87af3caec'],
    [120,'2961b9b8bd74e66c'], // b2 selected
    [165,'a04d7fee4d050669'], // b2-b3
    [251,afterReply], // e7-e5
  ]);
  let saved:string|undefined;
  const store:DriveStore={
    async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
    async save(sid,snapshot){assert.equal(sid,pkg.uid);saved=JSON.stringify(snapshot);},
  };

  async function play(){
    press(30,'Enter'); // open "My first game" via MEikListBoxObserver
    press(260,'SoftRight'); // back to list
    press(300,'SoftRight'); // app handles EEikCmdExit and saves
    let tick=0,lastBoard:string|undefined;
    const report=await probeS60(pkg,wasm,undefined,store,async frame=>{
      // A yield without a dirty LCD leaves the last pixels on screen.
      // Snapshot before returning to the guest, which reuses the buffer.
      if(frame){
        assert.equal(frame.width,240);
        assert.equal(frame.height,320);
        lastBoard=hash(frame.rgba.subarray(0,176*240*4)).slice(0,16);
      }
      if(boards.has(tick)){
        assert.equal(lastBoard,boards.get(tick),'board at '+tick);
        boards.delete(tick);
      }
      assert(++tick<=320,'guest failed to exit');
      const event=actions.get(tick);
      return {inputs:event?[event]:[],elapsedUs:50000};
    },bytes,undefined,{clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
    assert.equal(report.exitCode,0,report.reason);
    assert.equal(tick,300);
    assert.equal(boards.size,0);
    return report;
  }
  press(10,'Enter'); // one-button notice about offline phone features
  press(90,'ArrowDown');
  if(!chinese)press(105,'ArrowDown');
  press(chinese?105:120,'Enter');
  press(chinese?120:135,'ArrowUp');
  if(!chinese)press(150,'ArrowUp');
  press(chinese?135:165,'Enter');
  const initial=await play();
  assert(saved);
  const snapshot:SymbianDriveSnapshot=JSON.parse(saved);
  assert.equal(initial.savedFiles,snapshot.files.length);
  assert(snapshot.files.some(f=>f.path.endsWith('\\ZmGameServer')));
  assert(snapshot.files.some(f=>/\\[0-9a-f]{16}$/i.test(f.path)));
  // A fresh process should skip the notice and display the saved board.
  actions.clear();
  boards.set(79,afterReply);
  const replay=await play();
  assert.equal(replay.restoredFiles,snapshot.files.length);
  console.log('PASS',pkg.name,pkg.version,'selected, moved, opponent replied, normal exit,',
    replay.restoredFiles,'files restored, matching board, normal exit');
}
