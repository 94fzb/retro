// SPDX-License-Identifier: MIT
// UART n (MT6225 section 4.9). LCR selects the divisor and flow-control
// banks; accesses to those aliases must not transmit data.
export function createUart(onTransmit: (byte: number) => void) {
  const regs = new Uint8Array(20), divisor = new Uint8Array(2);
  const enhanced = new Uint8Array(8);
  regs[0x40 / 4] = 0xff; // UARTn_ESCAPE_DAT reset value
  function access(offset: number, size: number, value?: number) {
    if ((size !== 1 && size !== 2) || offset % 4 || offset > 0x4c) return;
    const i = offset / 4, write = value !== undefined, lcr = regs[3];
    if ((lcr & 0x80) && i < 2) {
      if (write) divisor[i] = value;
      return divisor[i];
    }
    if (lcr === 0xbf && (i === 2 || (i >= 4 && i <= 7))) {
      if (write) enhanced[i] = value;
      return enhanced[i];
    }
    if (i === 0) {
      if (write) onTransmit(value & 255);
      return 0; // No received character.
    }
    if (i === 2 && !write) return 1; // IIR, no pending interrupt.
    if (i === 5 && !write) return 0x60; // THR and transmitter empty.
    if (i === 6 && !write) return 0;
    if (i === 1 || i === 2 || i === 3 || i === 4 || i === 7 ||
        [0x24, 0x28, 0x2c, 0x34, 0x40, 0x44, 0x48, 0x4c].includes(offset)) {
      if (write) regs[i] = value;
      return regs[i];
    }
  }
  access.characterCycles = () => {
    const dataBits = (regs[3] & 3) + 5, stopBits = regs[3] & 4 ? (dataBits === 5 ? 1.5 : 2) : 1;
    const speed = regs[0x24 / 4] & 3;
    const divisorValue = Math.max(1, divisor[0] | (divisor[1] << 8));
    const bitCycles = speed === 3 ? regs[0x28 / 4] + 1 : (16 >> speed) * divisorValue;
    return (1 + dataBits + stopBits + Number(Boolean(regs[3] & 8))) * bitCycles;
  };
  return access;
}
