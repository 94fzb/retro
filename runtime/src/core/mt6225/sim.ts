// SPDX-License-Identifier: MIT
// MT6225 §4.5. The board's external switch connects either empty socket
// to the same controller. No card ever drives IO or supplies an ATR.
export function createEmptySimController(clock: () => number, setIrq: (active: boolean) => void) {
  const registers = new Uint16Array(21);
  registers[2] = (372 << 2) | 1;
  registers[8] = 0x303;
  registers[16] = 0xafc7;
  registers[17] = 0x3e7;
  registers[18] = 0x983;
  registers[19] = 10;
  registers[20] = 15;
  const masks = new Map([[4, 0x7ff], [8, 0x7ff], [0x10, 0x7ff],
    [0x20, 0x707], [0x24, 0xf0f], [0x40, 0xffff], [0x44, 0xfff],
    [0x48, 0xffff], [0x4c, 0xf], [0x50, 0x3f]]);
  const simClockDividers = [2, 4, 8, 32];
  let status = 0, completion = 0, nextExpiry = Infinity;
  // With the FIFO empty, only the TX level can be below its threshold.
  const fifoStatus = () => registers[9] >>> 8 ? 1 : 0;
  function updateIrq() { setIrq(Boolean((status | fifoStatus()) & registers[4])); }
  function poll() {
    if (clock() < nextExpiry) return;
    nextExpiry = Infinity;
    status |= completion;
    updateIrq();
  }
  function access(offset: number, size: number, value?: number) {
    if (size !== 2 || offset % 4) return;
    const index = offset / 4;
    if (offset === 0) {
      if (value !== undefined) {
        const powered = Boolean(value & 1), wasPowered = Boolean(registers[0] & 1);
        registers[0] = value & 3;
        if (powered && (!wasPowered || value & 4)) {
          // Three activation stages, then up to 40000 card clocks for TS
          // (ETSI TS 102 221 §4.4). The virtual clock runs at 26 MHz.
          const cardTick = 2 * simClockDividers[registers[2] & 3];
          const activation = (value & 4 ? 1 : 3) * (1 + registers[16]);
          completion = 0x20;
          nextExpiry = clock() + (activation + 40000) * cardTick;
        } else if (wasPowered && !powered) {
          completion = 0x40;
          nextExpiry = clock() + 3 * (1 + registers[17]) * 2;
        }
      }
      return registers[0];
    }
    if (offset === 0x14 && value === undefined) {
      const pending = status | fifoStatus();
      status = 0;
      updateIrq();
      return pending;
    }
    if (offset === 0x34) return 0;
    const mask = masks.get(offset);
    if (mask === undefined) return;
    if (value !== undefined) {
      registers[index] = value & mask;
      if (offset === 0x10 || offset === 0x24) updateIrq();
    }
    return registers[index];
  }
  return {access, poll, get nextExpiry() { return nextExpiry; }};
}
