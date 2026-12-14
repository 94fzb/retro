import assert from 'node:assert/strict';
import test,{type TestContext} from 'node:test';
import {NES_ENGINE} from '../src/core/nes/rom';
import {saveBackups} from '../src/platform/save-backup';
import {loadNesData,loadNesState,saveNesData,saveNesState,type NesSaveSlot} from '../src/platform/nes-storage';

const hash='a'.repeat(64),other='b'.repeat(64);
const snapshot=(score:number)=>({engine:NES_ENGINE,state:{score}});

function storage(t:TestContext){
  const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  const values=new Map<string,unknown>();
  let fail=false;
  const db={
    onclose:()=>{},
    transaction(){
      const tx={
        oncomplete:()=>{},onabort:()=>{},error:new Error('quota exceeded'),
        objectStore:()=>({
          get(key:string){
            queueMicrotask(()=>tx.oncomplete());
            return {result:structuredClone(values.get(key))};
          },
          put(data:unknown,key:string){
            queueMicrotask(()=>{
              if(fail){fail=false;tx.onabort();return;}
              values.set(key,structuredClone(data));
              tx.oncomplete();
            });
            return {};
          },
        }),
      };
      return tx;
    },
  };
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{
    open(){
      const request={result:db,onsuccess:()=>{}};
      queueMicrotask(()=>request.onsuccess());
      return request;
    },
  }});
  t.after(()=>{
    db.onclose();
    if(previous)Object.defineProperty(globalThis,'indexedDB',previous);
    else Reflect.deleteProperty(globalThis,'indexedDB');
  });
  return {values,failNextWrite(){fail=true;}};
}

test('slot 1 and old hosts use the same v1 record, with optional timestamp',async t=>{
  const {values}=storage(t);
  const old=saveBackups.nes.create(hash,'demo',snapshot(1));
  await saveNesData('state',hash,old);
  assert.deepEqual(values.get('nes:state:'+hash),old);
  assert.deepEqual(await loadNesState(hash,1),{snapshot:snapshot(1),savedAt:null});
  assert.equal(await loadNesState(hash,2),undefined);
  const {savedAt}=await saveNesState(hash,'demo',snapshot(2));
  assert.ok(savedAt>0);
  assert.deepEqual(await loadNesState(hash),{snapshot:snapshot(2),savedAt});
  assert.deepEqual(saveBackups.nes.read(hash,await loadNesData('state',hash)),snapshot(2));
  assert.equal(values.size,1);
});

test('later reads see queued saves, scoped to ROM and slot, independent of battery',async t=>{
  const {values}=storage(t);
  const writes=[
    saveNesData('battery',hash,{battery:[7]}),
    saveNesState(hash,'demo',snapshot(1),1),
    saveNesState(hash,'demo',snapshot(2),2),
    saveNesState(hash,'demo',snapshot(3),3),
    saveNesState(other,'demo',snapshot(4),2),
    saveNesState(hash,'demo',snapshot(5),2),
  ];
  assert.deepEqual((await loadNesState(hash,2))?.snapshot,snapshot(5));
  await Promise.all(writes);
  assert.deepEqual((await loadNesState(hash,1))?.snapshot,snapshot(1));
  assert.deepEqual((await loadNesState(hash,3))?.snapshot,snapshot(3));
  assert.deepEqual((await loadNesState(other,2))?.snapshot,snapshot(4));
  assert.deepEqual(await loadNesData('battery',hash),{battery:[7]});
  assert.equal(values.size,5);
});

test('invalid slots and failed overwrites preserve the previous save and allow retries',async t=>{
  const {values,failNextWrite}=storage(t);
  await saveNesState(hash,'demo',snapshot(1),2);
  const original=await loadNesState(hash,2);
  failNextWrite();
  await assert.rejects(saveNesState(hash,'demo',snapshot(2),2),/quota/);
  await assert.rejects(saveNesState(hash,'demo',{engine:'old',state:{}},2),/内核/);
  await assert.rejects(loadNesState(hash,0 as NesSaveSlot),/槽位/);
  await assert.rejects(saveNesState(hash,'demo',snapshot(2),4 as NesSaveSlot),/槽位/);
  await assert.rejects(saveNesData('battery',hash,{},2),/槽位/);
  assert.equal(values.size,1);
  assert.deepEqual(await loadNesState(hash,2),original);
  await saveNesState(hash,'demo',snapshot(3),2);
  assert.deepEqual((await loadNesState(hash,2))?.snapshot,snapshot(3));
  await saveNesData('state',hash,saveBackups.nes.create(other,'demo',snapshot(4)),3);
  await assert.rejects(loadNesState(hash,3),/软件版本/);
});
