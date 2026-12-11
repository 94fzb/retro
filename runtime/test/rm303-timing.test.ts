// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import {createMachine} from '../src/core/rm303/machine.js';

async function machineFor(words: number[], browserClock: boolean) {
  const wasm = await readFile(new URL('../src/core/rm303/arm.wasm', import.meta.url));
  const nor = new Uint8Array(words.length * 4);
  const view = new DataView(nor.buffer);
  words.forEach((word, i) => view.setUint32(i * 4, word, true));
  const flashBase = 0xf0000000;
  return createMachine({
    nor, flashBase, entry: flashBase, loaderEntry: flashBase, physicalEntry: undefined,
    model: 'RM-303', tocAddress: 0, mcuStart: 0, mcuLength: 0, applications: new Map(),
    startupTone: undefined, dspStart: undefined, dspLength: undefined,
  }, wasm, {browserClock, virtualPa: true});
}

test('the RAP counter follows foreground time and bounds catch-up after suspension', async t => {
  let host = 100;
  t.mock.method(performance, 'now', () => host);
  const machine = await machineFor([
    0xe59f0010, // ldr r0, counter base
    0xe3a01001, // mov r1,#1
    0xe5801004, // enable counter
    0xe5801014, // latch count
    0xe5902010, // read latch into r2
    0xeafffffc, // repeat from latch
    0x20040480,
  ], true);
  await machine.runSlice(6);
  host += 10;
  assert.equal((await machine.runSlice(3)).registers[2], 327); // 10 ms at 32.768 kHz
  host += 60_000;
  assert.equal((await machine.runSlice(3)).registers[2], 851); // another 16 ms
  assert.equal(machine.run(3).registers[2], 851);
});

test('WFI commits once and waits across browser slices until the alarm raises IRQ 44', async t => {
  let host = 0;
  t.mock.method(performance, 'now', () => host);
  const program = [
    0xe59f001c, // ldr r0, interrupt controller
    0xe3a0102c, // mov r1,#44
    0xe580100c, // enable source 44
    0xe59f0014, // ldr r0, kernel alarm
    0xe3a01c01, // mov r1,#256 (31.25 ms at 8192 Hz)
    0xe5801000, // program compare
    0xee070f90, // wait for interrupt
    0xe3a0302a, // mov r3,#42
    0xeafffffe, // b .
    0x40000000, 0x20040128,
  ];
  const machine = await machineFor(program, true);
  for (host = 0; host < 24; host += 8) {
    const state = await machine.runSlice(150000);
    assert.equal(state.reason, 'budget');
    assert.equal(state.fetched, 7);
    assert.equal(state.wakeups, 0);
    assert.equal(state.registers[3], 0);
    assert.equal(machine.elapsedMs, host + 8);
    // A faster caller can request many slices before the next host tick.
    for (let i = 0; i < 3; i++) {
      assert.equal((await machine.runSlice(150000)).fetched, 7);
      assert.equal(machine.elapsedMs, host + 8);
      assert.equal(machine.clockLeadMs, 8);
    }
  }
  const woke = await machine.runSlice(150000);
  assert.equal(woke.wakeups, 1);
  assert.equal(woke.registers[3], 42);
  const diagnostic = await machineFor(program, false);
  const unpaced = await diagnostic.runSlice(8);
  assert.equal(unpaced.fetched, 8);
  assert.equal(unpaced.wakeups, 1);
  assert.equal(unpaced.registers[3], 42);
});

test('running ARM code reads the same RAP time at different foreground scheduling rates', async t => {
  let host = 0;
  t.mock.method(performance, 'now', () => host);
  for (const hz of [120, 90, 60, 30, 15]) {
    host = 0;
    const machine = await machineFor([
      0xe59f0010, 0xe3a01001, 0xe5801004, // enable the free-running RAP counter
      0xe5801014, 0xe5902010, 0xeafffffc, // latch, read into r2, repeat
      0x20040480,
    ], true);
    await machine.runSlice(6);
    for (let i = 1; i <= hz; i++) {
      host = i * 1000 / hz;
      await machine.runSlice(3);
    }
    assert.equal(machine.run(3).registers[2], 32768, `one second at ${hz} slices/s`);
  }
});

test('a slow browser yields between ARM batches and resumes at the next instruction', async t => {
  let host = 0;
  t.mock.method(performance, 'now', () => host += 5);
  const machine = await machineFor([
    0xe2833001, // add r3,r3,#1
    0xeafffffd, // repeat
  ], true);
  const first = await machine.runSlice(150000);
  assert.ok(first.fetched > 0 && first.fetched < 150000);
  const second = await machine.runSlice(150000);
  assert.ok(second.fetched > first.fetched);
  assert.equal(second.registers[3], Math.ceil(second.fetched / 2));
});
