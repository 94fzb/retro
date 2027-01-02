// Local offline replay. No host card or existing guest saves are accessed.
// node --import tsx tools/check-s60-qqreader.ts path/to/qqreader-120.sis
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {readSis} from '../src/core/symbian/sis';
import {probeS60,type DriveStore} from '../src/core/symbian/process';
import type {KeyChange,SymbianKey} from '../src/core/symbian/input';
import {BitmapText} from '../src/core/symbian/bitmap-text';

assert(process.argv[2],'Supply a local QQ Reader 1.2.0 SIS');
const bytes=await readFile(process.argv[2]);
assert.equal(createHash('sha256').update(bytes).digest('hex'),'69ea901b7ed6dd540c1d379d120a11a3eb6a459fbf7197fef96058d627155cda');
const pkg=await readSis(bytes);
assert.equal(pkg.uid,0x200322aa);
assert.equal(pkg.version,'1.2.0');
const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
const path='E:\\Day.txt',sentence='清晨，窗外有一只小鸟落在树梢上。太阳照亮了远处的山坡，这条山路一直通向海边。';
const data=new TextEncoder().encode('\ufeff'+Array.from({length:160},(_,i)=>(i+1)+' '+sentence).join('\r\n'));
let saved:string|undefined;

async function readBook(reopen:boolean){
  const offsets:number[]=[];
  const store:DriveStore={
    card:{
      capacity:1<<27,free:1<<26,entries:[{path,size:data.length,readOnly:false,directory:false}],
      read(file,offset,length){
        assert.equal(file,path);
        offsets.push(offset);
        return data.slice(offset,offset+length);
      },
      async commit(changes){
        assert.deepEqual(changes.removed,[]);
        assert.deepEqual(changes.files,[]);
      },
    },
    async load(sid){assert.equal(sid,pkg.uid);return saved?JSON.parse(saved):undefined;},
    async save(sid,snapshot){
      assert.equal(sid,pkg.uid);
      assert(snapshot.files.some(f=>f.path.endsWith('BookList.conf.tdb')));
      assert(snapshot.files.every(f=>!f.path.startsWith('E:')));
      saved=JSON.stringify(snapshot);
    },
  };
  const actions=new Map<number,KeyChange>();
  function press(at:number,key:SymbianKey){
    actions.set(at,{key,down:true});
    actions.set(at+3,{key,down:false});
  }
  if(!reopen){
    press(61,'SoftLeft'); // Search local storage. Wait for the scan to finish.
    press(121,'Enter');press(141,'ArrowDown');press(161,'ArrowRight');
    press(181,'SoftRight'); // back to the search results
  }else{
    press(121,'Enter');press(161,'ArrowRight');
  }
  press(201,'SoftRight');press(221,'SoftRight');press(241,'SoftLeft'); // shelf, exit, confirm

  // Node lacks browser font rasterization. Observe the actual DrawText
  // arguments from the reader's bitmap graphics context, with no font mock.
  let tick=0;
  const frames=new Map<number,string[]>(),draw=BitmapText.prototype.drawText;
  BitmapText.prototype.drawText=function(text,...args){
    if(!frames.has(tick))frames.set(tick,[]);
    frames.get(tick)!.push(text);
    return draw.call(this,text,...args);
  };
  try{
    const report=await probeS60(pkg,wasm,undefined,store,async()=>{
      assert(++tick<=280,'QQ Reader failed to exit via the confirmation dialog');
      const action=actions.get(tick);
      return {inputs:action?[action]:[],elapsedUs:50000};
    },bytes,undefined,{clock:{wallMs:()=>1798500000000+tick*50,monotonicMs:()=>tick*50}});
    assert.equal(report.exitCode,0,report.reason);
    assert(tick>=241&&offsets.some(offset=>offset>0));
    assert.equal(report.savedFiles,10);
    if(reopen)assert.equal(report.restoredFiles,10);
    const screen=(at:number)=>{
      const frame=frames.get(at);
      assert(frame,'missing LCD draw at '+at);
      return frame;
    };
    if(!reopen){
      assert(screen(60).includes('查找本地图书'));
      assert(screen(120).includes('Day.txt'));
      assert(screen(122).includes('[0.0%]'));
      assert.match(screen(122)[0],/^1 清晨/);
      assert.equal(screen(142)[0],screen(122)[1]); // down scrolls one line
    }
    const page=screen(162);
    assert(page.includes(reopen?'[3.7%]':'[1.9%]'));
    assert.match(page[2],reopen?/^8 清晨/:/^5 清晨/);
    assert(screen(202).includes('我的书架'));
    assert(screen(222).includes('确定要退出QQ阅读？'));
    return {start:screen(122),page};
  }finally{BitmapText.prototype.drawText=draw;}
}

const first=await readBook(false);
assert(saved);
const second=await readBook(true);
assert.deepEqual(second.start.slice(0,10),first.page.slice(0,10));
assert(second.start.includes('[1.9%]'));
console.log('PASS',pkg.name,pkg.version,'scan, Chinese TXT, scroll, 1.9%, normal exit, 10 files restored, same paragraph, 3.7%, normal exit');
