import test from 'node:test';
import assert from 'node:assert/strict';
import {createCardImage, createSdCard} from '../src/core/handset/sd-card';
import {createMt6225Peripherals} from '../src/core/mt6225/peripherals.js';

test('DMA5 waits for the card, transfers FIFO data, and preserves START until cleared', () => {
  const image = createCardImage();
  const card = createSdCard(image);
  card.command(55, 0); card.command(41, 0);
  card.command(2, 0); card.command(3, 0); card.command(7, 1 << 16);
  const ram = new DataView(new ArrayBuffer(1024));
  const memory = (address: number, size: number, value?: number) => value === undefined
    ? ram.getUint32(address, true) : ram.setUint32(address, value, true);
  let irq: boolean | undefined;
  const board = createMt6225Peripherals(new Uint8Array(16), () => 0, null,
    () => {}, null, null, {sd: card}, () => {}, memory, (active: boolean) => { irq = active; });
  const dma = (offset: number, value?: number) => board(0x80030500 + offset, 4, value);
  const msdc = (offset: number, value?: number) => board(0x802a0000 + offset, 4, value);
  const status = () => board(0x80030000, 4);
  msdc(0, 0x20000);
  dma(0x2c, 256);
  dma(0x14, 0x14801a); // MSDC to incrementing memory, word size, IRQ enabled.
  dma(0x10, 128);
  dma(0x18, 0x8000);
  assert.equal(status(), 0x100);
  assert.equal(dma(0x24), 128);
  msdc(0x28, 0);
  msdc(0x24, 0x891); // Read the boot sector.
  assert.equal(dma(0x24), 0);
  assert.equal(dma(0x18), 0x8000);
  assert.equal(irq, true);
  assert.equal(status(), 0x200);
  assert.deepEqual(new Uint8Array(ram.buffer, 256, 512), image.slice(0, 512));
  dma(0x20, 0x8000);
  assert.equal(irq, false);
  assert.equal(status(), 0);
  dma(0x18, 0);
  assert.equal(dma(0x18), 0);

  dma(0x14, 0x100016); // Incrementing memory to MSDC.
  ram.setUint32(256, 0x12345678, true);
  msdc(0x28, 1024);
  msdc(0x24, 0x898); // A command can also precede DMA START.
  dma(0x18, 0x8000);
  assert.equal(new DataView(image.buffer).getUint32(1024, true), 0x12345678);
  assert.equal(card.remaining, 0);
  assert.equal(status(), 0);
});
