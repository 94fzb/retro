// SPDX-License-Identifier: MIT
// RAP clock synthesizers share the same control / divider layout.
// NOLO programs the dividers, enables the loop, delays and polls lock bit 0.
export function createClocks() {
  const control = [0x20032d20, 0x20032d40, 0x20032d80];
  // Clock distribution setup written after ACCPLL locks. Unknown read
  // semantics are left to the bus diagnostic.
  const distribution = new Set([0x10, 0x20, 0x30, 0x40, 0x50, 0x60, 0x70, 0x90, 0xb0, 0xc0, 0xd0, 0xd4, 0xe0, 0xf0, 0x100, 0x110, 0x120, 0x130]
    .map(offset => 0x20031c00 + offset));
  // Synthesizers start disabled. BSE reads the third one before enabling it.
  const registers = new Map(control.map(address => [address, 0]));
  const gateBanks = new Map([0x20032c80, 0x20032ca0, 0x20032cb0, 0x20032cd0, 0x20032da0].map(bank => [bank, 0]));
  const lockAt = new Map(control.map(address => [address, Infinity]));
  return function transfer(operation: string, address: number, width: number, value: number, now: number) {
    if (width !== 4) return;
    const bank = (address & ~15) >>> 0;
    if (gateBanks.has(bank)) {
      const gates = gateBanks.get(bank)!;
      if (address === bank && operation === 'read') return gates;
      if (operation === 'write') {
        if (address === bank) gateBanks.set(bank, value);
        else if (address === bank + 4) gateBanks.set(bank, (gates | value) >>> 0);
        else if (address === bank + 8) gateBanks.set(bank, (gates & ~value) >>> 0);
        else return;
        return true;
      }
    }
    // After NOLO programs the clock mux, the system selects a peripheral
    // clock by clearing bits 13:12 and setting bit 13 on the saved word.
    if (address === 0x20032c10) {
      if (operation === 'read') return registers.get(address);
      if (operation === 'write') { registers.set(address, value); return true; }
    }
    if (control.includes(address)) {
      if (operation === 'write') {
        registers.set(address, value & ~1);
        lockAt.set(address, value & 0x10 ? now + 64 : Infinity);
        return true;
      }
      if (operation === 'read' && registers.has(address))
        return registers.get(address)! | Number(now >= lockAt.get(address)!);
    }
    if (control.includes(address - 4) && operation === 'read') return registers.get(address);
    if (operation === 'write' && (control.includes(address - 4) || distribution.has(address))) {
      registers.set(address, value);
      return true;
    }
  };
}
