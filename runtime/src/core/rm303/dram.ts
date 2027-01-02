// SPDX-License-Identifier: MIT
import {handsetMemory} from '../handset/memory.js';
// RM-303 schematic 2dda_30a page 4: K5G1257ATM, 16M x 16 DDR.
// NOLO tries SDR and DDR, then finds row/column lines by testing aliases.
export function createDram(invalidateTranslations: () => void,
  memory = new DataView(new ArrayBuffer(handsetMemory.rm303Dram)),
  tablePages = new Uint8Array(memory.byteLength >>> 12)) {
  let geometry: number|undefined;
  const registers = new Map();
  const setup = new Set([
    0x00, 0x20, 0x24, 0x28, 0x30, 0x34, 0x38, 0x44, 0x48, 0x4c, 0x50, 0x54, 0x58, 0x5c,
    0x100, 0x104, 0x120, 0x140, 0x160, 0x408, 0x4a0, 0x4a8,
  ]);
  function transfer(operation: string, address: number, width: number, value = 0) {
    if (address >= 0x14000000) {
      const offset = address - 0x14000000;
      if (width !== 4 || !setup.has(offset)) return;
      if (operation === 'read') return registers.get(offset);
      if (operation === 'write') {
        if (offset === 0x100 && geometry !== value) {
          geometry = value;
          invalidateTranslations?.();
        }
        registers.set(offset, value);
        return true;
      }
      return;
    }
    if (geometry === undefined) return;
    // SDR commands have no responder on this board. NOLO observes open data
    // and then programs the DDR timings. Instruction fetches still fault.
    if (!((geometry ?? 0) & 4)) {
      if (operation === 'read') return 0xffffffff;
      if (operation === 'write') return true;
      return;
    }
    let offset = address - 0x10000000;
    // The initial maximum column count presents one extra column address line.
    if (geometry === 0x884) offset = ((offset >>> 11) << 10) | (offset & 0x3ff);
    offset %= memory.byteLength;
    if (operation === 'write') {
      const page = offset >>> 12, last = (offset + width - 1) >>> 12;
      if (tablePages[page] || tablePages[last]) {
        tablePages[page] = tablePages[last] = 0;
        invalidateTranslations?.();
      }
      if (width === 4) memory.setUint32(offset, value, true);
      else if (width === 2) memory.setUint16(offset, value, true);
      else memory.setUint8(offset, value);
      return true;
    }
    if (width === 4) return memory.getUint32(offset, true);
    if (width === 2) return memory.getUint16(offset, true);
    return memory.getUint8(offset);
  }
  transfer.isLinear = () => !!((geometry ?? 0) & 4) && geometry !== 0x884;
  transfer.watchTable = (address: number) => {
    if (!((geometry ?? 0) & 4) || geometry === 0x884 || address < 0x10000000 || address > 0x11fffffc) return false;
    tablePages[(address - 0x10000000) >>> 12] = 1;
    return true;
  };
  return transfer;
}
