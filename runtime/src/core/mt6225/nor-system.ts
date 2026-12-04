import type {HandsetBattery, LcdFrame} from '../handset/devices';
import type {ArmExports} from '../rm303/arm-exports';
// SPDX-License-Identifier: MIT
import {createMt6225Keypad} from './keypad.js';
import {createInterruptController} from './irq.js';
import {createExternalInterrupts} from './eint.js';
import {createGeneralTimers} from './gpt.js';
import {createMt6225Peripherals} from './peripherals.js';
import {createMt6225Panel, snapshotPanel} from './panels.js';
import {createLcdCommandPort} from './lcd.js';
import {createEmptySimController} from './sim.js';
import {createFileSystemNor} from './nor.js';
import {createMt6225Cache} from './cache.js';
import {createTdmaTimer} from './tdma.js';

// Enter the NOR reset vector after the on-chip boot ROM selects BANK0.
// MT6225 EMI Table 25: RM=2 maps NOR at zero, RM=1/3 swaps NOR and RAM.
export async function runNorSystem(board: any, {bytes, wasm, keypad = createMt6225Keypad(), onFrame, onEvents, onPowerReady, onTouchReady,
  powerOnHoldMs = 1000, realTime = false, cycleLimit = 136_000_000, signal, devices, panel}: {bytes: Uint8Array<ArrayBuffer>; wasm: BufferSource; keypad?: any; onFrame?: (frame:LcdFrame & {written:number})=>void;
    onEvents?: (events:string[])=>void; onPowerReady?: (set:(pressed:boolean)=>void)=>void;
    onTouchReady?: (touch:ReturnType<typeof import('./ot708-touch').createOt708Touch>)=>void; powerOnHoldMs?: any; realTime?: any; cycleLimit?: any; signal?: AbortSignal; devices?: NonNullable<Parameters<typeof createMt6225Peripherals>[6]> & {battery?: HandsetBattery; storage?: {norBytes?: Uint8Array}}; panel?: any}) {
  const program = await board.verifyProgram(bytes);
  const rom = new DataView(program.buffer, program.byteOffset, program.byteLength);
  const fileSystemNor = board.flashRegions && createFileSystemNor(program.length, board.flashRegions, [], devices?.storage);
  panel ??= createMt6225Panel(board.panelId);
  const {mmiCallbacks = []} = board;
  const ram = new DataView(new ArrayBuffer(board.ramBytes));
  const internal = new DataView(new ArrayBuffer(88 << 10));
  const system = new DataView(new ArrayBuffer(72 << 10)); // System RAM, §3.8.1
  const uart = ['', '', ''], events = ['从 ' + board.name + ' 外部 NOR 复位向量启动'];
  let nextCallback = 0, assertion: string;
  let remap = 2, pc = 0, fetches = 0, cpu: ArmExports, written = 0;
  let sleeping = false, irqActive = false, sleepCycles = 0;
  const clock = () => fetches + sleepCycles;
  const irq = createInterruptController((asserted: boolean) => {
    irqActive = asserted;
    if (asserted) sleeping = false;
    cpu.set_irq_line(asserted);
  });
  const eint = createExternalInterrupts((asserted) => irq.setSource(0x0b, asserted));
  let autoHeld = powerOnHoldMs > 0, manualHeld = false;
  const powerReleaseAt = powerOnHoldMs * 26000;
  function syncPower() {
    const pressed = autoHeld || manualHeld;
    if (board.powerKey !== undefined) keypad.setKey(board.powerKey, pressed);
    if (board.powerLine !== undefined) eint.setLine(board.powerLine, !pressed);
  }
  syncPower();
  onPowerReady?.((pressed: boolean) => { manualHeld = pressed; syncPower(); });
  if (autoHeld) events.push('长按机身开机键 · ' + powerOnHoldMs + ' 毫秒');
  const touch = board.createTouch?.((high: boolean) => eint.setLine(board.penLine, high));
  if (touch) {
    eint.setLine(board.penLine, true);
    onTouchReady?.(touch);
  }
  const timers = createGeneralTimers(clock, (asserted) => irq.setSource(10, asserted));
  const boardSample = board.sampleChannel as ((channel: number, battery?: HandsetBattery) => number) | undefined;
  const sampleChannel = devices?.sampleChannel ?? (boardSample && ((channel: number) => boardSample(channel, devices?.battery)));
  const peripherals = createMt6225Peripherals(new Uint8Array(16), clock, keypad,
    (i: number, value: number) => { uart[i] += String.fromCharCode(value); }, timers, touch, {...devices, sampleChannel},
    (asserted: boolean) => irq.setSource(13, asserted), transfer, (asserted: boolean) => irq.setSource(5, asserted), (asserted: boolean) => irq.setSource(14, asserted));
  const dsp = board.createDsp?.(transfer);
  const tdma = createTdmaTimer(clock, (source) => irq.pulse(source), () => peripherals.latchRadio(),
    (kind: string, id) => kind === 'dsp' ? dsp?.frameInterrupt() : peripherals.radioEvent(kind, id));
  let sawPanelBus = false;
  const simSwitch = board.createSimSwitch?.();
  const sim = createEmptySimController(clock, (asserted) => irq.setSource(4, asserted));
  const lcd = createLcdCommandPort((command, value, size) => {
    if (!sawPanelBus) {
      sawPanelBus = true;
      events.push('固件首次写入 LCD 并口 · PC 0x' + pc.toString(16));
    }
    panel.transfer(command, value, size);
  }, panel.read, (address) => transfer(address, 2), (active) => irq.setSource(16, active),
    (address, pixel) => transfer(address, 2, pixel));
  let seControl = 0, seSource = 0, seSeed = 0; // MT6225 SE registers, §4.1.2.
  const cache = createMt6225Cache();
  // EMI bank timing and drive-strength registers, Table 20. V1403 also
  // initializes the undocumented +0x78 register at reset with a zero write.
  const emi = new Map([[0, 0x4007], [8, 0x4007], [16, 0x4007], [0x68, 0], [0x70, 0]]);
  // RGU, data sheet §11.3.2. Count 512 periods of the 32 kHz clock per unit.
  let watchdogMode = 1, watchdogLength = 0x7ff, watchdogDeadline = 26_000_000 * 32;
  let nextDeviceTick = 0;
  function restartWatchdog() {
    watchdogDeadline = watchdogMode & 1 ? clock() + (watchdogLength + 1) * 26_000_000 / 64 : Infinity;
  }
  function transfer(raw: number, size: number, value?: number) {
    const address = raw >>> 0, reading = value === undefined;
    cache.observe(address, !reading);
    // APB reads (e.g. popping a UART FIFO) as well as writes can
    // reschedule a device. Refresh its deadline before the next instruction.
    if (address >= 0x78000000 && address < 0x80700000) nextDeviceTick = 0;
    let memory, offset;
    if (address < 0x10000000) {
      const bank1 = address < 0x08000000 ? Boolean(remap & 1) : !(remap & 1);
      memory = bank1 ? ram : rom;
      offset = address & 0x03ffffff; // A25..A1 are the external x16 address lines.
      if (bank1 && offset === board.psramModeOffset && size === 2 && value === 1) {
        events.push('固件配置外部 PSRAM');
        return 0;
      }
      if (!bank1 && offset >= program.length && fileSystemNor) {
        const result = fileSystemNor(offset, size, value);
        if (result !== undefined) return result;
      }
    } else if (address >= 0xa0000000 && address + size <= 0xa0000000 + cache.tcmBytes) {
      memory = internal; offset = address - 0xa0000000;
    } else if (address >= 0x40000000 && address < 0x40000000 + system.byteLength) {
      memory = system; offset = address - 0x40000000;
    } else if ((address >= 0x50000000 && address < 0x50010000) ||
        (address >= 0x60000000 && address <= 0x60310000) ||
        (address >= 0x80300000 && address < 0x80300040) ||
        (address >= 0x80310000 && address < 0x80310200)) {
      const result = dsp ? dsp.access(address, size, value) : peripherals(address, size, value);
      if (result !== undefined) return result;
    } else if (address >= 0x80200000 && address <= 0x802001c4) {
      const result = tdma.access(address - 0x80200000, size, value);
      if (result !== undefined) return result;
    } else if (address >= 0x80700000 && address < 0x80701060) {
      const result = cache.access(address - 0x80700000, size, value);
      if (result !== undefined) return result;
    } else if (address === 0x80000114 && (size === 2 || size === 4)) {
      // SLEEP_CON gates the CPU or AHB clock until an IRQ or reset.
      if (!reading && value & 3) gateClock();
      return 0;
    } else if ((size === 2 || size === 4) && address === 0x801700c0) {
      if (!reading) seControl = value & 15;
      return seControl;
    } else if (!reading && size === 4 && address === 0x801700c8) {
      seSeed = value >>> 0;
      return 0;
    } else if (!reading && size === 4 && address === 0x801700c4) {
      seSource = value >>> 0;
      return 0;
    } else if (reading && size === 4 && (address === 0x801700cc || address === 0x801700d0)) {
      if (seControl & 1) return seSource; // DIS selects the unmodified source word.
      const operation = address === 0x801700d0 ? '解密' : '加密';
      throw new Error('安全引擎' + operation + '尚未实现 · SE_BCON=0x' + seControl.toString(16) +
        ' · SE_BSEED=0x' + seSeed.toString(16));
    } else if ((size === 2 || size === 4) && address === 0x80040000) {
      if (!reading && (value & 0xff00) === 0x2200) {
        const enabling = !(watchdogMode & 1) && (value & 1);
        watchdogMode = value & 31;
        if (enabling || !(watchdogMode & 1)) restartWatchdog();
      }
      return watchdogMode;
    } else if ((size === 2 || size === 4) && !reading && address === 0x80040004) {
      if ((value & 31) === 8) watchdogLength = (value >>> 5) & 0x7ff;
      return 0;
    } else if ((size === 2 || size === 4) && !reading && address === 0x80040008) {
      if ((value & 0xffff) === 0x1971) restartWatchdog();
      return 0;
    } else if (address === 0x80010078 && size === 4 && !reading && !value) {
      return 0;
    } else if (size === 4 && emi.has(address - 0x80010000)) {
      const reg = address - 0x80010000;
      if (!reading) emi.set(reg, value >>> 0);
      return emi.get(reg);
    } else if (address === 0x80010060 && (size === 2 || size === 4)) {
      if (!reading) {
        remap = value & 3;
        if (remap === 0) throw new Error(board.name + ' 请求芯片内部 Boot ROM');
        events.push('EMI 重映射 · RM=' + remap);
      }
      return remap;
    } else if (reading && size === 2 && [0x80000000, 0x80000004, 0x80000008].includes(address)) {
      // Hardware and software revision reset values, CONFG §3.2 register table.
      return address === 0x80000008 ? 0x6225 : 0x8a00;
    } else if (address >= 0x80140000 && address < 0x80140100) {
      const result = sim.access(address - 0x80140000, size, value);
      if (result !== undefined) return result;
    } else if (address === 0x90008104 && simSwitch) {
      return simSwitch.access(size, value);
    } else if (address >= 0x90000000 && address < 0x90010000) {
      return reading ? lcd.read(address - 0x90000000, size) : lcd.write(address - 0x90000000, size, value);
    } else if (address >= 0x80020000 && address < 0x80020200) {
      return (address >= 0x80020100 ? eint : irq).access(address - 0x80020000, size, value);
    } else {
      const result = peripherals(address, size, value);
      // RTC_BBPU (§4.11, KEY_BBPU=43h). With the power key released and no
      // charging source, lowering BBPU removes the PMIC hold signal.
      if (address === 0x80210000 && size === 2 && !reading && value >>> 8 === 0x43 &&
          !(result & 4) && !autoHeld && !manualHeld) throw new Error('固件关闭了整机电源');
      if (result !== undefined) return result;
    }
    if (memory && offset !== undefined && offset + size <= memory.byteLength) {
      if (reading) {
        if (size === 2) return memory.getUint16(offset, true);
        if (size === 4) return memory.getUint32(offset, true);
        return memory.getUint8(offset);
      }
      if (memory !== rom) {
        if (size === 2) return memory.setUint16(offset, value, true);
        if (size === 4) return memory.setUint32(offset, value, true);
        return memory.setUint8(offset, value);
      }
    }
    throw new Error(board.name + ' 未映射的' + (reading ? '读取' : '写入') + ' 0x' + address.toString(16) + ' · ' + size * 8 + ' 位');
  }
  function pollDevices(now: number) {
    timers.poll(now);
    tdma.poll(now);
    if (now >= sim.nextExpiry) sim.poll();
    if (now >= peripherals.uartDma.nextExpiry) peripherals.uartDma.poll(now);
    if (now >= peripherals.rtc.nextExpiry) peripherals.rtc.poll(now);
    if (autoHeld && now >= powerReleaseAt) {
      autoHeld = false;
      syncPower();
      events.push('松开机身开机键');
    }
    if (now >= watchdogDeadline) {
      if (!(watchdogMode & 8)) throw new Error(board.name + ' 看门狗超时复位');
      irq.pulse(19);
      watchdogDeadline = Infinity;
    }
    nextDeviceTick = Math.min(timers.nextExpiry, tdma.nextExpiry, sim.nextExpiry, peripherals.uartDma.nextExpiry,
      peripherals.rtc.nextExpiry, watchdogDeadline, autoHeld ? powerReleaseAt : Infinity);
  }
  function gateClock() {
    sleeping = !irqActive;
    if (sleeping) cpu.yield_run();
  }
  const {instance} = await WebAssembly.instantiate(wasm, {board: {
    read: (a: any, w: number) => transfer(a, w), write: transfer,
    fetch(address: number, size: number) {
      pc = address >>> 0;
      if (nextCallback < mmiCallbacks.length && pc === mmiCallbacks[nextCallback][0]) {
        events.push(mmiCallbacks[nextCallback++][1]);
      }
      // V1403's fatal assertion handler takes the source path in r1 and
      // line in r2. Keep the original failure visible during the later dump.
      if (pc === board.assertionPc && !assertion) {
        const offset = cpu.register(1) >>> 0;
        if (offset < program.length) {
          const tail = program.subarray(offset, offset + 192);
          const end = tail.indexOf(0);
          if (end > 0) {
            const file = new TextDecoder().decode(tail.subarray(0, end));
            if (/^[\w.\\/-]+\.c$/i.test(file)) {
              assertion = '固件断言 · ' + file + ' 第 ' + (cpu.register(2) >>> 0) + ' 行';
              events.push(assertion);
            }
          }
        }
      }
      ++fetches;
      const now = fetches + sleepCycles;
      if (now >= nextDeviceTick) pollDevices(now);
      return transfer(pc, size);
    },
    configure_mmu() {}, wait_for_interrupt: gateClock
  }});
  cpu = instance.exports as ArmExports;
  cpu.start(0, 0, 0, 0, 0);
  const disconnect = keypad.connect(() => Math.floor(clock() * 32768 / 26_000_000), () => irq.pulse(8));
  let reason = '达到诊断时钟周期限额', reported = 0;
  // Group hardware events into short host time slices. A timer per event
  // costs several milliseconds per tick in a browser worker.
  const channel = new MessageChannel();
  let resume: any;
  channel.port1.onmessage = () => resume();
  let sliceStart = performance.now(), sliceTicks = clock();
  try {
    while (clock() < cycleLimit) {
      if (signal?.aborted) { reason = '已停止'; break; }
      if (sleeping) {
        // Advance to the next peripheral event or the end of this slice.
        const next = Math.min(cycleLimit, clock() + 200000, nextDeviceTick,
          Math.ceil(keypad.nextScan * 26_000_000 / 32768));
        sleepCycles += Math.max(0, next - clock());
        pollDevices(clock());
      } else {
        if (!cpu.run(Math.min(50000, cycleLimit - clock()))) { reason = '遇到未实现的指令'; break; }
      }
      keypad.poll();
      if (written !== panel.written) {
        written = panel.written;
        if (onFrame) onFrame(snapshotPanel(panel, board.rotateLcdLeft));
      }
      if (events.length !== reported) { reported = events.length; onEvents?.(events); }
      const elapsed = performance.now() - sliceStart;
      const ahead = realTime ? (clock() - sliceTicks) / 26000 - elapsed : 0;
      if (ahead >= 6 || elapsed >= 6) {
        if (ahead >= 1) {
          await new Promise(resolve => setTimeout(resolve, ahead));
        } else {
          await new Promise(resolve => { resume = resolve; channel.port2.postMessage(0); });
        }
        sliceStart = performance.now();
        sliceTicks = clock();
      }
    }
  } catch (error) { reason = (error instanceof Error ? error.message : String(error)); }
  finally {
    channel.port1.close();
    channel.port2.close();
    disconnect();
  }
  if (onFrame && written !== panel.written) onFrame(snapshotPanel(panel, board.rotateLcdLeft));
  uart.forEach((message, i) => { if (message) events.push('UART' + (i + 1) + ' · ' + message); });
  onEvents?.(events);
  return {events, reason, pc, fetches};
}
