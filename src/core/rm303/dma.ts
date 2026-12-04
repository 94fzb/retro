// SPDX-License-Identifier: MIT
// Four RAP peripheral DMA rings, IRQs 6..9. The driver assigns one
// 1 KiB SDRAM ring per channel and programs a peripheral FIFO address.
export function createDma(lcdTransfer: (source: any, words: any) => any, interrupts: ReturnType<typeof import('./interrupts').createInterrupts>, sdTransfer?: (address: number, halfwords: number, writing: boolean) => boolean) {
  const registers = new Map();
  const blockOffsets = new Set([4, 8, 16, 20, 24, 28, 32, 36, 40, 44, 52]);
  let control = 0;
  const channelBanks = new Set([
    0x20040820, // request selector
    0x20042440, // channel start/stop
    0x20042480, 0x20042500, 0x20042540, 0x20042580,
    0x200425c0, // peripheral port
    0x20042600, // ring base
    0x20042640, 0x20042680, 0x200426c0, 0x20042700,
  ]);
  const setup = new Set([0x20042404, 0x20042408, 0x2004240c, 0x2004241c, 0x20042420, 0x20042428]);
  const sdFifo = 0x20032720;
  const waiting = new Map();
  function advanceSd() {
    for (const [base, request] of waiting) {
      if (!sdTransfer?.(request.address, request.halfwords, request.writing)) continue;
      waiting.delete(base);
      registers.set(base + 8, 0);
      registers.set(base + 44, 0);
      interrupts.raise((base - 0x20040c00) >>> 10);
    }
  }
  function transfer(operation: string, address: number, width: number, value: number) {
    if (width !== 4 || (address & 3)) return;
    // Separate one-shot channels serve FIFO transfers, with one 1 KiB
    // register block and completion interrupt (sources 0..3) per channel.
    if (address >= 0x20040c00 && address < 0x20041c00) {
      const index = (address - 0x20040c00) >>> 10;
      const offset = (address - 0x20040c00) & 1023;
      if (!blockOffsets.has(offset)) return;
      if (operation === 'read') return registers.get(address);
      if (operation !== 'write') return;
      if (offset === 8 && value) {
        const base = address - offset;
        const source = registers.get(base + 20), destination = registers.get(base + 32);
        const words = registers.get(base + 44) + 1;
        if (value === 2 && sdTransfer && (source === sdFifo || destination === sdFifo)) {
          registers.set(address, value);
          waiting.set(base, {address: source === sdFifo ? destination : source, halfwords: words, writing: destination === sdFifo});
          advanceSd();
          return true;
        }
        if (value !== 2 || destination !== 0x20022210 || !lcdTransfer(source, words)) return;
        registers.set(address, 0);
        registers.set(base + 44, 0);
        interrupts.raise(index);
      } else {
        if (offset === 8) { waiting.delete(address - offset); interrupts.clear(index); }
        registers.set(address, value);
      }
      return true;
    }
    if (address >= 0x20040780 && address <= 0x20040788 && operation === 'write') {
      if (address === 0x20040780) control = value;
      else if (address === 0x20040784) control |= value;
      else control &= ~value;
      return true;
    }
    if (address === 0x20040780 && operation === 'read') return control;
    if (address === 0x20040804 || (address >= 0x20040808 && address <= 0x20040814)) {
      if (operation === 'write') { registers.set(address, value); return true; }
      if (operation === 'read') return registers.get(address);
    }
    if (address === 0x20042418) {
      if (operation === 'read') return registers.get(address);
      if (operation !== 'write' || value !== 4) return;
      // The driver drains the final element before stopping a ring.
      // A disconnected serial RX ring has no buffered memory writes.
      for (let offset = 0; offset < 16; offset += 4) {
        // Teardown drains the same ring again after disabling the channel.
        if (registers.get(0x200425c0 + offset) !== 0x20020030) continue;
        const base = registers.get(0x20042600 + offset);
        const count = registers.get(0x20042680 + offset);
        const size = registers.get(0x20042540 + offset);
        if (registers.get(0x20042420) === size &&
            registers.get(0x2004241c) === base + (count - 1) * size) {
          registers.set(address, 0);
          return true;
        }
      }
      return;
    }
    const bank = (address & ~15) >>> 0;
    if (!setup.has(address) && !channelBanks.has(bank)) return;
    if (bank === 0x20042440 && operation === 'write' && value !== 0) {
      // Direction 2 arms reception. With nothing driving the serial RX
      // port, the ring stays at its current position and has no IRQ.
      const port = registers.get(0x200425c0 + (address - bank));
      if (value !== 2 || port !== 0x20020030) return;
    }
    if (operation === 'write') {
      registers.set(address, value);
      return true;
    }
    if (operation === 'read') return registers.get(address);
  }
  transfer.advanceSd = advanceSd;
  return transfer;
}
