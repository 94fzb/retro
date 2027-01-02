// Opt-in local regression. Run from runtime with a supplied OggPlay 1.72.1 SIS:
// node --import tsx tools/check-oggplay.ts /path/to/OggPlayS60V3_1_72.sis [test-long.ogg]
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {SymbianDriveSnapshot} from '../src/core/symbian/drives';
import {readSis} from '../src/core/symbian/sis';
import type {SymbianKey} from '../src/core/symbian/input';

const path=process.argv[2];
if(!path)throw Error('请提供 OggPlay 1.72.1 的本机 .sis 文件路径');
const pkg=await readSis(await readFile(path));
assert.equal(pkg.uid,0xf000a661);
assert.equal(pkg.version,'1.72.1');
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const startup=await probeS60(pkg,wasm);
assert.equal(startup.blocked,undefined,startup.reason);
assert.ok(startup.milestones.includes('scheduler'),startup.reason);

// Run in an ephemeral volume without an HTTP bridge, external tracks or
// playback devices. Compare actual pixels after each complete key gesture.
const keys:SymbianKey[]=['ArrowDown','Enter','SoftRight','SoftLeft'];
const stop='OggPlay local input sampling complete';
const frames:Buffer[]=[];
let tick=0,latest:Buffer|undefined;
const report=await probeS60(pkg,wasm,undefined,undefined,async frame=>{
  if(frame?.rgba)latest=Buffer.from(frame.rgba);
  const offset=++tick-30;
  if(offset===keys.length*20+30)throw Error(stop);
  if(offset<0)return {elapsedUs:50000,inputs:[]};
  const index=Math.floor(offset/20),key=keys[index],phase=offset%20;
  if(phase===0&&index<=2&&latest)frames.push(latest);
  return {elapsedUs:50000,inputs:key&&(phase===0||phase===2)?[{key,down:phase===0}]:[]};
});
assert.equal(report.blocked,undefined,report.reason);
assert.equal(report.reason,stop);
assert.equal(frames.length,3);
assert.ok(!frames[0].equals(frames[1]),'方向键后画面未改变');
assert.ok(!frames[1].equals(frames[2]),'确认键后画面未改变');
console.log('OggPlay 启动、方向键和确认键画面变化通过。');

// No direct HandleCommandL calls, guest patches or host filesystem mounts.
// Use two names so the guest must sort the titles with its own TKeyArrayFix.
const audio=process.argv[3]?await readFile(process.argv[3]):undefined;
const titles=['E:\\Test.ogg','E:\\Sounds\\Pulse.ogg'];
const reads=new Set<string>();
let saved:SymbianDriveSnapshot|undefined;
const store:DriveStore={
  async load(){return saved;},
  async save(_,snapshot){saved=snapshot;},
  card:audio?{
    capacity:32<<20,free:(32<<20)-2*audio.length,
    entries:[{path:'E:\\Sounds',directory:true,readOnly:false,size:0},
      ...titles.map(path=>({path,directory:false,readOnly:false,size:audio.length}))],
    read(name,offset,length){
      assert.ok(titles.includes(name));
      reads.add(name);
      return Uint8Array.from(audio.subarray(offset,offset+length));
    },
    async commit(){assert.fail('Unexpected modification of the test card');},
  }:undefined,
};

async function session(actions:(SymbianKey|null)[]){
  const samples:number[]=[],stops:number[]=[];
  let clock=0;
  const result=await probeS60(pkg,wasm,undefined,store,async()=>{
    const offset=++clock-30,phase=offset%8;
    if(offset>actions.length*8+50)throw Error('未能从选项菜单正常退出');
    const key=actions[Math.floor(offset/8)];
    return {elapsedUs:50000,inputs:key&&(phase===0||phase===2)?[{key,down:phase===0}]:[]};
  },undefined,undefined,{audio(command){
    if(command.action==='pcm-stop')stops.push(clock);
    if(command.action==='pcm'&&command.samples.some(x=>Math.abs(x)>.01))samples.push(clock);
  }});
  assert.equal(result.blocked,undefined,result.reason);
  assert.equal(result.exitCode,0,result.reason);
  assert.equal(result.savedFiles,2);
  return {result,samples,stops};
}

const exit:SymbianKey[]=['SoftLeft','ArrowUp','Enter'];
await session([
  'SoftLeft','ArrowRight','ArrowLeft','ArrowDown','Enter','SoftRight','SoftRight', // Settings, Skins, cancel
  'SoftLeft','ArrowDown','ArrowDown','Enter','Enter',...exit, // Find new files, OK, Exit
]);
const db=saved?.files.find(f=>f.path.endsWith('OggPlay.db'));
assert.ok(db);
assert.ok(saved?.files.some(f=>f.path.endsWith('OggPlay.ogi')));
console.log('原生选项菜单、子菜单、扫描、确认及退出通过，已保存曲库和设置。');
if(audio){
  assert.deepEqual(reads,new Set(titles));
  const catalog=Buffer.from(db.base64,'base64').toString('utf16le');
  for(const title of titles)assert.ok(catalog.includes(title));
  reads.clear();
  // Enter the sorted list, play the first title, pause at tick 62 and
  // resume at tick 94. The fixture has audible pulses throughout 16 s.
  const {result,samples,stops}=await session([
    'Enter','Enter',null,null,'Enter',null,null,null,'Enter',null,null,null,null,...exit,
  ]);
  assert.equal(result.restoredFiles,2);
  assert.deepEqual(reads,new Set([titles[1]]),'恢复时应直接播放按标题排序的第一首');
  assert.ok(samples.some(t=>t<62)&&samples.some(t=>t>94));
  assert.ok(stops.includes(62)&&!samples.some(t=>t>=62&&t<94));
  console.log('恢复、选曲、播放、暂停和继续通过，收到 %d 段非零 PCM。',samples.length);
}else{
  assert.equal((await session(exit)).result.restoredFiles,2);
  console.log('空曲库重开通过。未提供合成 Ogg 测试音频，未验证播放。');
}
