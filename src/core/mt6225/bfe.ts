// SPDX-License-Identifier: MIT
// MT6225 data sheet §§9.2.7 and 9.3. The MCU configures the baseband
// filters and modulator through 16-bit registers spaced four bytes apart.
export function createBasebandFrontEnd() {
  const registers = new Uint16Array(0xb0 / 4);
  registers[0x18 / 4] = 0x8d0b;
  registers[0x1c / 4] = 0x0023;
  const masks = new Map([
    [0x00, 0x0001], // BFE_CON
    [0x10, 0x03f7], // RX_CFG
    [0x14, 0x0fff], // RX_CON
    [0x18, 0xffff], // RX_PWR_CON
    [0x1c, 0xf0ff], // RX_CSSEL_CON
    [0x60, 0x00f1], // TX_CFG
    [0x64, 0x0700], // TX_CON phase selection
    [0x68, 0xbf3f], // TX_OFF signed I/Q corrections and buffering
  ]);

  return function access(offset: number, size: number, value?: number) {
    if (size !== 2 || offset % 4) return;
    // Wide and narrow FIR banks each hold 16 signed nine-bit coefficients.
    const coefficient = (offset >= 0x20 && offset <= 0x5c) ||
      (offset >= 0x70 && offset <= 0xac);
    const mask = coefficient ? 0x1ff : masks.get(offset);
    if (mask === undefined) return;
    if (value !== undefined) registers[offset / 4] = value & mask;
    return registers[offset / 4];
  };
}
