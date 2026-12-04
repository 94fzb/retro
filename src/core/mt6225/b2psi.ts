// SPDX-License-Identifier: MIT
// MT6225 B2PSI, data sheet section 11.1. A transaction is synchronous at
// this granularity. The CPU still has to issue and acknowledge each transfer.
export function createB2psi(device: Uint8Array<ArrayBuffer>) {
  let data = 0, status = 0, writeEnabled = false;
  return function access(offset: number, size: number, value?: number) {
    if (size !== 2) return;
    if (offset === 0x10 && value === undefined) {
      const result = status;
      status = 0;
      return result;
    }
    if (offset !== 0) return;
    if (value === undefined) return data;
    data = value & 0xffff;
    const index = data >>> 12;
    if (data === 0x8216) {
      writeEnabled = true;
      status = 0;
    } else if (data & 0x0800) {
      status = writeEnabled ? 2 : 0;
      if (writeEnabled) device[index] = data & 255;
      writeEnabled = false;
    } else {
      data = (data & 0xff00) | device[index];
      status = 1;
      writeEnabled = false;
    }
    return 0;
  };
}
