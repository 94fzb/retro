// SPDX-License-Identifier: MIT
import { createB2psi } from './b2psi.js';
import { createAuxAdc } from './auxadc.js';
import { createAudioFrontEnd } from './afe.js';
import { createDspIdma } from './dsp-idma.js';
import { createBasebandFrontEnd } from './bfe.js';
import { createBasebandParallel, createBasebandSerial } from './bsi.js';
import { createMsdc } from './msdc.js';
import { createMsdcDma } from './msdc-dma.js';
import { createRtc } from './rtc.js';
import { createUartDma } from './uart-dma.js';
import { createUart } from './uart.js';
// MT6225 APB map (data sheet table 5). These are the configuration,
// GPIO and DSP upload ports reached before panel initialization.
interface BoardDevices {
  sd?: import('../handset/devices').HandsetSd;
  sampleChannel?: (channel: number) => number;
  analogRevision?: number;
  onRadioWord?: (address: number, word: number, bits: number) => void;
  onRadioPins?: (pins: number) => void;
  onAfc?: (value: number) => void;
}

export function createMt6225Peripherals(pmicRegisters: Uint8Array<ArrayBuffer>, cpuTicks: () => number, keypad: ReturnType<typeof import('./keypad').createMt6225Keypad>, onTransmit: (i: number, value: number) => any, timers: any, touch: any, devices: BoardDevices | undefined, sdIrq: ((active: boolean) => void) | undefined, dmaMemory: any, dmaIrq: (active: boolean) => void, rtcIrq?: (active: boolean) => void) {
  const pmic = createB2psi(pmicRegisters);
  const adc = createAuxAdc(devices?.sampleChannel);
  const frontEnd = createBasebandFrontEnd();
  const audioFrontEnd = createAudioFrontEnd(devices?.analogRevision);
  const radio = createBasebandSerial(devices?.onRadioWord);
  const radioPins = createBasebandParallel(devices?.onRadioPins);
  const serial = new Map([0x80130000, 0x80180000, 0x801b0000].map((base, i) =>
    [base, createUart((value) => onTransmit(i, value))]));
  const gpio = new Uint16Array(32);
  // Initializer-accessible configuration latches. Command aliases and
  // read-to-clear registers are handled separately below.
  const registers = new Map([
    [0x80000110, 0], [0x80000118, 0x383], // CLK_CON and MCUCLK_CON, section 11.2
    [0x8016000c, 0], [0x80150000, 0], [0x8015000c, 0], // Alerter and PWM
    [0x80040000, 1], [0x80040018, 0xfff], // RGU watchdog
    [0x802001c0, 0], [0x802001c4, 0], [0x80200164, 0], // ADC sample events
    [0x8021004c, 0], [0x80500700, 0],
    [0x80500300, 0], [0x80500408, 0], // BBRX_AC_CON, BBTX_AC_CON2 (section 12.2)
    [0x80210050, 0], [0x80210054, 0], // RTC power keys
    [0x80210058, 0],
    [0x80200150, 0], [0x80200154, 0], [0x80200158, 0],
    [0x8020015c, 0], [0x80200160, 0], // TDMA event enables
    [0x80200220, 0], // SM_FM_DURATION
    [0x801c0008, 0], [0x801c0014, 0], // PMIC serial clock and chip-select timing
    [0x80000700, 0], [0x80070010, 0], [0x80070048, 0]
  ]);
  const pwmLimits = new Map([[0x80150004, 0x1fff], [0x80150008, 0], [0x80150010, 0x1fff], [0x80150014, 0]]);
  let sdPending = false, uartPending = false;
  const uartPorts = [...serial.values()];
  const uartDma = createUartDma(cpuTicks, dmaMemory, onTransmit, (port: number) => uartPorts[port].characterCycles(), (active: boolean) => {
    uartPending = active; dmaIrq?.(sdPending || uartPending);
  });
  const channelLimiters = new Uint8Array(14);
  const msdc = createMsdc(devices?.sd, sdIrq);
  const sdDma = createMsdcDma(devices?.sd, msdc, dmaMemory, (active) => { sdPending = active; dmaIrq?.(sdPending || uartPending); });
  const rtc = createRtc(cpuTicks, rtcIrq);
  const dspIdma = createDspIdma();
  let dspClockSelect = 3;
  // APC_CON and AFC_CON/AFC_PUPER, tables 50–51. The RF initializer
  // configures the control mode before it schedules any converter events.
  let apcControl = 2, afcControl = 0, afcPowerPeriod = 255;
  const afcStaged = new Uint16Array(4), afcActive = new Uint16Array(4);
  let txAnalogControl = 0, txAnalogBias = 0;
  let rtcBbpu = 0, rtcPdn2 = 0, frequencyCount = 0, measurementComplete = false;
  function transfer(address: number, size: number, value?: number) {
    const writing = value !== undefined;
    if (size === 2 && pwmLimits.has(address)) {
      // PWM1/2 COUNT and THRES are thirteen-bit registers (MT6225 §4.3).
      if (writing) pwmLimits.set(address, value & 0x1fff);
      return pwmLimits.get(address);
    }
    if (address >= 0x80270000 && address <= 0x8027002c) return adc.access(address - 0x80270000, size, value);
    if ((address >= 0x80400000 && address <= 0x804000f0) ||
        (address >= 0x80500100 && address <= 0x8050020c) || address === 0x80500004) {
      return audioFrontEnd(address, size, value);
    }
    if (address >= 0x80030100 && address < 0x80030f00 && (address & 255) === 0x28 &&
        (size === 1 || size === 4)) {
      const channel = ((address - 0x80030100) >>> 8);
      if (writing) channelLimiters[channel] = value;
      return channelLimiters[channel];
    }
    if (address >= 0x80410000 && address <= 0x804100b4) {
      return frontEnd(address - 0x80410000, size, value);
    }
    if (size === 2) {
      if (address === 0x80500400) {
        if (writing) {
          if (value & 0x4000) throw new Error('BBTX 发射滤波器请求 RC 校准');
          txAnalogControl = value & 0x7fff;
        }
        return txAnalogControl;
      }
      if (address === 0x80500404) {
        if (writing) txAnalogBias = value & 0x1fff;
        return txAnalogBias;
      }
      if (address === 0x802500e0) {
        if (writing) apcControl = value & 3;
        return apcControl;
      }
      if (address === 0x80240000) {
        if (writing) afcControl = value & 15;
        return afcControl;
      }
      if (address >= 0x80240004 && address <= 0x80240010 && address % 4 === 0) {
        const index = (address - 0x80240004) / 4;
        const bank = afcControl & (writing ? 4 : 8) ? afcActive : afcStaged;
        if (writing) bank[index] = value;
        return bank[index];
      }
      if (address === 0x80240014) {
        if (writing) afcPowerPeriod = value & 0x1fff;
        return afcPowerPeriod;
      }
    }
    if (address === 0x8000011c && size === 2) {
      if (writing) dspClockSelect = value & 7;
      return dspClockSelect;
    }
    if (address >= 0x80220000 && address <= 0x80220190) {
      return radio.access(address - 0x80220000, size, value);
    }
    if (address >= 0x80230000 && address <= 0x80230098) {
      return radioPins.access(address - 0x80230000, size, value);
    }
    if (address === 0x80030000 && size === 4 && !writing) {
      return (sdDma.access(0, size) ?? 0) | (uartDma.access(address, size) ?? 0);
    }
    if (address >= 0x80030500 && address < 0x80030600) {
      return sdDma.access(address - 0x80030000, size, value);
    }
    // The empty SIM transport has no pending DMA6 request. V1403 stops
    // that channel and acknowledges any previous completion before a reset.
    if (size === 4 && writing && (address === 0x80030618 && value === 0 ||
        address === 0x80030620 && value === 0x8000)) return 0;
    // KN16Z030's elapsed-time helper wraps at 2^24 ticks and converts
    // the difference to milliseconds with (delta * 1000) >> 15.
    if (address === 0x80200230 && size === 4 && !writing) return Math.floor(cpuTicks() * 32768 / 26_000_000) & 0xffffff;
    if (address >= 0x80100000 && address < 0x80100100) return timers.access(address - 0x80100000, size, value);
    const uart = serial.get((address & 0xffff0000) >>> 0);
    if (uart) return uart(address & 0xffff, size, value);
    if ((address >= 0x80030b00 && address < 0x80030f00) || (address >= 0x78000000 && address <= 0x78000300)) {
      return uartDma.access(address, size, value);
    }
    if (address >= 0x80110000 && address <= 0x80110010) return keypad.access(address - 0x80110000, size, value);
    if (address === 0x801c0000 || address === 0x801c0010) return pmic(address - 0x801c0000, size, value);
    if (address >= 0x802a0000 && address <= 0x802a0050) {
      const result = msdc(address - 0x802a0000, size, value);
      if (writing && (address === 0x802a0024 || address === 0x802a0000)) sdDma.service();
      return result;
    }
    if (address >= 0x80210004 && address <= 0x80210048) return rtc.access(address - 0x80210000, size, value);
    if (size === 2 && address === 0x80210000) {
      if (writing && value >>> 8 === 0x43) rtcBbpu = value & 15;
      return rtcBbpu;
    }
    if (size === 2 && !writing) {
      // One estimated 26 MHz CPU tick per fetch, 12 reference-clock
      // cycles per GSM quarter bit at 13 MHz, 5000 quarter bits per frame.
      if (address === 0x80200000) return Math.floor(cpuTicks() / 24) % 5000;
    }
    if (size === 2 && address === 0x8021005c) {
      if (writing) rtcPdn2 = value & 0xff;
      return rtcPdn2;
    }
    if (size === 2 && address === 0x80200218) {
      if (!writing) return 0;
      if (value & 2) throw new Error('尚未实现 TDMA 暂停与唤醒');
      if (value & 1) {
        // OT-708 probes for 651..949 reference edges in the shortest
        // interval, consistent with a 26 MHz reference and 32.768 kHz RTC.
        frequencyCount = Math.round((registers.get(0x80200220)! + 1) * 26_000_000 / 32768);
        measurementComplete = true;
      }
      return 0;
    }
    if (size === 2 && !writing) {
      if (address === 0x8020021c) return measurementComplete ? 2 : 0;
      if (address === 0x80200224) return frequencyCount >>> 16;
      if (address === 0x80200228) return frequencyCount & 0xffff;
    }
    if (address >= 0x80120000 && address < 0x80120200 && size === 2) {
      const index = (address - 0x80120000) >>> 4;
      if (touch && index >= 0x10 && index <= 0x13 && !writing && (address & 15) === 0) {
        return touch.readInput(index - 0x10, gpio[index]);
      }
      switch (address & 15) {
        case 0:
          if (!writing) return gpio[index];
          gpio[index] = value;
          break;
        case 4:
          if (!writing) return;
          gpio[index] |= value;
          break;
        case 8:
          if (!writing) return;
          gpio[index] &= ~value;
          break;
        default: return;
      }
      if (touch && index >= 0xc && index <= 0xf) touch.writeOutput(index - 0xc, gpio[index]);
      return 0;
    }
    if (address >= 0x60000000 && address <= 0x60310000) return dspIdma(address, size, value);
    if ((address === 0x80000330 || address === 0x80000338) && size === 2 && writing) {
      // V1403 mirrors PDN_CON2 into CONFG+0x330 when selecting radio clocks
      // (0x4d5f4, 0x4d5fa) and mirrors PDN_CLR2 at +0x338 (0x55d12).
      // Rev 1.02's table ends at +0x32c. Only the observed writes are modeled.
      registers.set(address, value & 0xffff);
      return 0;
    }
    if (size === 2 && address % 4 === 0 &&
        (address >= 0x80000310 && address <= 0x8000031c || address >= 0x80000320 && address <= 0x8000032c)) {
      // PDN_SET/CLR are command aliases. XUFU uses a halfword read/OR/write
      // at 0x25fd76. Return a neutral mask when reading a command port.
      if (!writing) return 0;
      const bank = 0x80000300 + (address & 15);
      const old = registers.get(bank) || 0;
      registers.set(bank, address < 0x80000320 ? old | value : old & ~value);
      return 0;
    }
    if (size === 2 && address === 0x8004000c && !writing) return 0; // Cold boot reset cause
    if (size === 2 && address === 0x80040008 && writing) {
      // The startup driver disables watchdog expiry but still writes the
      // counter reload key during its first filesystem format.
      if (value === 0x1971 && (registers.get(0x80040000)! & 1)) throw new Error('尚未实现已启用的看门狗计时');
      return 0;
    }
    if (size === 2 && address === 0x80040000 && writing) {
      if (value >>> 8 === 0x22) registers.set(address, value & 31);
      return 0;
    }
    if (size === 2 && address === 0x80040004 && writing) {
      if ((value & 31) === 8) registers.set(address, value & 0xffe0);
      return 0;
    }
    if (size === 2 && registers.has(address)) {
      if (writing) registers.set(address, value & 0xffff);
      return registers.get(address);
    }
    const config = [0x80000100, 0x80000300, 0x80000304, 0x80000308, 0x8000030c].includes(address);
    const patch = address >= 0x80310000 && address < 0x80310200 && address % 4 === 0;
    if ((size === 2 || size === 4) && (config || patch || address === 0x80300000 ||
        address === 0x8020022c || address === 0x50000000)) {
      if (writing) registers.set(address, size === 2 ? value & 0xffff : value >>> 0);
      return registers.get(address) || 0;
    }
  }
  transfer.rtc = rtc;
  transfer.uartDma = uartDma;
  transfer.latchRadio = () => {
    afcActive.set(afcStaged);
    radio.latch();
    radioPins.latch();
  };
  transfer.radioEvent = (kind: string, id: number) => {
    if (kind === 'adc') adc.event(id);
    else if (kind === 'bsi') radio.event(id);
    else if (kind === 'bpi') radioPins.event(id);
    else if (kind === 'afc') devices?.onAfc?.(afcActive[id]);
  };
  return transfer;
}
