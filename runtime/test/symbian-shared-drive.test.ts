import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {SymbianDrives,type SymbianCard} from '../src/core/symbian/drives';
import {probeS60} from '../src/core/symbian/process';
import {readSis} from '../src/core/symbian/sis';
import {storageProbe,uid} from './fixtures/symbian';

function setup(){
  const entry=(name:string,size:number,directory=false,readOnly=false)=>({
    path:'E:\\'+name,directory,size,readOnly,
  });
  const commits:Parameters<SymbianCard['commit']>[0][]=[],reads:unknown[]=[];
  const card:SymbianCard={
    capacity:256*1024*1024,free:5,
    entries:[entry('Data',0,true),entry('Data\\File',4),entry('private\\hidden',2),
      entry('sys\\bin\\test.exe',2),entry('resource\\system',1),entry('Locked',0,true,true),
      entry('Large',9*1024*1024),entry('Installed',2)],
    read(path,start,length){
      reads.push([path,start,length]);
      return Uint8Array.of(1,2,3,4).slice(start,start+length);
    },
    async commit(delta){commits.push(delta);},
  };
  const drives=new SymbianDrives({uid,name:'App',vendor:'Retro',version:'1',warnings:[],
    files:[{path:'E:/Installed',index:0,operation:1,bytes:Uint8Array.of(55)}]});
  return {drives,card,commits,reads};
}

test('public E: shadows local saves without leaking either volume, private paths or executables',async()=>{
  const {drives,card,commits,reads}=setup();
  drives.write('E:/Data/File',Uint8Array.of(99));
  drives.write('E:/private/'+uid.toString(16)+'/settings',Uint8Array.of(98));
  const previous=drives.snapshot();
  drives.mountCard(card);
  assert.equal(drives.read('E:/Installed')![0],55);
  assert.equal(drives.read('E:/private/hidden'),undefined);
  assert.equal(drives.read('E:/sys/bin/test.exe'),undefined);
  assert.equal(drives.read('E:/resource/system'),undefined);
  assert.equal(drives.read('E:/private/'+uid.toString(16)+'/settings')![0],98);
  assert.equal(drives.stat('E:/data/file').size,4);
  assert.deepEqual(reads,[]);
  assert.deepEqual(drives.read('e:/DATA/file',1,2),Uint8Array.of(2,3));
  assert.deepEqual(reads,[['E:\\Data\\File',1,2]]);
  assert.deepEqual(new Set(drives.snapshot().files),new Set(previous.files));
  await drives.commitCard();
  assert.deepEqual(commits,[]);
  const restored=setup().drives;
  restored.restore(drives.snapshot());
  assert.equal(restored.read('E:/data/file')![0],99);
});

test('staged E: changes respect read-only trees, quotas, original spelling and commit ordering',async()=>{
  const {drives,card,commits}=setup();
  drives.mountCard(card);
  assert.equal(drives.stat('E:/Large').readOnly,true);
  assert.equal(drives.remove('E:/Large'),false);
  assert.throws(()=>drives.write('E:/Locked/new',Uint8Array.of(2)));
  assert.equal(drives.makeDirectory('E:/locked/sub',true),-21);
  assert.equal(drives.removeTree('E:/Locked',[]),-21);
  assert.throws(()=>drives.updateFiles([['E:/Data/File',null],['E:/new',new Uint8Array(10)]]),/空间不足/);
  assert.equal(drives.volume(4).free,5);
  assert.equal(drives.stat('E:/Data/File').size,4);
  drives.write('E:/data/file',new Uint8Array(9));
  assert.deepEqual(drives.volume(4),{capacity:card.capacity,free:0});
  assert.equal(drives.volume(2).free,SymbianDrives.capacity);
  assert.equal(drives.removeTree('E:/Data',[]),0);
  assert.equal(drives.volume(4).free,9);
  assert.equal(drives.makeDirectory('E:/New/Folder',true),0);
  drives.write('E:/New/Folder/file',Uint8Array.of(8));
  assert.equal(commits.length,0);
  assert.deepEqual(drives.snapshot().files,[]);
  await drives.commitCard();
  assert.deepEqual(commits,[{removed:['E:\\Data\\File','E:\\Data'],directories:['E:\\New','E:\\New\\Folder'],
    files:[{path:'E:\\New\\Folder\\file',bytes:Uint8Array.of(8)}]}]);
});

test('ARM RFile writes reach FAT only on clean exit and never enter an application snapshot',async()=>{
  const {card,commits}=setup();
  const wasm=await readFile(new URL('../src/core/mrp/arm.wasm',import.meta.url));
  const store={card,async load(){return undefined;},async save(){assert.fail('unexpected private save');}};
  const run=async(fail:boolean)=>probeS60(await readSis(storageProbe(71,fail,false,'E:\\probe.bin')),wasm,undefined,store);
  assert.match((await run(true)).reason!,/非法内存访问/);
  assert.equal(commits.length,0);
  assert.equal((await run(false)).exitCode,0);
  assert.deepEqual(commits[0].files,[{path:'E:\\probe.bin',bytes:Uint8Array.of(71)}]);
});
