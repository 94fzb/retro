// SPDX-License-Identifier: MIT
import type {HandsetSd} from '../handset/devices';
import type {createInterrupts} from './interrupts';
// RAP's MMC port uses the OMAP MMC command, status and interrupt layout.
// Response 0 is the low halfword of a long response. R1/R3/R6 occupy RSP6/7.
export function createMmc(interrupts: ReturnType<typeof createInterrupts>, card?: HandsetSd) {
  const config = new Map([0, 4, 8, 12, 20, 24, 28, 36, 40, 44, 48, 52, 100].map(offset => [offset, 0]));
  let status = 0;
  const response = new Uint16Array(8);
  function fifo(width: number, value?: number) {
    const result = card?.transfer(width, value);
    if (result === undefined) return;
    // After the last write the card releases DAT0. S40 waits for both
    // end-of-data and end-of-busy before issuing CMD12 or reusing the FIFO.
    if (card && !card.remaining) status = (status & ~0xc00) | 8 | (card.writing ? 0x10 : 0);
    updateIrq();
    return result;
  }
  function updateIrq() {
    if (status & config.get(20)!) interrupts.raise(139);
    else interrupts.clear(139);
  }
  function transfer(operation: string, offset: number, width: number, value = 0) {
    if (width !== 4 && width !== 2) return;
    if (operation === 'read') {
      if (offset === 32) return fifo(width);
      if (offset === 16) return status;
      if (offset === 104) return 1; // SYSSTATUS.RESETDONE
      if (offset >= 64 && offset <= 92 && !(offset & 3)) return response[(offset - 64) >>> 2];
      return config.get(offset);
    }
    if (operation !== 'write') return;
    if (offset === 32) return fifo(width, value);
    if (offset === 16) {
      status &= ~value;
    } else if (offset === 100 && (value & 2)) {
      for (const key of config.keys()) config.set(key, 0);
      status = 0;
      response.fill(0);
    } else if (config.has(offset)) {
      config.set(offset, value & 0xffff);
      if (offset === 0) {
        const arg = ((config.get(8)! << 16) | config.get(4)!) >>> 0;
        // BLEN at 0x24 holds bytes per block minus one. NBLK at 0x28
        // holds the number of blocks minus one for CMD18 and CMD25.
        const words = card?.command(value & 63, arg, config.get(40)! + 1);
        response.fill(0);
        if (words) words.forEach((word: number, i: number) => {
          response[7 - 2 * i] = word >>> 16;
          response[6 - 2 * i] = word;
        });
        status = (words || !(value & 0x700)) ? 1 : 0x80;
        if (words && card?.remaining) status |= card.writing ? 0x400 : 0x800;
        if (words && (value & 0x800)) status |= 0x10;
      }
    } else return;
    updateIrq();
    return true;
  }
  return transfer;
}
