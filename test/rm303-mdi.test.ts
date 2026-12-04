// SPDX-License-Identifier: MIT
import test from 'node:test';
import assert from 'node:assert/strict';
import { createMdi } from '../src/core/rm303/mdi.js';

test('DSP returns the shared block and measurement status together across RX wrap', () => {
  const ram = new DataView(new ArrayBuffer(0x4000));
  const interrupts = [];
  const mdi = createMdi(ram, { raise: id => interrupts.push(id), clear() {} });
  const arm = 0x3800, dsp = 0x3c00;
  const put = (address, words) => words.forEach((word, i) => ram.setUint32(address + 4 * i, word, true));
  const get = address => Array.from({ length: 4 }, (_, i) => ram.getUint32(address + 4 * i, true));
  mdi.start();
  mdi.set(16);
  mdi.clear(32);
  put(arm + 4, [0, 0x01020304, 0x18010000, 0]);
  ram.setUint16(arm, 1, true);
  mdi.set(1);
  assert.equal(mdi.state().phase, 'online');

  // Producer 31, consumer 16: only slot 15 is free. Keep both rings
  // untouched until the ARM releases another slot and rings the doorbell.
  ram.setUint16(dsp, 31, true);
  ram.setUint16(arm + 2, 16, true);
  put(arm + 20, [0xe6007c12, 0x56060600, 0x06000d28, 0x12a0]);
  ram.setUint16(arm, 2, true);
  const before = mdi.state();
  interrupts.length = 0;
  mdi.set(1);
  mdi.set(4);
  assert.deepEqual(mdi.state(), before);
  assert.deepEqual(interrupts, []);
  assert.equal(ram.getUint16(dsp + 2, true), 1);
  assert.equal(ram.getUint16(dsp, true), 31);

  ram.setUint16(arm + 2, 17, true);
  mdi.set(4);
  assert.deepEqual(get(dsp + 4 + 15 * 16), [0, 0, 0x09020004, 0x12a0]);
  assert.deepEqual(get(dsp + 4), [0xe67c0012, 0x06560600, 0x04008a28, 0x100]);
  assert.equal(ram.getUint16(dsp + 2, true), 2);
  assert.equal(ram.getUint16(dsp, true), 1);
  mdi.set(4);
  assert.equal(mdi.state().measurementReplies, 1);
  assert.equal(mdi.state().rx, before.rx + 2);
});

test('MDI reads a bounded NET registration reply and clears it on restart', () => {
  const ram = new DataView(new ArrayBuffer(0x4000));
  const packet = Uint8Array.from(Buffer.from('127c000a002a397f31010002000c040200000000010001000918000000000000ffffff02020000000000000000000000','hex'));
  const mdi = createMdi(ram, {raise() {}, clear() {}}, undefined, undefined, undefined, offset => {
    assert.ok(offset >= 0x50 && offset < 0x50 + packet.length);
    return packet[offset - 0x50];
  });
  let producer = 0;
  function post(words) {
    const at = 0x3804 + 16 * producer++;
    words.forEach((word, i) => ram.setUint32(at + i * 4, word, true));
    ram.setUint16(0x3800, producer, true);
    mdi.set(1);
  }
  mdi.start();
  assert.equal(mdi.queryNetworkRegistration(), false);
  mdi.set(16);
  mdi.clear(32);
  post([0, 0x01020304, 0x18010000, 0]);
  assert.equal(mdi.queryNetworkRegistration(), true);
  assert.equal(ram.getUint32(0x3c14, true), 0x0a7c0012);
  assert.equal(ram.getUint32(0x3c24 + 8, true), 0x04000b31);
  assert.equal(ram.getUint32(0x3c24 + 12, true), 0x0200);
  const reply = [0x0a007c12, 0x7f392a00, 0x06000131, 0x50];
  post([...reply.slice(0,3), 0x1fffff0]);
  assert.equal(mdi.networkRegistration, undefined);
  mdi.queryNetworkRegistration();
  packet[25] = 25; // Truncated second subblock must invalidate the reply.
  post(reply);
  assert.equal(mdi.networkRegistration, undefined);
  mdi.queryNetworkRegistration();
  packet[25] = 24;
  post(reply);
  assert.equal(mdi.networkRegistration, 4);
  // Valid response captured from 09.42: NET_RSSI_CURRENT has a zero reading.
  packet.set(Buffer.from('127c000a000a397f310c000104040000','hex'));
  post([0x0a007c12, 0x7f390a00, 0x06000c31, 0x50]);
  assert.equal(mdi.signalStrengthPercent, 0);
  mdi.start();
  assert.equal(mdi.signalStrengthPercent, undefined);
  assert.equal(mdi.networkRegistration, undefined);
});
