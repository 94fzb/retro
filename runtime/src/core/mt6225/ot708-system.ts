import {sha256Digest} from '../sha256';
import type {ArmExports} from '../rm303/arm-exports';
// SPDX-License-Identifier: MIT
import { verifyOt708System } from './ot708.js';
import { createLcdCommandPort } from './lcd.js';
import { createMt6225Panel } from './panels.js';
import { createMt6225Keypad } from './keypad.js';
import { createFileSystemNor, createNorChipPort } from './nor.js';
import { createInterruptController } from './irq.js';
import { createGeneralTimers } from './gpt.js';
import { createExternalInterrupts } from './eint.js';
import { createOt708Touch } from './ot708-touch.js';
import { startOt708Calibration } from './ot708-calibration.js';
import { createOt708FactoryCodePort } from './ot708-factory.js';
import { mapOt708Resources } from './ot708-resources.js';
import { createMt6225Peripherals } from './peripherals.js';

// KN16Z030 after NOR remapping. Its first 1 KiB is still in package form.
// This diagnostic supplies its own stack and
// calls the linked initializers; it does not enter through the reset vector.
export async function traceOt708System({main, sections}: {main: any; sections: any}, wasm: BufferSource, panel = createMt6225Panel(0x9325), keypad = createMt6225Keypad(), onRefresh: (panel: any) => void, onEvents: (events: string[]) => void, {signal, factoryImage = false, hiddenRomBytes, onTouchReady, devices, storage = {}, flashModel = 'TY00680002ADGB', calibration = false}: {signal?: AbortSignal; factoryImage?: boolean; hiddenRomBytes?: Uint8Array; onTouchReady?: (device: ReturnType<typeof createOt708Touch>) => void;
    devices?: Parameters<typeof createMt6225Peripherals>[6]; storage?: {records?: ReturnType<typeof import('./virtual-records').createVirtualRecords>; flashModel?: string; norBytes?: Uint8Array};
    flashModel?: string; calibration?: boolean} = {}) {
  await verifyOt708System(main);
  const base = 0x08020000;
  const rom = new DataView(main.buffer, main.byteOffset, main.byteLength);
  const word = (address: number) => rom.getUint32(address - base, true);
  // KN16Z030's task table row named "MMI" contains the Thumb address of
  // its registration function at +16. It stores a guest callback table
  // through r0 before returning. Observe the callbacks as the OS uses them.
  const mmiRegister = word(0x087a393c + 16) & ~1;
  let mmiInit: number|undefined, mmiMain: number|undefined;
  let componentStop = -1;
  const stopped = new Error('到达独立组件入口');
  // Two MAUI ROMs have the same position-independent stack helpers followed
  // by the same 64 clear bytes at KN16Z030 +0x400. The two local ARM veneers
  // point to these entries. Supply just the ten prefix words for this build.
  const stackHelpers = Uint32Array.of(
    0xe1a0000d, 0xe12fff1e, // return SP
    0xe92d40f0, 0xe1a0700d, 0xe5936000, 0xe1a05000, // save frame, load argument block
    0xe2522004, 0x9a000006, 0xe2866010, 0xe0405102  // remaining arguments go on the new stack
  );
  const linkedHelpers = word(0x0864ee68) === base + 0x3d8 && word(0x0864ee70) === base + 0x3e0 &&
    word(base + 0x400) === 0x84964004 && word(base + 0x43c) === 0xe8bd80f0;
  const caller = 0x0fff0000;
  const stackTop = 0x007fe000;
  const ram = new DataView(new ArrayBuffer(0x800000));
  const sram = new DataView(new ArrayBuffer(0x20000));
  const shared = new DataView(new ArrayBuffer(0xb500));
  const stages: [string, number][] = [
    ['芯片版本检查', word(base + 0x444)],
    ['内存初始化 1', 0x08024b5c],
    ['内存初始化 2', 0x08024b90],
    ['内存初始化 3', 0x08024bc4],
    ['识别 NOR 并初始化原厂闪存驱动', 0x0856445d],
    ['Nucleus 系统初始化', word(base + 0x448)]
  ];
  // Each host call loads its target and uses BLX so the original function
  // returns through LR and selects ARM/Thumb from its linked entry address.
  const stub = new DataView(new ArrayBuffer(320));
  stub.setUint32(0, 0xe59fd058, true); // ldr sp, [pc, #0x58]
  stub.setUint32(96, stackTop, true);
  for (const [i, [, entry]] of stages.entries()) {
    const offset = 4 + i * 12;
    stub.setUint32(offset, 0xe3a00000, true); // mov r0, #0
    stub.setUint32(offset + 4, 0xe59fc000 | (100 + i * 4 - offset - 12), true);
    stub.setUint32(offset + 8, 0xe12fff3c, true); // blx ip
    stub.setUint32(100 + i * 4, i === stages.length - 1 ? caller + 0x100 : entry, true);
  }
  // Nucleus board startup supplies the timer HISR stack before INC_Initialize.
  // The executing build reads these two globals at 0x086839b8. The diagnostic
  // reserves its own 2 KiB within PSRAM above the last scatter-load region.
  const handoff = [
    0xe59f3010, 0xe59f1010, 0xe59f2010, // ldr r3/r1/r2, [pc, #16]
    0xe8830006,                         // stmia r3, {r1,r2}
    0xe59fc00c, 0xe12fff1c,             // ldr ip, [pc, #12]; bx ip
    0xa000796c, 0x007fd000, 0x800, stages.at(-1)![1]
  ];
  handoff.forEach((value, index) => stub.setUint32(0x100 + index * 4, value, true));
  const regions: [number, DataView, boolean][] = [
    [0, ram, true], [0x40000000, shared, true], [0xa0000000, sram, true],
    [base, rom, false], [caller, stub, false]
  ];
  const standalone = sections.find((part: any) => part.name.startsWith('X'));
  // BN16Z030 checks the 8-byte field length at +0x84 and compares the
  // 15-byte marker at +0x998 in the record it has read into RAM.
  const label = new TextDecoder();
  if (!standalone || standalone.length !== 0x9a8 || standalone.length !== rom.getUint32(0x1044, true) ||
      new DataView(standalone.bytes.buffer, standalone.bytes.byteOffset, standalone.length).getUint32(0x84, true) !== 8 ||
      label.decode(standalone.bytes.subarray(0x88, 0x90)) !== standalone.name ||
      label.decode(standalone.bytes.subarray(0x998, 0x9a7)) !== 'MTK_SEC_RO_TAIL') {
    throw new Error('刷机包的只读定制分段与 ROMINFO 不匹配');
  }
  const standaloneBase = rom.getUint32(0x1040, true);
  const standaloneView = new DataView(standalone.bytes.buffer, standalone.bytes.byteOffset, standalone.length);
  regions.push([standaloneBase, standaloneView, false]);
  if (factoryImage) {
    const digest = new Uint8Array(await sha256Digest(standalone.bytes));
    if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !==
        'd2ffb96b2ae26832461d1607ac1f9b8e16f96db520c753ac2ce0145abbfa9e2c') {
      throw new Error('出厂记录适配需要 KN16Z030 配套的 XN16AS37 分段');
    }
  }
  // The package supplies X, but no handset-specific contents for these
  // other NOR slots. A newly erased NOR array reads all bits set.
  const deviceDataBase = rom.getUint32(0x1580, true);
  const deviceDataLength = rom.getUint32(0x1584, true);
  // The two EMI_GEN_flash_mtd tables describe the writable top 8 MiB.
  // Startup reads the chip select at 0x0c000000, then selects its own driver.
  const spansion = flashModel === 'S71WS256NC0BFWAM';
  if (!spansion && flashModel !== 'TY00680002ADGB') throw new Error('未知的 OT-708 闪存型号');
  if (storage.flashModel && storage.flashModel !== flashModel) throw new Error('已保存的虚拟闪存属于另一种芯片');
  storage.flashModel = flashModel;
  const fsBase = 0x0d800000;
  const chipBase = 0x0c000000;
  const geometry = spansion ? 0x087a83b8 : 0x087a8234;
  const pair = word(word(0x0865d1f8) + (spansion ? 4 : 0));
  const ids = [pair & 0xffff, pair >>> 16];
  if (spansion) ids.push(0x2230, 0x2200); // S29WS-N data sheet, Autoselect Addresses.
  const events: string[] = [], chipReads = new Map();
  const fileSystemNor = createFileSystemNor(fsBase,
    [[word(geometry), word(geometry + 4)], [word(geometry + 8), word(geometry + 12)]],
    ids, storage, (command) => events.push('固件已执行 ' + command));
  const hiddenBase = spansion ? chipBase : fsBase + word(geometry) * word(geometry + 4);
  const flashPort = createNorChipPort(chipBase, hiddenBase, ids, hiddenRomBytes,
    () => events.push('固件读取闪存隐藏区 · ' + (hiddenRomBytes ? '本地备份' : '诊断初值为擦除态')));
  const lcd = createLcdCommandPort(panel.transfer, () => {
    const value = panel.read();
    events.push('LCD 并口读回 ' + hex(value));
    return value;
  }, (address) => access(address, 2), undefined, (address, pixel) => access(address, 2, pixel));
  const irq = createInterruptController((asserted) => cpu.set_irq_line(asserted));
  const eint = createExternalInterrupts((active) => irq.setSource(0x0b, active));
  eint.setLine(4, true);
  const touch = createOt708Touch((high) => eint.setLine(4, high));
  onTouchReady?.(touch);
  // MT6225 data sheet table 13 assigns source 0x0a to GPT1/2.
  let fetches = 0;
  const timers = createGeneralTimers(() => fetches, (active) => irq.setSource(0x0a, active));
  // The build identifies pmic6318.c. Its power-on register values still
  // need a handset reference; the diagnostic starts the 16 latches at zero.
  const serial = ['', '', ''];
  const peripherals = createMt6225Peripherals(new Uint8Array(16), () => fetches, keypad,
    (port: number, value: number) => { serial[port] += String.fromCharCode(value); }, timers, touch, devices,
    (active: boolean) => irq.setSource(0x0d, active), access, (active: boolean) => irq.setSource(5, active));
  const factoryCode = createOt708FactoryCodePort(main, factoryImage && {base: standaloneBase, view: standaloneView},
    () => events.push('固件已读完刷机包中的出厂记录 · ' + standalone.name + ' · ' + standalone.length + ' 字节'),
    () => events.push('固件开始写入虚拟设备记录'), storage);
  const readResource = await mapOt708Resources(sections, rom, base, (event: any) => events.push(event), {factoryImage});
  // A copied byte from the still-encoded ROM prefix keeps its address of
  // origin until the CPU consumes it or overwrites that RAM location.
  const calibrationBytes = new Map();
  const study = sections.find((part: any) => part.name.startsWith('S')).bytes;
  const calibrationSource = word(0x08664790) + 0x68;
  const calibrationBlock = new DataView(study.buffer, study.byteOffset + 0x68, 244);
  let copyingCalibration = false;
  let calibrationStart = ram.byteLength, calibrationEnd = 0;
  let pc = 0, nextStage = 0, usedDeviceData = false, assertion: string;
  const hex = (n: any) => '0x' + n.toString(16);
  function access(address: number, size: number, value?: number) {
    address >>>= 0;
    const reading = value === undefined;
    // These four load instructions in the original memcpy only transport
    // bytes. Preserve the packaged representation until a consumer needs a
    // field, then resolve that field through the board's resource mapping.
    if (copyingCalibration && reading && address >= calibrationSource &&
        address + size <= calibrationSource + calibrationBlock.byteLength &&
        (pc === 0x084eda34 || pc === 0x084eda3c || pc === 0x084eda50 || pc === 0x084eda68)) {
      return calibrationBlock[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](address - calibrationSource, true);
    }
    if (address >= 0x0c000000 && address < 0x0e000000) {
      const result = flashPort(address, size, value);
      if (result !== undefined) return result;
    }
    if (address >= fsBase && address < 0x0e000000) {
      const result = fileSystemNor(address, size, value);
      if (result !== undefined) return result;
    }
    if (reading && address >= deviceDataBase && address + size <= deviceDataBase + deviceDataLength * 2) {
      if (!usedDeviceData) {
        events.push('读取出厂刷机包未提供的设备数据 · 擦除态 NOR');
        usedDeviceData = true;
      }
      return 2 ** (8 * size) - 1;
    }
    if (address < calibrationEnd && address + size > calibrationStart) {
      if (reading) {
        let result = 0;
        for (let i = 0; i < size; i++) {
          const origin = calibrationBytes.get(address + i);
          const byte = origin === undefined ? ram.getUint8(address + i) : readResource(origin, 1);
          result += byte * 2 ** (8 * i);
        }
        return result;
      }
      for (let i = 0; i < size; i++) calibrationBytes.delete(address + i);
    }
    if (address >= 0x801700c0 && address <= 0x801700d0) {
      const source = pc === 0x0864ad7c || pc === 0x0864ad80 ? cpu.register(6) >>> 0 : undefined;
      return factoryCode(address - 0x801700c0, size, value, source);
    }
    if (reading && address >= base + rom.byteLength && address < 0x0a000000) {
      const resource = readResource(address, size);
      if (resource !== undefined) return resource;
    }
    if (reading && size === 2 && (address === 0x80000000 || address === 0x80000008)) {
      const version = address === 0x80000008 ? 0x6225 : 0x8a05;
      chipReads.set(address, version);
      return version;
    }
    if (reading && size === 2 && address === 0x8000f018 && pc === 0x084f05c0) {
      events.push('已定位只读定制分段 ' + standalone.name + ' · ' + standalone.length + ' 字节');
      if (factoryImage) {
        events.push('出厂记录诊断 · 虚拟板假定 0x8000f018 的第 15 位为 1');
        return 0x8000;
      }
      throw new Error('固件正在选择定制数据的读取方式，等待核实芯片寄存器 0x8000f018');
    }
    if (address >= 0x90000000 && address < 0x90010000) {
      const offset = address - 0x90000000;
      if (offset === 0x1a && reading) events.push('读取 LCD 并口配置 · ' + hex(address));
      return reading ? lcd.read(offset, size) : lcd.write(offset, size, value);
    }
    if (address >= 0x80020000 && address < 0x80020200) {
      if (address >= 0x80020100) return eint.access(address - 0x80020000, size, value);
      return irq.access(address - 0x80020000, size, value);
    }
    if (address >= 0x50000000 && address < 0x90000000) {
      const result = peripherals(address, size, value);
      if (reading && address === 0x80110004 && pc === 0x0851b1d2) {
        events.push('固件扫描开机键 · ' + (result & 0x40 ? '已松开' : '已按下'));
      }
      if (result !== undefined) return result;
    }
    for (const [start, view, writable] of regions) {
      const offset = address - start;
      if (offset < 0 || offset + size > view.byteLength) continue;
      if (reading) return view[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](offset, true);
      if (writable) return view[('setUint' + size * 8) as 'setUint8' | 'setUint16' | 'setUint32'](offset, value, true);
      break;
    }
    throw new Error('未映射的' + (reading ? '读取 ' : '写入 ') + hex(address));
  }
  const {instance} = await WebAssembly.instantiate(wasm, {board: {
    read: (a: any, size: number) => access(a, size),
    write: (a: any, size: number, value: number) => access(a, size, value),
    fetch(a: number, size: number) {
      pc = a >>> 0;
      fetches++;
      if (pc === componentStop) throw stopped;
      timers.poll(fetches);
      if (pc === mmiRegister + 4) {
        const callbacks = cpu.register(1) >>> 0;
        mmiMain = ram.getUint32(callbacks, true) & ~1;
        mmiInit = ram.getUint32(callbacks + 4, true) & ~1;
        events.push('固件已登记 MMI 界面任务');
      } else if (pc === mmiInit) {
        if (calibration) componentStop = cpu.register(14) & ~1;
        events.push('固件开始初始化 MMI 界面任务');
        mmiInit = undefined;
      } else if (pc === mmiMain) {
        events.push('固件进入 MMI 界面任务主函数');
        mmiMain = undefined;
      }
      if (nextStage < stages.length && pc === (stages[nextStage][1] & ~1)) {
        events.push(stages[nextStage][0] + ' · ' + hex(pc));
        nextStage++;
      }
      if (pc === 0x086839d0) {
        const stack = access(0xa000796c, 4);
        events.push('创建定时器 SYSTEM H · 诊断栈 ' + hex(stack));
      }
      if (pc === 0xa0007ffc) events.push('固件已校验并执行刷机包中的启动例程');
      if (pc === 0x08682b40) events.push('固件开始核对资源分段的版本信息');
      if (pc === 0x08070814) {
        const at = (cpu.register(1) >>> 0) - base;
        if (at >= 0 && at < main.length) {
          const path = label.decode(main.subarray(at, at + 192)).split('\0')[0];
          const file = path.split(/[\\/]/).at(-1);
          if (file && /^[\w.-]+\.c$/i.test(file)) {
            assertion = '固件触发断言 · ' + file + ' 第 ' + (cpu.register(2) >>> 0) + ' 行';
            events.push(assertion);
          }
        }
      }
      if (linkedHelpers && size === 4 && pc >= base + 0x3d8 && pc < base + 0x400) {
        if (pc === base + 0x3d8 && !usedStackHelpers) {
          events.push('调用按两份同代 ROM 核对重建的栈例程');
          usedStackHelpers = true;
        }
        return stackHelpers[(pc - base - 0x3d8) / 4];
      }
      // Track the versioned board parameter copy across the real ARM veneer.
      if (pc === 0x08350724 && cpu.register(14) === 0x086307cd &&
          cpu.register(1) === calibrationSource && cpu.register(2) === calibrationBlock.byteLength &&
          cpu.register(0) === 0x003a6e8c) {
        copyingCalibration = true;
      }
      if (copyingCalibration && pc === 0x086307cc) {
        copyingCalibration = false;
        calibrationStart = 0x003a6e8c;
        calibrationEnd = calibrationStart + calibrationBlock.byteLength;
        for (let i = 0; i < calibrationBlock.byteLength; i++) {
          if (ram.getUint8(calibrationStart + i) !== calibrationBlock.getUint8(i)) {
            throw new Error('原厂硬件参数复制结果与刷机包不符');
          }
          calibrationBytes.set(calibrationStart + i, calibrationSource + i);
        }
        events.push('固件复制 244 字节硬件参数 · 诊断保留 ROM 引用，按需读取');
      }
      if (pc >= base && pc < base + 0x400) throw new Error(assertion || '进入刷机包中仍待还原的系统段头');
      if (pc === caller + 4 + stages.length * 12) throw new Error('内核入口已返回');
      return access(pc, size);
    },
    configure_mmu() {},
    wait_for_interrupt() { throw new Error('等待硬件中断'); }
  }});
  const cpu = instance.exports as ArmExports;
  let usedStackHelpers = false;
  cpu.start(caller, 0, 0, 0, 0);
  const disconnectKeypad = keypad.connect(() => Math.floor(fetches * 32768 / 26_000_000), () => irq.pulse(8));
  let reason, calibrationScreen, displayed = 0, reported = 0;
  try {
    reason = '达到诊断指令限额';
    // Formatting a new Spansion NOR and mounting microSD takes over 128M fetches.
    for (let slice = 0; slice < 544; slice++) {
      if (signal?.aborted) { reason = '已停止'; break; }
      if (!cpu.run(250_000)) { reason = '遇到未实现的指令'; break; }
      keypad.poll();
      if (panel.written !== displayed) {
        onRefresh?.(panel);
        displayed = panel.written;
      }
      if (events.length !== reported) {
        onEvents?.(events);
        reported = events.length;
      }
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }
  catch (error) {
    reason = (error instanceof Error ? error.message : String(error));
    if (error === stopped && calibration) {
      function runUntil(stop: number) {
        componentStop = stop;
        try { cpu.run(2_000_000); } catch (failure) {
          if (failure === stopped) return;
          throw failure;
        }
        throw new Error('原厂校准组件未到达返回点');
      }
      calibrationScreen = startOt708Calibration({cpu, stub, caller, ram, touch, runUntil, read: access});
      reason = '原厂触屏校准组件已启动';
    }
  }
  finally { disconnectKeypad(); }
  if (panel.written) events.push('主系统写入 LCD 像素 · ' + panel.written);
  serial.forEach((message, i) => { if (message) events.push('UART' + (i + 1) + ' · ' + message); });
  return {events, chipReads: [...chipReads], fetches, pc, reason, calibrationScreen};
}
