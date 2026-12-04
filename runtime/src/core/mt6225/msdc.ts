// SPDX-License-Identifier: MIT
// MT6225 data sheet, table 42. The PIO port transfers one little-endian
// 32-bit FIFO word. R2 puts its least significant word in SDC_RESP0.
import type {HandsetSd} from '../handset/devices';

export function createMsdc(card?: HandsetSd, setIrq: (active: boolean) => void = () => {}) {
  const regs = new Uint32Array(21);
  const response = regs.subarray(12, 16);
  let events = 0;
  regs[0] = 0x11600020;
  function update() { setIrq(Boolean((regs[0] & 0x10000) && events)); }
  function command(value: number) {
    const arg = regs[10], words = card?.command(value & 63, arg);
    response.fill(0);
    if (words) for (let i = 0; i < words.length; i++) response[words.length - i - 1] = words[i];
    const type = (value >>> 7) & 7;
    regs[16] = words || !type ? 1 : 2;
    if (words && (type === 1 || type === 7)) regs[18] = response[0];
    if (regs[16] & ~regs[19]) events |= 4;
    if (card?.remaining && (regs[0] & 0x80000)) events |= 1;
    update();
  }
  return function access(offset: number, width: number, value?: number) {
    if (![2, 4].includes(width) || (offset & (width - 1)) || offset > 0x50) return;
    const writing = value !== undefined;
    const reg = offset >>> 2, shift = (offset & 2) * 8, mask = width === 2 ? 0xffff : 0xffffffff;
    const written = ((regs[reg] & ~(mask << shift)) | ((value ?? 0) << shift)) >>> 0;
    let result = regs[reg];
    switch (reg) {
      case 0:
        if (writing) {
          if (written & 4) { events = 0; regs.fill(0, 16, 19); }
          regs[0] = written & ~4;
          update();
        }
        break;
      case 1: {
        const count = card?.remaining && !card.writing ? Math.min(8, Math.ceil(card.remaining / 4)) : 0;
        result = (count << 4) | Number(count === 8) | (count ? 0 : 2) | (card?.remaining ? 4 : 0) | (events ? 8 : 0);
        break;
      }
      case 2: result = events; if (!writing) { events = 0; update(); } break;
      case 3:
        if (width !== 4 || !card?.remaining || card.writing !== writing) return;
        const transferred = card.transfer(4, value);
        if (transferred === undefined) return;
        result = transferred;
        if (!(card.remaining % 512)) {
          regs[17] |= 1;
          if (!(regs[19] & 0x10000)) events |= 8;
          update();
        }
        break;
      case 4:
        if (writing) regs[4] = written & 0xf007;
        result = regs[4] | (card ? 0 : 8);
        break;
      case 5: case 8: case 10: case 19: case 20:
        if (writing) regs[reg] = written;
        break;
      case 9:
        if (writing) { regs[9] = written; command(written); }
        break;
      case 11: case 12: case 13: case 14: case 15: break;
      case 16: case 17: case 18:
        if (!writing) {
          regs[reg] &= ~(mask << shift);
          if (!regs[reg]) events &= ~(reg === 16 ? 4 : reg === 17 ? 8 : 16);
          update();
        }
        break;
      default: return;
    }
    return writing ? 0 : ((result >>> shift) & mask) >>> 0;
  };
}
