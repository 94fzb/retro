// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createNesSlotController} from '../src/platform/player/nes-slots';
import type {NesSaveSlot} from '../src/platform/nes-storage';

type Info={savedAt:number|null};

test('slot inspection ignores late results and errors, including a return to the original slot',async()=>{
  const slots=createNesSlotController();
  const first=Promise.withResolvers<Info>(),second=Promise.withResolvers<Info>();
  const inspected:NesSaveSlot[]=[];
  let notifications=0;
  const unsubscribe=slots.subscribe(()=>notifications++);
  slots.connect({
    slotInfo(slot){
      inspected.push(slot);
      return [first.promise,second.promise,Promise.resolve({savedAt:null})][inspected.length-1];
    },
    state:async()=>assert.fail('cannot save or load while inspecting a slot'),
  });
  assert.equal(slots.getSnapshot().loading,true);
  assert.equal(slots.getSnapshot().canSelect,true);
  await slots.save();
  await slots.load();
  const next=slots.select(2);
  await slots.select(1);
  const current=slots.getSnapshot();
  assert.equal(current.canLoad,true);
  assert.equal(current.info?.savedAt,null);
  first.resolve({savedAt:10});
  second.reject(Error('old slot'));
  await next;
  await slots.select(4 as NesSaveSlot);
  assert.deepEqual(inspected,[1,2,1]);
  assert.equal(slots.getSnapshot(),current);
  assert.equal(notifications,4);
  unsubscribe();
  slots.connect(null);
  assert.equal(notifications,4);
});

test('empty slots cannot load, pending saves exclude duplicate actions and slot changes',async()=>{
  const slots=createNesSlotController();
  const save=Promise.withResolvers<Info>();
  const calls:unknown[]=[];
  let focused=0;
  const focus=()=>focused++;
  slots.connect({
    slotInfo:async()=>undefined,
    state(saving,slot){
      calls.push([saving,slot]);
      return saving?save.promise:Promise.resolve({savedAt:50});
    },
  });
  await slots.select(2);
  assert.equal(slots.getSnapshot().canSave,true);
  await slots.load(focus);
  const pending=slots.save(focus);
  assert.equal(slots.getSnapshot().pending,'save');
  assert.equal(slots.getSnapshot().canSelect,false);
  assert.equal(slots.getSnapshot().canSave,false);
  await slots.select(3);
  await slots.save(focus);
  await slots.load(focus);
  assert.equal(focused,0);
  save.resolve({savedAt:50});
  await pending;
  assert.equal(slots.getSnapshot().canLoad,true);
  assert.equal(slots.getSnapshot().info?.savedAt,50);
  const restore=slots.load(focus);
  assert.equal(slots.getSnapshot().pending,'load');
  await restore;
  assert.deepEqual(calls,[[true,2],[false,2]]);
  assert.equal(focused,2);
});

test('detaching or replacing the player cancels obsolete callbacks and unlocks the next session',async()=>{
  const slots=createNesSlotController();
  const save=Promise.withResolvers<Info>();
  const detach=slots.connect({slotInfo:async()=>undefined,state:()=>save.promise});
  await slots.select(3);
  const pending=slots.save(()=>assert.fail('obsolete session cannot restore focus'));
  const close=slots.connect({slotInfo:async()=>({savedAt:44}),state:async()=>({savedAt:55})});
  detach();
  save.reject(Error('obsolete save'));
  await pending;
  assert.equal(slots.getSnapshot().slot,1);
  assert.equal(slots.getSnapshot().error,'');
  assert.equal(slots.getSnapshot().info?.savedAt,44);
  assert.equal(slots.getSnapshot().pending,undefined);
  await slots.save();
  assert.equal(slots.getSnapshot().info?.savedAt,55);
  close();
  assert.equal(slots.getSnapshot().canSelect,false);
  assert.equal(slots.getSnapshot().info,undefined);
  slots.connect({});
  assert.equal(slots.getSnapshot().loading,false);
  assert.equal(slots.getSnapshot().canSave,false);
});

test('inspection and overwrite failures permit retries and preserve the last successful timestamp',async()=>{
  const slots=createNesSlotController();
  let attempts=0;
  slots.connect({
    slotInfo(){throw Error('corrupt');},
    async state(){
      if(++attempts===2)throw Error('quota');
      return {savedAt:attempts};
    },
  });
  assert.equal(slots.getSnapshot().error,'corrupt');
  assert.equal(slots.getSnapshot().canLoad,false);
  await slots.save();
  let settled=false;
  await slots.save(()=>{settled=true;});
  assert.equal(settled,true);
  assert.equal(slots.getSnapshot().error,'quota');
  assert.equal(slots.getSnapshot().info?.savedAt,1);
  assert.equal(slots.getSnapshot().canLoad,true);
  await slots.save();
  assert.equal(slots.getSnapshot().error,'');
  assert.equal(slots.getSnapshot().info?.savedAt,3);
});

test('detaching a session during a live export must not trigger a download for the next game',async()=>{
  const slots=createNesSlotController();
  const transfer=Promise.withResolvers<Blob>();
  const detach=slots.connect({
    slotInfo:async()=>undefined,state:async()=>({savedAt:12}),exportNesState:()=>transfer.promise,
  });
  await slots.select(1);
  const pending=slots.exportSave(()=>assert.fail('stale export'));
  assert.equal(slots.getSnapshot().pending,'export');
  detach();
  transfer.resolve(new Blob());
  await pending;
  assert.equal(slots.getSnapshot().pending,undefined);
});
