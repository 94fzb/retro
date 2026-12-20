// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {RAM_BASE} from '../src/core/mrp/cpu';
import {createMrScript} from '../src/core/mrp/script-host';
import {MrpVM} from '../src/core/mrp/vm';

const wasm = readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));

async function setup() {
  let time = 12345;
  const vm = await MrpVM.create(await wasm, {
    now: () => time,
    text: () => ({width: 1, height: 1, rgba: new Uint8Array(4)})
  });
  vm.statePointer = RAM_BASE;
  vm.cpu.u32(vm.statePointer, 1);
  vm.script = createMrScript(vm);
  vm.width = 240;
  vm.height = 320;
  const elapsed = (ms: number) => {time += ms;};
  const api = (offset: number, ...args: number[]) => {
    for (let i = 0; i < 4; i++) vm.cpu.reg(i, args[i] ?? 0);
    return vm.api(offset);
  };
  return {vm, elapsed, api};
}

test('ARM startup, script queries and queued ticks use one timeline', async () => {
  const {vm, elapsed, api} = await setup();
  const fired: number[] = [];
  vm.script.globals.set('dealtimer', () => {fired.push(vm.clock);});
  vm.cpu.call = async () => {
    elapsed(3400);
    assert.equal(await api(0x84), 3400);
    await api(0x7c, 50);
    elapsed(30);
    return 0;
  };
  await vm.invoke(RAM_BASE, []);
  assert.deepEqual(await vm.script.event('_com', [1, 0]), [3430]);
  elapsed(19);
  await vm.tick();
  assert.deepEqual(fired, []);
  elapsed(1);
  await vm.tick();
  await vm.tick();
  assert.deepEqual(fired, [3450]);
});

test('timers freeze across pause, resume once and ignore interrupted gestures', async () => {
  const {vm, elapsed, api} = await setup();
  const seen: string[] = [];
  for (const name of ['suspend','resume','fired','dealevent']) {
    vm.script.globals.set(name, () => {seen.push(name);});
  }
  await vm.script.event('TimerStart', [1, 100, 'fired']);
  const menu = await api(0xfc, 0, 1);
  assert.ok(menu > 0);
  assert.equal(await api(0x104, menu), 0);
  await vm.event(2, 30, 32);
  elapsed(70);
  await vm.pause();
  await vm.pause();
  assert.equal(vm.cpu.u32(vm.statePointer), 2);
  elapsed(60000);
  await vm.tick();
  assert.equal(vm.clock, 70);
  await vm.resume();
  await vm.resume();
  await vm.event(3, 30, 32);
  elapsed(29);
  await vm.tick();
  assert.deepEqual(seen, ['suspend','resume']);
  elapsed(1);
  await vm.tick();
  await vm.tick();
  assert.deepEqual(seen, ['suspend','resume','fired']);
  assert.ok(await api(0x114, 0, 0, 1) > 0);
  await vm.event(2, 12, 310);
  await vm.pause();
  await vm.resume();
  await vm.event(3, 12, 310);
  assert.deepEqual(seen.slice(-2), ['suspend','resume']);
  await vm.event(2, 12, 310);
  await vm.event(3, 12, 310);
  assert.equal(seen.at(-1), 'dealevent');
});

test('dispatches overdue script timers by deadline and skips cancelled or replaced entries', async () => {
  const {vm, elapsed} = await setup();
  const seen: string[] = [];
  const start = (id: number, delay: number, name: string) => vm.script.event('TimerStart', [id, delay, name]);
  vm.script.globals.set('early', async () => {
    seen.push('early');
    await vm.script.event('TimerStop', [2]);
    await start(3, 1, 'next');
  });
  for (const name of ['cancelled','replaced','next']) vm.script.globals.set(name, () => {seen.push(name);});
  await start(2, 10, 'cancelled');
  await start(3, 10, 'replaced');
  await start(1, 2, 'early');
  elapsed(16);
  await vm.tick(16);
  assert.deepEqual(seen, ['early']);
  elapsed(1);
  await vm.tick(17);
  assert.deepEqual(seen, ['early','next']);
});

test('exiting from suspend preserves the terminal state and cancels all timers', async () => {
  const {vm, api} = await setup();
  await vm.script.event('TimerStart', [1, 100, 'fired']);
  await api(0x7c, 50);
  vm.script.globals.set('suspend', () => vm.stop());
  await vm.pause();
  assert.equal(vm.stopped, true);
  assert.equal(vm.paused, false);
  assert.equal(vm.cpu.u32(vm.statePointer), 4);
  assert.equal(vm.scriptTimers.size, 0);
  assert.equal(vm.timerDue, null);
});
