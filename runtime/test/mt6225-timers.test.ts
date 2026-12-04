// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {createGeneralTimers} from '../src/core/mt6225/gpt.js';
import {createInterruptController} from '../src/core/mt6225/irq.js';

function setup() {
  let ticks = 0, asserted = false;
  const irq = createInterruptController(active => { asserted = active; });
  const timers = createGeneralTimers(() => ticks, active => irq.setSource(10, active));
  return {
    timer: (offset, value) => timers.access(offset, 2, value),
    irq: (offset, value) => irq.access(offset, 4, value),
    line: () => asserted,
    advance(now) { ticks = now; timers.poll(now); }
  };
}

test('the two GPT channels share a level interrupt until the guest reads their status', () => {
  const {timer, irq, advance, line} = setup();
  irq(0x30, 1 << 10);
  timer(0x04, 1);
  timer(0x0c, 1);
  timer(0, 0x8000);
  timer(8, 0x8000);
  advance(100000);
  assert.equal(line(), false); // Initially masked.
  irq(0x20, 1 << 10);
  assert.equal(line(), true);
  assert.equal(irq(0x40), 10);
  assert.equal(line(), false);
  irq(0x44, 10);
  assert.equal(line(), true);
  assert.equal(irq(0x40), 10);
  assert.equal(timer(0x10), 3);
  irq(0x44, 10);
  assert.equal(line(), false);
  assert.equal(timer(0x10), 0);
  advance(200000);
  assert.equal(timer(0x10), 0); // Both one-shots stopped.
});

test('auto-repeat reloads DAT on the next period and produces a fresh edge after acknowledgement', () => {
  const {timer, irq, advance, line} = setup();
  irq(0x20, 1 << 10);
  timer(0x04, 3);
  timer(0, 0xc000);
  advance(26000);
  timer(0x04, 9);
  advance(104000);
  assert.equal(irq(0x40), 10);
  irq(0x44, 10);
  assert.equal(line(), false); // Edge-sensitive input is still held active.
  assert.equal(timer(0x10), 1);
  advance(363999);
  assert.equal(line(), false);
  advance(364000);
  assert.equal(line(), true);
  assert.equal(timer(0x10), 1);
  assert.equal(irq(0x40), 10); // A latched edge survives clearing the peripheral.
  irq(0x44, 10);
  timer(0, 0);
  advance(800000);
  assert.equal(line(), false);
});
