// SPDX-License-Identifier: MIT
// The 6 x 7 scanner returns one active-low bit per switch, in three banks.
export function createMt6225Keypad() {
  const rows = new Uint16Array([0xffff, 0xffff, 0x03ff]);
  const switches = rows.slice();
  // Bouncing on one contact must not postpone another stable key.
  const deadlines = new Float64Array(42).fill(Infinity);
  let debounce = 0x400;
  let ticks: (() => number)|undefined, onChange: (() => void)|undefined, due = Infinity;
  function poll() {
    if (due === Infinity || !ticks) return;
    const now = ticks();
    if (now < due) return;
    due = Infinity;
    let changed = false;
    for (let i = 0; i < deadlines.length; i++) {
      if (deadlines[i] <= now) {
        deadlines[i] = Infinity;
        const bank = i >>> 4, bit = 1 << (i & 15);
        rows[bank] = (rows[bank] & ~bit) | (switches[bank] & bit);
        changed = true;
      } else if (deadlines[i] < due) due = deadlines[i];
    }
    if (changed) onChange?.();
  }
  function reset() {
    due = Infinity;
    deadlines.fill(Infinity);
    rows.set(switches);
  }
  return {
    // A key already held when power is applied is available to the initial
    // poll. Subsequent stable changes pulse the interrupt on press and release.
    connect(clock32k: () => number, interrupt: () => void) {
      ticks = clock32k;
      onChange = interrupt;
      debounce = 0x400;
      reset();
      return () => {
        ticks = onChange = undefined;
        reset();
      };
    },
    poll,
    get nextScan() { return due; },
    setKey(index: number, pressed: boolean) {
      if (!Number.isInteger(index) || index < 0 || index >= 42) throw new RangeError('键盘矩阵索引越界');
      const bank = index >>> 4, bit = 1 << (index & 15);
      if (Boolean(switches[bank] & bit) === !pressed) return;
      poll();
      if (pressed) switches[bank] &= ~bit;
      else switches[bank] |= bit;
      if (ticks) {
        deadlines[index] = (switches[bank] ^ rows[bank]) & bit ? ticks() + debounce : Infinity;
        due = Math.min(...deadlines);
      } else rows.set(switches);
    },
    access(offset: number, size: number, value?: number) {
      if (size !== 2) return;
      poll();
      if (offset === 0x10) {
        if (value !== undefined) debounce = value & 0x3fff;
        return debounce;
      }
      if (value !== undefined) return;
      if (offset === 0) return Number(rows[0] !== 0xffff || rows[1] !== 0xffff || rows[2] !== 0x03ff);
      if (offset === 4 || offset === 8 || offset === 12) return rows[offset / 4 - 1];
    }
  };
}
