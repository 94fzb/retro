import assert from 'node:assert/strict';
import test, {type TestContext} from 'node:test';
import {loadSave,saveData} from '../src/platform/storage';

// Drive open, request and transaction events separately so failures can arrive late.
function fixture(t:TestContext){
  const previous=Object.getOwnPropertyDescriptor(globalThis,'indexedDB');
  const opens:IDBOpenDBRequest[]=[];
  const closed=new Set<IDBOpenDBRequest>();
  const transactions:{tx:IDBTransaction;request:IDBRequest}[]=[];
  const open=(name:string,version:number)=>{
    assert.equal(name,'retro-software');
    assert.equal(version,1);
    const connection={
      close(){closed.add(request);},
      transaction(store:string,mode:string){
        assert.equal(store,'saves');
        const request={} as IDBRequest;
        const tx={objectStore:()=>({
          get(){assert.equal(mode,'readonly');return request;},
          put(){assert.equal(mode,'readwrite');return request;},
        })} as unknown as IDBTransaction;
        transactions.push({tx,request});
        return tx;
      },
    };
    const request={result:connection} as unknown as IDBOpenDBRequest;
    opens.push(request);
    return request;
  };
  Object.defineProperty(globalThis,'indexedDB',{configurable:true,value:{open}});
  t.after(()=>{
    for(const {result} of opens)result.onclose?.(new Event('close'));
    if(previous)Object.defineProperty(globalThis,'indexedDB',previous);
    else Reflect.deleteProperty(globalThis,'indexedDB');
  });
  return {opens,transactions,closed};
}

test('concurrent opens share a failure and the next operation can retry',async t=>{
  const {opens,transactions,closed}=fixture(t);
  const read=loadSave('a'),write=saveData('b',{});
  assert.equal(opens.length,1);
  const denied=new DOMException('denied','SecurityError');
  Object.assign(opens[0],{error:denied});
  opens[0].onerror!(new Event('error'));
  await Promise.all([assert.rejects(read,denied),assert.rejects(write,denied)]);

  const blocked=loadSave('a');
  opens[1].onblocked!(new Event('blocked') as IDBVersionChangeEvent);
  await assert.rejects(blocked,/占用/);
  const retry=loadSave('a');
  opens[2].onsuccess!(new Event('success'));
  opens[1].onsuccess!(new Event('success'));
  assert.ok(closed.has(opens[1]));
  await Promise.resolve();
  transactions[0].tx.oncomplete!(new Event('complete'));
  assert.deepEqual(await retry,{});
});

test('version changes and unexpected closes invalidate only their own connection',async t=>{
  const {opens,transactions,closed}=fixture(t);
  for(let index=0;index<3;index++){
    const write=saveData('test',{});
    const open=opens[index];
    open.onsuccess!(new Event('success'));
    await Promise.resolve();
    transactions[index].tx.oncomplete!(new Event('complete'));
    await write;
    if(index===0){
      open.result.onversionchange!(new Event('versionchange') as IDBVersionChangeEvent);
      assert.ok(closed.has(open));
    }else if(index===1)open.result.onclose!(new Event('close'));
  }
  opens[0].result.onclose!(new Event('close'));
  const read=loadSave('test');
  assert.equal(opens.length,3);
  await Promise.resolve();
  const {tx,request}=transactions[3];
  Object.assign(request,{result:{ok:true}});
  tx.oncomplete!(new Event('complete'));
  assert.deepEqual(await read,{ok:true});
});

test('request errors and aborted transactions reject reads and writes',async t=>{
  const {opens,transactions}=fixture(t);
  const read=loadSave('a'),write=saveData('b',{}),failed=loadSave('c');
  opens[0].onsuccess!(new Event('success'));
  await Promise.resolve();
  const [a,b,c]=transactions;
  Object.assign(a.request,{result:{partial:true}});
  a.request.onsuccess?.(new Event('success'));
  a.tx.onabort!(new Event('abort'));
  const quota=new DOMException('full','QuotaExceededError');
  Object.assign(b.tx,{error:quota});
  b.tx.onabort!(new Event('abort'));
  const error=new Error('read failed');
  Object.assign(c.request,{error});
  c.request.onerror!(new Event('error'));
  await Promise.all([assert.rejects(read,/读取/),assert.rejects(write,quota),assert.rejects(failed,error)]);
});
