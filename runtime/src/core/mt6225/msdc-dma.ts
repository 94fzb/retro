// SPDX-License-Identifier: MIT
// MT6225 §3.4. DMA5 is a half-size channel with a fixed peripheral port.
import type {HandsetSd} from '../handset/devices';
import type {createMsdc} from './msdc';

export function createMsdcDma(card: HandsetSd | undefined, fifo: ReturnType<typeof createMsdc>,
  memory: (address: number, width: number, value?: number) => number | undefined, interrupt: (pending: boolean) => void = () => {}) {
  let count = 0, control = 0, start = 0, programmed = 0, limiter = 0;
  let address = 0, remaining = 0, pending = false;
  function service() {
    if (!start || !remaining || !card?.remaining || !((fifo(0, 4) ?? 0) & 0x20000)) return;
    const fromCard = Boolean(control & 0x40000);
    if (fromCard === card.writing) return;
    const increment = Boolean(control & (fromCard ? 8 : 4));
    while (remaining && card.remaining >= 4) {
      if (fromCard) memory(address, 4, fifo(0x0c, 4));
      else fifo(0x0c, 4, memory(address, 4));
      if (increment) address = (address + 4) >>> 0;
      remaining--;
    }
    if (!remaining && (control & 0x8000)) {
      pending = true;
      interrupt(true);
    }
  }
  return {
    service,
    access(offset: number, size: number, value?: number) {
      const writing = value !== undefined;
      if (offset === 0 && size === 4 && !writing) {
        return (start && remaining ? 0x100 : 0) | (pending ? 0x200 : 0);
      }
      if (size !== 4 && !(offset === 0x528 && size === 1)) return;
      switch (offset) {
        case 0x510:
          if (writing) count = value & 0xffff;
          return count;
        case 0x514:
          if (writing) control = value >>> 0;
          return control;
        case 0x518:
          if (writing) {
            if ((value & 0x8000) && !start) {
              if ((control >>> 20 & 31) !== 1 || (control & 3) !== 2 || !(control & 16) || (control & 0x20020)) {
                throw new Error('尚未实现此 DMA5 传输配置');
              }
              address = programmed;
              remaining = count;
            }
            start = value & 0x8000;
            service();
          }
          return start;
        case 0x51c: if (!writing) return pending ? 0x8000 : 0; break;
        case 0x520:
          if (writing && (value & 0x8000)) { pending = false; interrupt(false); }
          return 0;
        case 0x524: if (!writing) return remaining; break;
        case 0x528:
          if (writing) limiter = value & 0xff;
          return limiter;
        case 0x52c:
          if (writing) programmed = value >>> 0;
          return programmed;
      }
    }
  };
}
