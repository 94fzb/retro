// SPDX-License-Identifier: MIT
// Physical chip-select 0. NOLO identifies the x16 Samsung K5G1257ATM while
// running its probe from internal RAM. The flash container stores chip offsets.
export function createNor(view: DataView, changed: (at: number, value1: number) => void) {
  let mode = 'array', unlock = 0;
  let protectionBase: number, protectionCycles = 0;
  const protectedBlocks = new Set();
  // MCUSW's storage driver passes a byte length of 0x20000 when it
  // requests an erase from this x16 part.
  const sectorSize = 0x20000;
  const sectorOf = (address: number) => address - address % sectorSize;
  // Guest-cycle timing. Keep the NOR busy long enough for the driver's
  // initial DQ7 poll and allow the foreground scheduler to suspend an erase.
  const eraseCycles = 23520000; // Model a 100 ms sector erase at 235.2 MHz.
  let erase: any, toggle = 0;
  let bufferStart: number, bufferCount: number;
  const bufferWords: number[] = [];
  function stageBuffer(address: number, value: number) {
    if (mode === 'count') {
      if (address !== bufferStart || value > 255) return;
      bufferCount = value + 1;
      mode = 'data';
    } else if (mode === 'data') {
      if (address !== bufferStart + bufferWords.length * 2) return;
      bufferWords.push(value);
      if (bufferWords.length === bufferCount) mode = 'confirm';
    } else {
      const last = bufferStart + (bufferCount - 1) * 2;
      if (value !== 0x29 || (address !== last && address !== bufferStart)) return;
      if (last + 2 > view.byteLength || sectorOf(last) !== sectorOf(bufferStart) || protectedBlocks.has(sectorOf(bufferStart))) return;
      for (let i = 0; i < bufferWords.length; i++) {
        const at = bufferStart + 2 * i;
        const old = view.getUint16(at, true);
        const word = old & bufferWords[i];
        if (word !== old) {
          view.setUint16(at, word, true);
          changed(at, 2);
        }
      }
      mode = 'array';
    }
    return true;
  }
  function transfer(operation: string, address: number, width: number, value: number, now: number) {
    if (erase && now >= erase.deadline) {
      const sector = new Uint8Array(view.buffer, view.byteOffset + erase.base, sectorSize);
      if (sector.some(byte => byte !== 0xff)) {
        sector.fill(0xff);
        changed(erase.base, sectorSize);
      }
      erase = undefined;
    }
    if (erase && erase.deadline !== Infinity) {
      if (operation === 'read' && width === 2 && sectorOf(address) === erase.base) {
        toggle ^= 0x40;
        return toggle | 8; // DQ7 low, DQ6 toggles, DQ3 sector erase active.
      }
      if (operation === 'write' && width === 2) {
        if (value === 0xb0) {
          erase.remaining = erase.deadline - now;
          erase.deadline = Infinity;
        } else if (value !== 0xf0) return;
        return true;
      }
    } else if (erase && operation === 'write' && width === 2 && value === 0x30 && mode === 'array' && !unlock) {
      erase.deadline = now + erase.remaining;
      return true;
    }
    if (operation === 'write') {
      if (width !== 2 || (address & 1) || address + width > view.byteLength) return;
      // A word containing a reset opcode is ordinary payload in the data phase.
      if (mode === 'data' || mode === 'count' || mode === 'confirm') return stageBuffer(address, value);
      if (value === 0xff || value === 0xf0) {
        mode = 'array';
        unlock = 0;
        protectionCycles = 0;
        return true;
      }
      // AMD-compatible six-cycle sector erase. Only the final sector
      // confirm changes the machine's private flash image.
      const word = (address >>> 1) & 0x7ff;
      if (mode.startsWith('erase-')) {
        if (mode === 'erase-aa' && word === 0x555 && value === 0xaa) mode = 'erase-55';
        else if (mode === 'erase-55' && word === 0x2aa && value === 0x55) mode = 'erase-confirm';
        else if (mode === 'erase-confirm' && value === 0x30) {
          const base = sectorOf(address);
          if (erase || protectedBlocks.has(base) || base + sectorSize > view.byteLength) return;
          erase = { base, deadline: now + eraseCycles };
          toggle = 0;
          mode = 'array';
        } else return;
        return true;
      }
      // Samsung x16 block protection uses three 60h cycles. MCUSW supplies
      // the block base twice, then changes word-address pins A6/A1/A0.
      if (value === 0x60 && mode === 'array') {
        if (!protectionCycles && !(address & 0xfff)) {
          protectionBase = address;
          protectionCycles = 1;
          return true;
        }
        if (protectionCycles === 1 && address === protectionBase) {
          protectionCycles = 2;
          return true;
        }
        if (protectionCycles === 2 && (address === protectionBase + 4 || address === protectionBase + 0x84)) {
          if (address === protectionBase + 4) protectedBlocks.add(sectorOf(protectionBase));
          else protectedBlocks.delete(sectorOf(protectionBase));
          protectionCycles = 0;
          return true;
        }
      }
      protectionCycles = 0;
      if (word === 0x555 && value === 0xaa) { unlock = 1; return true; }
      if (unlock === 1 && word === 0x2aa && value === 0x55) { unlock = 2; return true; }
      if (unlock === 2 && word === 0x555 && value === 0x80) {
        unlock = 0;
        mode = 'erase-aa';
        return true;
      }
      if (unlock === 2 && value === 0x25) {
        bufferStart = address;
        bufferWords.length = 0;
        unlock = 0;
        mode = 'count';
        return true;
      }
      // The normal burst-read configuration is encoded in the word address.
      if (unlock === 2 && value === 0xc0) {
        mode = 'array';
        unlock = 0;
        return true;
      }
      if ((address === 0 || (unlock === 2 && word === 0x555)) && value === 0x90) {
        mode = 'id';
        unlock = 0;
        return true;
      }
      return;
    }
    if (mode === 'id' && operation === 'read' && width === 2) {
      if ((address & 0xfff) === 4) return Number(protectedBlocks.has(sectorOf(address)));
      if (address === 0) return 0x00ec;
      if (address === 2) return 0x220c;
      return 0xffff;
    }
    if (mode !== 'array') return;
    if (address + width > view.byteLength) return 0xffffffff;
    if (width === 2) return view.getUint16(address, true);
    if (width === 4) return view.getUint32(address, true);
    return view.getUint8(address);
  }
  transfer.isPlainArray = () => mode === 'array' && !erase;
  // The status/toggle bits and the eventual erase affect only that sector.
  // Every command write invalidates the board's cached NOR translations.
  transfer.isArrayPage = (address: number) => mode === 'array' && (!erase || sectorOf(address) !== erase.base);
  return transfer;
}
