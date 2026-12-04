// SPDX-License-Identifier: MIT
// The RAP pin table groups GENIO 0..77 into three 32-bit ports. Each bank
// has output, direction and control latches with separate set/clear aliases.
import { createKeypad } from './keypad.js';

export type KeypadRead =
  | {type: 'contacts'; column: number; rows: number; sidePins: number}
  | {type: 'interrupt'; pin: number};

export function createGpio(port2Inputs: ReturnType<typeof import('./cbus').createCbus>['port2Inputs'],
  interrupts: ReturnType<typeof import('./interrupts').createInterrupts>, sdInserted = false,
  onKeypadRead?: (read: KeypadRead) => void) {
  const mux = new Uint32Array(11);
  const banks = Array.from({ length: 4 }, () => ({
    output: 0, direction: 0, control: 0, enabled: 0, events: 0, eventMask: 0, triggerA: 0, triggerB: 0,
  }));
  const keypad = createKeypad(), keyBank = banks[1];
  const scans = new Uint32Array(4);
  let lastColumn = 0;
  // RM-303 schematic sheets 4, 6 and 7. Two grounded music switches use
  // dedicated pulled-up inputs. Rewind is part of the scanned matrix.
  const play = 1 << 6, forward = 1 << 15;
  const sideMask = play | forward;
  let released = sideMask;
  function readContacts() {
    const side = (released & keyBank.direction) | (keyBank.output & ~keyBank.direction);
    return (side & sideMask) | keypad.rows(keyBank.direction, keyBank.output);
  }
  let contacts = readContacts();
  // RetuInt is port 2 input 10. MCUSW selects its active-high level
  // trigger and dispatches AVilma's unmasked IDR bits on RAP IRQ 216.
  const retuBank = banks[2], retuPin = 1 << 10;
  let retuHigh = false;
  function updateRetuIrq() {
    if (retuHigh && (retuBank.triggerB & ~retuBank.triggerA & retuBank.eventMask & retuPin))
      retuBank.events |= retuPin;
    if (retuBank.enabled && (retuBank.events & retuBank.eventMask & retuPin)) interrupts.raise(216);
    else interrupts.clear(216);
  }
  function updateKeyIrq() {
    const pending = keyBank.enabled ? keyBank.events & keyBank.eventMask : 0;
    if (pending & (63 | play)) interrupts.raise(200);
    else interrupts.clear(200);
    if (pending & forward) interrupts.raise(205);
    else interrupts.clear(205);
  }
  function sampleContacts() {
    const next = readContacts();
    const falling = contacts & ~next & ~keyBank.triggerB;
    const rising = ~contacts & next & keyBank.triggerB & sideMask;
    keyBank.events |= (falling | rising) & keyBank.triggerA & keyBank.eventMask;
    contacts = next;
    updateKeyIrq();
  }
  function transfer(operation: string, offset: number, width: number, value: number) {
    if (width !== 4 || (offset & 3)) return;
    if (offset < 0xb0) {
      const index = offset >>> 4, alias = offset & 15;
      if (operation === 'read' && alias === 0) return mux[index];
      if (operation !== 'write') return;
      if (alias === 0) mux[index] = value;
      else if (alias === 4) mux[index] |= value;
      else if (alias === 8) mux[index] &= ~value;
      else return;
      return true;
    }
    if (offset >= 0x140 && offset < 0x240) {
      const bank = banks[(offset - 0x140) >>> 6];
      switch (offset & 63) {
        case 4:
          if (operation === 'write') { bank.enabled = value; break; }
          if (operation === 'read') return bank.enabled;
          return;
        case 8:
          if (operation === 'read') {
            if (bank === keyBank) {
              const column = (~(bank.direction | bank.output) >>> 7) & 15;
              if (column !== lastColumn && column && !(column & (column - 1))) scans[31 - Math.clz32(column)]++;
              lastColumn = column;
              onKeypadRead?.({type: 'contacts', column, rows: ~contacts & 63, sidePins: contacts & sideMask});
            }
            const input = bank === retuBank ? port2Inputs(mux[10], bank.output) | (retuHigh ? retuPin : 0) : 0;
            const pins = ((bank.output & bank.direction) | (input & ~bank.direction)) >>> 0;
            // Socket switch CD drives MMC_CMT[15], GENIO46.
            return bank === keyBank ? ((pins & ~(63 | sideMask)) | contacts | (sdInserted ? 1 << 14 : 0)) >>> 0 : pins;
          }
          return;
        case 12:
          if (operation === 'write') { bank.eventMask = value; break; }
          if (operation === 'read') return bank.eventMask;
          return;
        case 0x3c:
          if (operation === 'read') {
            const pending = bank.events & bank.eventMask;
            const pin = pending ? 31 - Math.clz32(pending & -pending) : 0xffffffff;
            if (bank === keyBank && pending) onKeypadRead?.({type: 'interrupt', pin});
            return pin;
          }
          return;
        case 0x20:
          // MCUSW acknowledges the GENIO event after the pin callback.
          if (operation !== 'write') return;
          bank.events &= ~value;
          break;
        case 0x10: case 0x14:
        case 0x28: case 0x2c:
        case 0x34: case 0x38: {
          if (operation !== 'write') return;
          const register = offset & 63;
          const latch = register <= 0x14 ? 'eventMask' : register <= 0x2c ? 'triggerA' : 'triggerB';
          const set = register === 0x10 || register === 0x28 || register === 0x34;
          bank[latch] = (set ? bank[latch] | value : bank[latch] & ~value) >>> 0;
          break;
        }
        default: return;
      }
      if (bank === keyBank) updateKeyIrq();
      if (bank === retuBank) updateRetuIrq();
      return true;
    }
    if (offset < 0xb0 || offset >= 0x140) return;
    const group = (offset - 0xb0) >>> 4;
    const bank = banks[group % 3];
    const latch = (['output', 'direction', 'control'] as const)[Math.floor(group / 3)];
    const alias = offset & 15;
    // The accessory probe uses read/OR/write on the output set alias and
    // writes individual masks to the clear alias during its pin scan.
    if (operation === 'read' && (alias === 0 || (alias === 4 && latch === 'output'))) return bank[latch];
    if (operation !== 'write') return;
    if (alias === 0) bank[latch] = value;
    else if (alias === 4) bank[latch] = (bank[latch] | value) >>> 0;
    else if (alias === 8) bank[latch] = (bank[latch] & ~value) >>> 0;
    else return;
    if (bank === keyBank && latch !== 'control') sampleContacts();
    return true;
  }
  return {
    transfer,
    setRetuInterrupt(high: boolean) {
      retuHigh = high;
      updateRetuIrq();
    },
    keyScans(key: string) { const column = keypad.column(key); return column === undefined ? undefined : scans[column]; },
    setKey(key: string, down: boolean) {
      if (key === 'PlayPause' || key === 'Next') {
        const mask = key === 'PlayPause' ? play : forward;
        released = down ? released & ~mask : released | mask;
      } else if (!keypad.setKey(key, down)) return false;
      sampleContacts();
      return true;
    },
  };
}
