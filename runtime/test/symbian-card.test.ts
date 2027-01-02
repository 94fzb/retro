import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {FatFsDisk,FatFsMode} from 'fatfs-wasm';
import {rm303CardBytes} from '../src/core/handset/sd-card';
import {openCardFiles} from '../src/platform/handset/card-files';
import {createCardBrowser} from '../src/platform/handset/card-browser';
import {entries,readCardFile,writeCardFile} from '../src/platform/handset/card-volume';
import {openSymbianCard} from '../src/platform/handset/symbian-card';

// Keep the production FAT image, shared-card block diff, transaction and
// revision checks. Only replace the IndexedDB event surface in Node.
function database(t:TestContext){
  const original=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  const blocks=new Map<number,number|Uint8Array>();
  let active=0;
  function open(name:string){
    assert.equal(name,'retro-handset-sd-RM-303');
    const db={
      close(){active--;},
      transaction(){
        let aborted=false;
        const tx={
          oncomplete(){},onabort(){},abort(){aborted=true;},
          objectStore(store:string){
            return {
              openCursor(){
                const rows=store==='blocks'?[...blocks]:[];
                const cursor:{result:unknown;onsuccess:()=>void}={result:null,onsuccess(){}};
                let i=0;
                function next(){
                  const row=rows[i++];
                  cursor.result=row?{key:row[0],value:row[1],continue:next}:null;
                  cursor.onsuccess();
                }
                queueMicrotask(next);
                return cursor;
              },
              get(key:number){
                const item={result:blocks.get(key),onsuccess(){}};
                queueMicrotask(()=>item.onsuccess());
                return item;
              },
              put(bytes:number|Uint8Array,key:number){
                assert.equal(aborted,false);
                blocks.set(key,bytes);
              },
            };
          },
        };
        queueMicrotask(()=>queueMicrotask(()=>aborted?tx.onabort():tx.oncomplete()));
        return tx;
      },
    };
    const req={result:db,onsuccess(){}};
    queueMicrotask(()=>{active++;req.onsuccess();});
    return req;
  }
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open}});
  t.after(()=>{
    if(original)Object.defineProperty(globalThis,'indexedDB',original);
    else Reflect.deleteProperty(globalThis,'indexedDB');
    assert.equal(active,0);
  });
  return {revision:()=>blocks.get(-1)};
}

async function seed(write:(disk:FatFsDisk)=>void){
  const volume=await openCardFiles();
  try{write(volume.disk);await volume.storage.flush();}
  finally{volume.close();}
}
const data=Uint8Array.of(1,2,3);
const empty={removed:[],directories:[],files:[]};

test('card browser serializes changes, respects refreshed size limits and discards detached file results',async t=>{
  database(t);
  const view=createCardBrowser();
  const events:boolean[]=[];
  const stop=view.subscribe(()=>events.push(view.getSnapshot().busy));
  assert(await view.open(''));
  const create=view.open('',{type:'mkdir',name:'Books'});
  assert.equal(await view.open('',{type:'mkdir',name:'Discarded'}),false);
  assert(await create);
  const file=new File(['one'],'A.pdf');
  assert(await view.open('',{type:'import',file}));
  assert.deepEqual(view.getSnapshot().listing!.entries.map(item=>item.name),['Books','A.pdf']);
  assert.equal(await view.open('',{type:'import',file}),false);
  assert.ok(view.getSnapshot().error);
  const received:File[]=[];
  const save=(next:File)=>received.push(next);
  assert(await view.file('A.pdf',save));
  assert.equal(await received[0].text(),'one');
  assert.equal(view.getSnapshot().error,'');
  await seed(disk=>writeCardFile(disk,'/A.pdf',Uint8Array.of(0,1,2,3),true));
  assert.equal(await view.file('A.pdf',save,{bytes:3,message:'too large'}),false);
  assert.equal(view.getSnapshot().error,'too large');
  const late=view.file('A.pdf',save);
  view.detach();
  assert.equal(await late,false);
  assert.equal(received.length,1);
  assert.equal(view.getSnapshot().listing,undefined);
  assert.deepEqual(events.slice(0,4),[true,false,true,false]);
  stop();
  assert(await view.open('/Books'));
  assert.equal(view.getSnapshot().path,'/Books');
});

test('shared E: enumerates metadata only, uses seek for bounded reads and skips private or unsafe paths',async t=>{
  database(t);
  const bytes=Uint8Array.from({length:150000},(_,i)=>i%233);
  await seed(disk=>{
    for(const name of ['Photos','PRIVATE','Sys','resource','文'.repeat(120),'e\u0301']){
      disk.mkdir('/'+name);
      writeCardFile(disk,'/'+name+'/图.bin',bytes);
    }
    writeCardFile(disk,'/Photos/'+'x'.repeat(250),data);
  });
  const opens=t.mock.method(FatFsDisk.prototype,'open');
  const card=await openSymbianCard();
  try{
    assert.equal(opens.mock.calls.length,0);
    assert.equal(card.capacity,rm303CardBytes);
    assert.ok(card.free>0&&card.free<card.capacity);
    const path='E:\\Photos\\图.bin';
    assert.deepEqual(card.entries,[
      {path:'E:\\Photos',directory:true,size:0,readOnly:false},
      {path,directory:false,size:bytes.length,readOnly:false},
    ]);
    assert.deepEqual(card.read(path,73519,70001),bytes.slice(73519,143520));
    assert.deepEqual(card.read(path,149997,32),bytes.slice(-3));
    assert.deepEqual(card.read(path,bytes.length,20),new Uint8Array());
    assert.equal(opens.mock.calls.length,2);
    assert.throws(()=>card.read(path,-1,2),/范围/);
    assert.throws(()=>card.read(path,0,1.1),/范围/);
    for(const wrong of ['E:\\PRIVATE\\图.bin','C:\\Photos\\图.bin','E:\\Photos','E:\\photos\\图.bin','E:\\Photos\\..\\图.bin'])
      assert.throws(()=>card.read(wrong,0,2),/存储卡/);
  }finally{card.close();card.close();}
  assert.throws(()=>card.read('E:\\x',0,1),/关闭/);
});

test('commit removes nested entries, creates missing parents, truncates an exact original and persists changes',async t=>{
  const {revision}=database(t);
  await seed(disk=>{
    disk.mkdir('/Old');
    writeCardFile(disk,'/Old/gone',data);
    writeCardFile(disk,'/记录.txt',data);
    disk.chmod('/记录.txt',2,2);
  });
  assert.equal(revision(),1);
  const card=await openSymbianCard();
  const large=Uint8Array.from({length:139000},(_,i)=>i%253);
  const path='E:\\Data\\Test\\pictures\\new file.bin';
  try{
    const before=card.free;
    const opens=t.mock.method(FatFsDisk.prototype,'open');
    await card.commit({removed:['E:\\Old\\gone','E:\\Old'],directories:['E:\\Data\\Test'],
      files:[{path:path.replace('Data\\Test','data\\TEST'),bytes:large},{path:'E:\\记录.txt',bytes:data.slice(0,1)}]});
    assert.deepEqual(opens.mock.calls[0].arguments,['/Data/Test/pictures/new file.bin',FatFsMode.CREATE_NEW|FatFsMode.WRITE]);
    assert.ok(card.free<before);
    assert.deepEqual(card.read(path,0,large.length),large);
    assert.deepEqual(card.read('E:\\记录.txt',0,20),data.slice(0,1));
    assert.ok(!card.entries.some(file=>file.path.startsWith('E:\\Old')));
    assert.equal(revision(),2);
    await card.commit(empty);
    assert.equal(revision(),2);
  }finally{card.close();}
  const host=await openCardFiles();
  try{
    assert.deepEqual(readCardFile(host.disk,'/Data/Test/pictures/new file.bin'),large);
    assert.deepEqual(readCardFile(host.disk,'/记录.txt'),data.slice(0,1));
    assert.ok(host.disk.stat('/记录.txt').isHidden);
    assert.deepEqual(entries(host.disk,'').map(n=>n.name).sort(),['Data','记录.txt']);
  }finally{host.close();}
});

test('8.3 aliases, omitted alias parents and noncanonical paths never replace or unlink an original',async t=>{
  const {revision}=database(t);
  await seed(disk=>{
    disk.mkdir('/Long Directory Name');
    writeCardFile(disk,'/Long file name.txt',data);
    assert.deepEqual(readCardFile(disk,'/LONGFI~1.TXT'),data);
    assert.ok(disk.stat('/LONGDI~1').isDirectory);
  });
  const write=(path:string)=>({...empty,files:[{path,bytes:Uint8Array.of(9)}]});
  for(const changes of [
    write('E:\\LONGFI~1.TXT'),write('E:\\LONGDI~1\\bad.txt'),write('E:\\long file name.txt'),
    {...empty,removed:['E:\\LONGFI~1.TXT']},{...empty,directories:['E:\\LONGDI~1\\new']},
    write('E:\\file.'),write('E:\\a\\..\\x'),write('E:\\e\u0301'),write('E:\\'+'文'.repeat(100)),
    write('E:\\Resource\\data'),write('E:\\SYS\\file'),write('E:\\private\\file'),
  ]){
    const card=await openSymbianCard();
    try{
      assert.throws(()=>card.read('E:\\LONGFI~1.TXT',0,1),/路径/);
      await assert.rejects(card.commit(changes),/路径/);
    }finally{card.close();}
  }
  assert.equal(revision(),1);
  const host=await openCardFiles();
  try{
    assert.deepEqual(readCardFile(host.disk,'/Long file name.txt'),data);
    assert.equal(entries(host.disk,'/Long Directory Name').length,0);
  }finally{host.close();}
});

test('read-only files, inherited read-only directories and system files discard the whole batch',async t=>{
  const {revision}=database(t);
  await seed(disk=>{
    disk.mkdir('/Locked');
    writeCardFile(disk,'/Locked/sub',data);
    disk.chmod('/Locked',1,1);
    writeCardFile(disk,'/fixed.dat',data);disk.chmod('/fixed.dat',1,1);
    writeCardFile(disk,'/system.dat',data);disk.chmod('/system.dat',4,4);
    writeCardFile(disk,'/another',data);
  });
  for(const path of ['E:\\Locked\\sub','E:\\Locked\\new','E:\\fixed.dat','E:\\system.dat']){
    const card=await openSymbianCard();
    try{
      assert.ok(card.entries.find(e=>e.path==='E:\\Locked\\sub')?.readOnly);
      assert.deepEqual(card.read('E:\\fixed.dat',1,1),data.slice(1,2));
      await assert.rejects(card.commit({...empty,removed:['E:\\another'],files:[{path,bytes:data}]}),/只读|可写/);
      await assert.rejects(card.commit(empty),/关闭/);
    }finally{card.close();}
  }
  const card=await openSymbianCard();
  try{
    assert.deepEqual(card.read('E:\\another',0,3),data);
    await assert.rejects(card.commit({...empty,removed:['E:\\fixed.dat']}),/只读/);
  }finally{card.close();}
  assert.equal(revision(),1);
});

test('a stale S60 session cannot overwrite changes from another shared-card entry point',async t=>{
  const {revision}=database(t);
  await seed(disk=>writeCardFile(disk,'/shared.txt',data));
  const card=await openSymbianCard();
  const hostValue=Uint8Array.of(9,8,7,6);
  try{
    await seed(disk=>writeCardFile(disk,'/shared.txt',hostValue,true));
    await assert.rejects(card.commit({...empty,files:[{path:'E:\\shared.txt',bytes:data}]}),/另一窗口/);
    assert.equal(revision(),2);
  }finally{card.close();}
  const latest=await openSymbianCard();
  try{assert.deepEqual(latest.read('E:\\shared.txt',0,32),hostValue);}
  finally{latest.close();}
});
