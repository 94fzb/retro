import {sha256Digest} from '../sha256';
import type {ArmExports} from '../rm303/arm-exports';
// SPDX-License-Identifier: MIT
import { createMt6225Keypad } from './keypad.js';
import { createUart } from './uart.js';

// Run the V005 loader's C entry after its scatter-load stage. Reset vectors
// and the first KiB of both B and K are still in PACKFLS storage format.
export async function traceOt708Loader({boot, main}: {boot: any; main: any}, wasm: BufferSource, keypad = createMt6225Keypad()) {
  const hash = new Uint8Array(await sha256Digest(boot));
  if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !==
      'db363e80e62189aa2904839c2b2d77f3326c0c660180d06bc1a97a5801d347f8') {
    throw new Error('此引导程序诊断适用于 BN16Z030');
  }
  const flash = new DataView(boot.buffer, boot.byteOffset, boot.length);
  const system = new DataView(main.buffer, main.byteOffset, main.length);
  const externalBase = 0x08000000, internalBase = 0xa0000000;
  const external = new DataView(new ArrayBuffer(8 << 20));
  const internal = new DataView(new ArrayBuffer(128 << 10));
  // Initialised regions from V005's own linker table: load address, execution
  // address, byte length. Zero-initialised areas use the fresh RAM buffers.
  for (const [table, target, base] of [
    [0x2764, external, externalBase], [0x278c, internal, internalBase], [0x27a0, internal, internalBase],
  ] as const) {
    const src = flash.getUint32(table, true), dst = flash.getUint32(table + 4, true);
    const length = flash.getUint32(table + 8, true);
    new Uint8Array(target.buffer, dst - base, length).set(boot.subarray(src, src + length));
  }
  // Supply a diagnostic stack and enter the Thumb function via normal ARM
  // interworking. This caller lives outside the firmware's linked IRAM area.
  const caller = 0x10000;
  internal.setUint32(caller, 0xe59fd004, true); // ldr sp, [pc, #4]
  internal.setUint32(caller + 4, 0xe59fc004, true); // ldr ip, [pc, #4]
  internal.setUint32(caller + 8, 0xe12fff1c, true); // bx ip
  internal.setUint32(caller + 12, externalBase + 0xff00, true);
  internal.setUint32(caller + 16, 0x22b9, true);
  let uart = '', pc = 0, fetches = 0, watchdogRestarts = 0;
  const uart1 = createUart((byte) => { uart += String.fromCharCode(byte); });
  function transfer(address: number, size: number, value?: number) {
    address >>>= 0;
    const writing = value !== undefined;
    if (address >= 0x80130000 && address <= 0x8013004c) {
      const result = uart1(address - 0x80130000, size, value);
      if (result !== undefined) return result;
    }
    if (address >= 0x80110000 && address <= 0x80110010) {
      const result = keypad.access(address - 0x80110000, size, value);
      if (result !== undefined) return result;
    }
    // RGU WDT_RESTART, data sheet §11.3.2. V005 issues a word store to
    // this 16-bit register. Its power-on timeout exceeds this bounded trace.
    if (address === 0x80040008 && writing && (size === 2 || size === 4)) {
      if ((value & 0xffff) === 0x1971) watchdogRestarts++;
      return;
    }
    let memory, offset;
    if (address + size <= boot.length && !writing) { memory = flash; offset = address; }
    else if (address >= 0x20000 && address + size <= 0x20000 + main.length && !writing) {
      memory = system; offset = address - 0x20000;
    } else if (address >= externalBase && address + size <= externalBase + external.byteLength) {
      memory = external; offset = address - externalBase;
    } else if (address >= internalBase && address + size <= internalBase + internal.byteLength) {
      memory = internal; offset = address - internalBase;
    } else throw new Error('未映射的' + (writing ? '写入' : '读取') + ' 0x' + address.toString(16));
    if (writing) memory[('setUint' + size * 8) as 'setUint8' | 'setUint16' | 'setUint32'](offset, value, true);
    else return memory[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](offset, true);
  }
  const {instance} = await WebAssembly.instantiate(wasm, {board: {
    read: (address: number, size: number) => transfer(address, size),
    write: (address: number, size: number, value: number) => transfer(address, size, value),
    fetch(address: number, size: number) { pc = address >>> 0; fetches++; return transfer(address, size); },
    configure_mmu() {},
    wait_for_interrupt() { throw new Error('等待中断'); },
  }});
  const cpu = instance.exports as ArmExports;
  cpu.start(internalBase + caller, 0, 0, 0, 0);
  let reason;
  try { reason = cpu.run(1_000_000) ? '达到指令限额' : '未实现的指令'; }
  catch (error) { reason = (error instanceof Error ? error.message : String(error)); }
  return {uart, pc, fetches, reason, watchdogRestarts};
}
