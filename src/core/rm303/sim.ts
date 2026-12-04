// SPDX-License-Identifier: MIT
import type {HandsetSim} from '../handset/devices';
import type {createInterrupts} from './interrupts';
// RAP SIM serial port. TX threshold and RX threshold are separate IRQs.
// The firmware switches the direction pin after sending the last byte.
export function createSimPort(card: HandsetSim, interrupts: ReturnType<typeof createInterrupts>) {
  let control = 0, lines = 0, timing = 0, mode = 0, threshold = 0;
  let tx: number[] = [], rx: number[] = [], readIndex = 0, awaitingReset = false;
  function updateRx() {
    if (rx.length > threshold) interrupts.raise(146);
    else interrupts.clear(146);
  }
  return function transfer(operation: string, offset: number, width: number, value: number) {
    if (width !== 4) return;
    if (operation === 'read') {
      switch (offset) {
        case 4: return control;
        case 12: return timing;
        case 16: return mode;
        case 28: return 4; // Transmitter shift register empty
        case 32: {
          const byte = rx.shift();
          if (byte !== undefined) readIndex = (readIndex + 1) & 31;
          updateRx();
          return byte ?? 0;
        }
        case 36: return readIndex;
        case 44: return (readIndex + Math.min(rx.length, 31)) & 31;
      }
    } else if (operation === 'write') {
      switch (offset) {
        case 4: control = value & 0x7f; break;
        case 8:
          for (let bit = 0; bit < 5; bit++) if (value & (1 << bit)) interrupts.clear(143 + bit);
          if (awaitingReset && (lines & 3) === 3 && value === 31) {
            awaitingReset = false;
            rx = card.reset();
            readIndex = 0;
            updateRx();
          }
          break;
        case 12: timing = value; break;
        case 16:
          mode = value & ~0x38;
          if (value & 0x38) { tx = []; readIndex = 0; interrupts.clear(147); }
          break;
        case 20: threshold = value & 31; updateRx(); break;
        case 40:
          tx.push(value & 255);
          if ((lines & 128) && !(mode & 2) && tx.length >= threshold + 1) interrupts.raise(147);
          break;
        case 48:
          if (value & 2) awaitingReset = true;
          lines |= value;
          break;
        case 52:
          lines &= ~value;
          if (value & 2) { tx = []; rx = []; updateRx(); }
          if ((value & 128) && tx.length) {
            interrupts.clear(147);
            rx.push(...card.exchange(tx));
            tx = [];
            updateRx();
          }
          break;
        default: return;
      }
      return true;
    }
  };
}
