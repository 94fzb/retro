// SPDX-License-Identifier: MIT
// The 6 x 7 scanner returns one active-low bit per switch, in three banks.
export function createMt6225Keypad() {
  const rows = new Uint16Array([0xffff, 0xffff, 0x03ff]);
  const switches = rows.slice();
  let debounce = 0x400;
  let ticks: (() => number)|undefined, onChange: (() => void)|undefined, due = Infinity;
  function poll() {
    if (due === Infinity || !ticks || ticks() < due) return;
    due = Infinity;
    if (rows.some((bits, bank) => switches[bank] !== bits)) {
      rows.set(switches);
      onChange?.();
    }
  }
  return {
    // A key already held when power is applied is available to the initial
    // poll. Subsequent stable changes pulse the interrupt on press and release.
    connect(clock32k: () => number, interrupt: () => void) {
      ticks = clock32k;
      onChange = interrupt;
      debounce = 0x400;
      due = Infinity;
      rows.set(switches);
      return () => {
        ticks = onChange = undefined;
        due = Infinity;
        rows.set(switches);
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
      if (ticks) due = ticks() + debounce;
      else rows.set(switches);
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
