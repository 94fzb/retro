// SPDX-License-Identifier: MIT
// H888 V1403 sends one-way commands to its MT6302 dual-SIM switch via
// the LCD serial bus. The BCT4302B cross-reference describes this format.
export function createMt6302() {
  const registers = new Uint8Array(8);
  let transmitLatch = 0;
  return {
    registers,
    access(size: number, value?: number) {
      if (size !== 1) throw new Error('MT6302 串口需要字节访问');
      if (value !== undefined) {
        transmitLatch = value & 0xff;
        registers[transmitLatch >>> 5] = transmitLatch & 31;
      }
      // MT6302_SPI.c reads back the baseband transmit port after writing.
      // This is a local latch; the external switch has no serial read command.
      return transmitLatch;
    },
  };
}
