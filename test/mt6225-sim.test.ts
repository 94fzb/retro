// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import test from 'node:test';
import {createEmptySimController} from '../src/core/mt6225/sim.js';

test('an empty slot times out without ATR data, including when its interrupt was masked', () => {
  let tick = 0, irq = false;
  const sim = createEmptySimController(() => tick, value => { irq = value; });
  sim.access(0, 2, 1);
  tick = sim.nextExpiry - 1;
  sim.poll();
  assert.equal(sim.access(0x14, 2), 0);
  tick++;
  sim.poll();
  assert.equal(irq, false);
  sim.access(0x10, 2, 0x20);
  assert.equal(irq, true);
  assert.equal(sim.access(0x14, 2), 0x20);
  assert.equal(irq, false);
  assert.equal(sim.access(0x34, 2), 0);
});

test('removing SIM power cancels the ATR deadline and completes the deactivation sequence', () => {
  let tick = 0, irq = false;
  const sim = createEmptySimController(() => tick, value => { irq = value; });
  sim.access(0x10, 2, 0x60);
  sim.access(0, 2, 1);
  const atrExpiry = sim.nextExpiry;
  tick = 20;
  sim.access(0, 2, 0);
  assert.equal(sim.nextExpiry, tick + 3 * 1000 * 2);
  tick = sim.nextExpiry;
  sim.poll();
  assert.equal(irq, true);
  assert.equal(sim.access(0x14, 2), 0x40);
  tick = atrExpiry;
  sim.poll();
  assert.equal(sim.access(0x14, 2), 0);
  assert.equal(irq, false);
});
