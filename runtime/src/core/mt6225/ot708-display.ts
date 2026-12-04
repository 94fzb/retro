import type {ArmExports} from '../rm303/arm-exports';
// SPDX-License-Identifier: MIT
import { createLcdCommandPort } from './lcd.js';
import { verifyOt708System } from './ot708.js';

// Addresses in the KN16Z030 link image. A different MAUI build can put the
// panel callbacks elsewhere even when its version string remains identical.
const systemBase = 0x08020000;
const fillEntry = 0x08511cd9;

export async function createOt708DisplayProbe(main: Uint8Array<ArrayBuffer>, wasm: BufferSource, onWord: any) {
  await verifyOt708System(main);
  const code = new DataView(main.buffer, main.byteOffset, main.byteLength);
  const ram = new DataView(new ArrayBuffer(0x10000));
  const lcd = createLcdCommandPort(onWord);
  const stack = 0xf000;
  // The diagnostic caller only sets the AAPCS stack and interworks into
  // Thumb. All panel commands and the pixel loop come from the supplied ROM.
  const caller = 0x100;
  const returned = caller + 8;
  ram.setUint32(caller, 0xe59fd004, true);      // ldr sp, [pc, #4]
  ram.setUint32(caller + 4, 0xe12fff3c, true);  // blx ip
  ram.setUint32(caller + 12, stack, true);
  // Load ip without consuming an argument register.
  ram.setUint32(caller - 4, 0xe59fc00c, true);
  ram.setUint32(caller + 16, fillEntry, true);

  function load(view: DataView, offset: number, size: number) {
    if (size === 4) return view.getUint32(offset, true);
    if (size === 2) return view.getUint16(offset, true);
    return view.getUint8(offset);
  }
  let fetched = 0;
  function read(address: number, size: number) {
    address >>>= 0;
    if (address >= 0x90000000 && address < 0x90010000) return lcd.read(address - 0x90000000, size);
    if (address >= systemBase && address + size <= systemBase + main.length) return load(code, address - systemBase, size);
    if (address + size <= ram.byteLength) return load(ram, address, size);
    throw new Error('未映射的读取 0x' + address.toString(16));
  }
  const done = new Error('driver returned');
  const board = {
    read,
    fetch(address: number, size: number) {
      if (address === returned) throw done;
      fetched++;
      return read(address, size);
    },
    write(address: number, size: number, value: number) {
      address >>>= 0;
      if (address >= 0x90000000 && address < 0x90010000) return lcd.write(address - 0x90000000, size, value);
      if (address + size > ram.byteLength) throw new Error('未映射的写入 0x' + address.toString(16));
      if (size === 4) ram.setUint32(address, value, true);
      else if (size === 2) ram.setUint16(address, value, true);
      else ram.setUint8(address, value);
    },
    configure_mmu() {},
    wait_for_interrupt() { throw new Error('显示驱动正在等待中断'); },
  };
  const {instance} = await WebAssembly.instantiate(wasm, {board});
  const cpu = instance.exports as ArmExports;
  return function fill(xEnd: number, yEnd: number, rgb565: number) {
    if (![xEnd, yEnd, rgb565].every(Number.isInteger) || xEnd < 0 || xEnd >= 240 ||
        yEnd < 0 || yEnd >= 320 || rgb565 < 0 || rgb565 > 0xffff) throw new RangeError('LCD 探针参数越界');
    ram.setUint32(stack, rgb565, true);
    cpu.start(caller - 4, 0, 0, xEnd, yEnd);
    fetched = 0;
    try {
      if (!cpu.run(1024 + 100 * (xEnd + 1) * (yEnd + 1))) throw new Error('遇到未实现的指令');
    } catch (error) {
      if (error === done) return fetched;
      throw error;
    }
    throw new Error('显示驱动超出指令限额');
  };
}
