// SPDX-License-Identifier: MIT
// MT6225 TDMA timer §10.1. One GSM quarter-bit is 24 ticks of 26 MHz.
// EVTVAL commits the shadow compare values. CTIRQ1/2 feed CIRQ sources 1/2.
export function createTdmaTimer(clock: () => number, pulse: (source: number) => void, onLatch?: () => void, onRadioEvent?: (kind: string, id: number) => void) {
  const shadow = new Uint16Array(0x260 / 4), active = new Uint16Array(shadow.length);
  const enables = new Uint16Array(6);
  const burstControl = new Uint16Array(5);
  shadow[1] = active[1] = 4999;
  let bias = 0, frameStart = 0, wrap = 4999, dirty = false, next = onLatch ? 5000 : Infinity;
  const outputs: {kind: string; id: number; bank: number; mask: number; reg: number}[] = [];
  function addOutputs(kind: string, first: number, count: number, bank: number, bit: number, firstId = 0) {
    for (let i = 0; i < count; i++) outputs.push({kind, id: firstId + i, bank, mask: 1 << (bit+i), reg: first/4+i});
  }
  addOutputs('dsp', 0x10, 1, 0, 0);
  addOutputs('afc', 0x20, 4, 0, 12);
  addOutputs('bsi', 0xb0, 16, 2, 0);
  addOutputs('bpi', 0x100, 16, 3, 0);
  addOutputs('bpi', 0x140, 4, 4, 0, 16);
  addOutputs('bpi', 0x1a0, 6, 4, 4, 20);
  addOutputs('adc', 0x1c0, 2, 5, 0);
  function phase(now: number) { return (now - frameStart) % (wrap + 1); }
  function atPosition(now: number, position: number) {
    if (position > wrap) return Infinity;
    const distance = (position - phase(now) + wrap + 1) % (wrap + 1);
    return now + (distance || wrap + 1);
  }
  function schedule(now: number) {
    next = dirty || onLatch ? atPosition(now, active[3]) : Infinity;
    if (enables[0] & 2) next = Math.min(next, atPosition(now, active[5]));
    if (enables[0] & 4) next = Math.min(next, atPosition(now, active[6]));
    if (onRadioEvent) for (const out of outputs) {
      if (enables[out.bank] & out.mask) next = Math.min(next, atPosition(now, active[out.reg]));
    }
    if (active[1] !== wrap) next = Math.min(next, atPosition(now, 0));
  }
  function poll(nowCycles: number) {
    if (nowCycles < next * 24) return;
    const now = Math.floor(nowCycles / 24);
    while (next <= now) {
      const tick = next, pos = phase(tick);
      if (pos === 0 && active[1] !== wrap) { frameStart = tick; wrap = active[1]; }
      if (pos === active[3]) {
        if (dirty) { active.set(shadow); dirty = false; }
        onLatch?.();
      }
      if ((enables[0] & 2) && pos === active[5]) pulse(1);
      if ((enables[0] & 4) && pos === active[6]) pulse(2);
      if (onRadioEvent) for (const out of outputs) {
        if (enables[out.bank] & out.mask && pos === active[out.reg]) onRadioEvent(out.kind, out.id);
      }
      schedule(tick);
    }
  }
  function access(offset: number, size: number, value?: number) {
    // DTXCON, RXCON, BDLCON, BULCON1, BULCON2 are the RF burst-window
    // configuration latches (Table 52). Their outputs go to the RF front end.
    if (size === 2 && offset >= 0x180 && offset <= 0x190 && offset % 4 === 0) {
      const index = (offset - 0x180) / 4;
      if (value !== undefined) burstControl[index] = value & [15, 0xffff, 0xffff, 0xffff, 255][index];
      return burstControl[index];
    }
    if (size !== 2 || offset % 4) return;
    const cycles = clock(), now = Math.floor(cycles / 24);
    poll(cycles);
    if (offset === 0) return value === undefined ? phase(now) : undefined;
    if (offset >= 0x150 && offset <= 0x164) {
      const bank = (offset - 0x150) / 4;
      if (value !== undefined) {
        enables[bank] = value & [0xffff, 0xffff, 0xffff, 0xffff, 0x3ff, 0x3f][bank];
        schedule(now);
      }
      return enables[bank];
    }
    if (offset === 0x174) {
      if (value !== undefined) bias = value & 0x3fff;
      return bias;
    }
    if (offset === 8) {
      if (value !== undefined) {
        const oldPos = phase(now);
        wrap = active[1] = shadow[1] = value & 0x3fff;
        frameStart = now - Math.min(oldPos, wrap);
        schedule(now);
      }
      return wrap;
    }
    const window = (offset >= 0x20 && offset <= 0x7c) || (offset >= 0x90 && offset <= 0xa8) ||
      (offset >= 0xb0 && offset <= 0xec) || (offset >= 0x100 && offset <= 0x14c) ||
      (offset >= 0x1a0 && offset <= 0x1b4) || (offset >= 0x1c0 && offset <= 0x1c4);
    if (offset > 0x18 && !window) return;
    const index = offset / 4;
    if (value !== undefined) { shadow[index] = (value + (window ? bias : 0)) & 0x3fff; dirty = true; schedule(now); }
    return shadow[index];
  }
  return {access, poll, get nextExpiry() { return next * 24; }};
}
