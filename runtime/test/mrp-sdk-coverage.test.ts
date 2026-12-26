// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {inspectSdk,vmSource} from '../tools/check-mrp-sdk';

test('MRP public function table is distinct from data, reserved and platform command slots', async()=>{
  const {rows,extra,plat,platEx}=inspectSdk(await vmSource());
  assert.equal(rows.length,109);
  assert.equal(new Set(rows.map(f=>f.name)).size,109);
  assert.equal(new Set(rows.map(f=>f.offset)).size,109);
  assert.deepEqual(extra,[]);
  assert.equal(rows.some(f=>[0x108,0x16c,0x224,0x234].includes(f.offset)),false);
  assert.deepEqual(rows.filter(f=>f.status==='未接入').map(f=>f.name),['_mr_load_sms_cfg','_mr_save_sms_cfg']);
  assert.deepEqual(rows.filter(f=>f.status==='固定返回').map(f=>f.name),
    ['mr_call']);
  assert.equal(rows.find(f=>f.name==='mr_sendSms')?.status,'部分接入');
  assert.deepEqual(plat,[1001,1205,1206,1218,1231]);
  assert.deepEqual(platEx,[1001,1002,1012,1013,1014,1015,1201,1204,1207,1305,1307,3001,3002,3010]);
});

test('disappearing and constant-result handlers cannot raise coverage',async()=>{
  const code=await vmSource();
  const {rows}=inspectSdk(code.replace('case 0x9c:return this.fileError;', 'case 0x9c:return 0;')
    .replace('case 0x70:return this.engineMemory.release(p,q);',''));
  assert.equal(rows.find(f=>f.name==='mr_mem_free')?.status,'未接入');
  assert.equal(rows.find(f=>f.name==='mr_ferrno')?.status,'固定返回');
  assert.equal(rows.find(f=>f.name==='mr_printf')?.status,'部分接入');
});
