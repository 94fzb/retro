import type {PaRoot} from '../s40/crypto.js';
import type {ArmExports} from './arm-exports';
// SPDX-License-Identifier: MIT
import { createNor } from './nor.js';
import { createDram } from './dram.js';
import {handsetMemory} from '../handset/memory.js';
import { createClocks } from './clock.js';
import { createCbus } from './cbus.js';
import { createMmu, MmuFault } from './mmu.js';
import { createInterrupts } from './interrupts.js';
import { createGpio, type KeypadRead } from './gpio.js';
import { createLcd } from './lcd.js';
import { createTimers } from './timers.js';
import { createI2c } from './i2c.js';
import { createMmc } from './mmc.js';
import { createUsb } from './usb.js';
import { createSimPort } from './sim.js';
import { createMdi } from './mdi.js';
import { createDma } from './dma.js';
import { createPaDevice } from './pa-device.js';
import { capturePaCrypt, runPaCrypt, runPaCryptOnDevice } from './pa-replay.js';
import { boardFor } from '../s40/boards.js';
import { readSignedPaModules, verifyMcuSignature } from '../s40/signature.js';

type Flash = ReturnType<typeof import('../s40/firmware').mapFlash>;
type FlashStore = Awaited<ReturnType<typeof import('./flash-store').openFlashStore>>;
interface MachineOptions {
  loader?: boolean;
  preparedSystem?: boolean;
  virtualPa?: boolean;
  retainFlash?: boolean;
  browserClock?: boolean;
  unavailableBootQuery?: boolean;
  mdiPeer?: boolean;
  storageWarning?: (message: string) => void;
  onKeypadRead?: (read: KeypadRead) => void;
  devices?: import('../handset/devices').HandsetDevices;
  romWindow?: Uint8Array<ArrayBuffer>;
  lcdTest?: {init: number; test: number};
}
const hex = (value: number) => '0x' + (value >>> 0).toString(16).padStart(8, '0');
const cyclesPerMs = 235200;

class BusStop extends Error {
  declare operation: string;
  declare address: number;
  declare width: number;
  declare value: number;
  constructor(operation: string, address: number, width: number, value: number) {
    super(operation + ' ' + hex(address));
    Object.assign(this, { operation, address, width, value });
  }
}

export async function createMachine(firmware: Flash, wasm: BufferSource, options: MachineOptions = {}) {
  // The selected files stay immutable. The handset owns one NOR chip across
  // power cycles, including completed writes outside the factory image.
  const bytes = new Uint8Array(0x04000000);
  bytes.fill(0xff, firmware.nor.length);
  bytes.set(firmware.nor);
  let root = options.virtualPa && !options.romWindow ? await createPaDevice() : undefined;
  let storage;
  if (root && options.retainFlash) {
    try {
      const { openFlashStore } = await import('./flash-store.js');
      storage = await openFlashStore(firmware.nor, bytes, root, (message) => options.storageWarning?.(message));
      root = storage.key;
    } catch { options.storageWarning?.('浏览器无法读取本地存档，本次使用临时手机。'); }
  }
  try { return await powerOn(firmware, wasm, options, bytes, root, storage); }
  catch (error) { storage?.close(); throw error; }
}

async function powerOn(firmware: Flash, wasm: BufferSource, options: MachineOptions, bytes: Uint8Array<ArrayBuffer>, root?: PaRoot, storage?: FlashStore) {
  const { loader = false, preparedSystem = false, romWindow, lcdTest, unavailableBootQuery = false, mdiPeer = false } = options;
  const entry = loader || preparedSystem ? firmware.loaderEntry : firmware.entry;
  // Optional read-only high ROM window, in CPU address order. This is
  // separate from the external flash distributed in a software package.
  if (romWindow && (![0x10000, 0x20000].includes(romWindow.byteLength) || romWindow.every((b) => b === 0) || romWindow.every((b) => b === 0xff))) {
    throw new Error('请选择以 0xFFFFFFFF 结尾的 64 或 128 KiB 非空 ROM 镜像');
  }
  const rom = romWindow && new DataView(romWindow.buffer, romWindow.byteOffset, romWindow.byteLength);
  // The public service entry is in the top 64 KiB. PRIMAPP's own table also
  // references routines at 0xFFFE5110 and 0xFFFE51E4 in the preceding bank.
  const romBase = rom ? 0x100000000 - rom.byteLength : 0;
  // Verify the exact read-only flash the loader will see, including if a caller
  // reuses or edits its input buffer after creating the emulated machine.
  const authenticate = loader && !rom && firmware.model && firmware.mcuLength > 0;
  const flash = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const signedImages: {name: string; start: number; length: number; operation: number; verification?: string}[] = authenticate ? [
    { name: 'MCUSW', start: firmware.mcuStart, length: firmware.mcuLength, operation: 2 },
    { name: 'DSP0', start: firmware.dspStart ?? 0, length: firmware.dspLength ?? 0, operation: 31 },
  ].filter(image => image.length > 0) : [];
  await Promise.all(signedImages.map(async image => {
    image.verification = await verifyMcuSignature(bytes.subarray(image.start, image.start + image.length), boardFor(firmware.model).mcuSigner);
  }));
  // NOLO passes this descriptor, operation 2 and the physical BB5 header.
  const authenticateId = [0xab, 0x0f, 0xbd, 0x96, 0xaf, 0x2a, 0xc2, 0x71, 0xd2, 0x62, 0x64, 0xaf, 0, 0, 0x14, 0];
  // Service 13 takes a guest callback. Its caller handles unavailability
  // before attempting the follow-up call. Leave the callback unregistered.
  // Service 17 takes an output buffer and returns its status to the caller.
  // Service 12 dispatches protected applications by physical flash address.
  // The signed application UUID distinguishes PA_CRYPT from other programs
  // that reuse its numeric module IDs.
  const paEntry = authenticate && unavailableBootQuery &&
    [...(firmware.applications || [])].find(([, app]) => app.name === 'PA_CRYPT');
  let paProgram: any;
  if (paEntry) {
    const [address, { length }] = paEntry;
    const image = bytes.slice(address, address + length);
    paProgram = { address, length };
    try {
      const modules = await readSignedPaModules(image, boardFor(firmware.model).paSigner);
      const uuid = [...authenticateId.slice(0, 12), 0xde, 0xad, 0x0a];
      if (!uuid.every((b, i) => image[8 + i] === b)) throw new Error('PA_CRYPT 应用标识不符');
      paProgram.unit = modules.find(m => m.id === 0x42ff01);
      if (!paProgram.unit) throw new Error('缺少 PA_CRYPT 启动模块');
    } catch (error) { paProgram.failure = (error instanceof Error ? error.message : String(error)); }
  }
  const bootQuerySelectors = new Set([0x18, 0x0a, 0x1d, 0x13, 0x17, 0x12]);
  const servicePrefix = authenticateId.slice(0, 14);
  const missingQuery = new Error('diagnostic ROM query unavailable');
  let rejectedQueries = 0;
  let lastUnavailableApplication: any;
  let paCall: any, lastPaInput: any, lastPaExecution: any;
  const dispatchPa = new Error('PA_CRYPT dispatch');
  const unavailableSelectors = new Set();
  let romAuthenticated = false, dspAuthenticated = false, requestedImage: any;
  const authRequest = new Error('firmware requested image authentication');
  const ram = new DataView(new ArrayBuffer(0x4000));
  const ramBase = 0x08000000;
  let trace = new Uint32Array(32);
  let pageMask: number, codeDomains: Uint32Array, ramDomains: Uint32Array, domainRegister: Uint32Array | undefined;
  let fetchState = new Uint32Array(6), codeTags: Uint32Array, codeBytes: Uint8Array, physicalPages: Int32Array;
  // Layout of FetchCache in the ARM core. Time and fault reporting include
  // every fetch completed in Wasm, including while handling a board import.
  const [pending, fuel, lastPc, lastWord, lastWidth, cursor] = [0, 1, 2, 3, 4, 5];
  const packets: any[] = [];
  // Write-only setup observed during XTI and power-controller initialization.
  // Record configuration; reads with unknown device semantics still stop.
  const startupConfig = new Map<number, number | undefined>([
    // Framing, mode and event setup for the serial RX/TX pair.
    ...[4, 8, 12, 20, 24, 28, 56, 68, 96, 0x104, 0x108, 0x10c, 0x110,
      0x114, 0x118, 0x130, 0x138, 0x208, 0x308].map(offset => [0x20020000 + offset, undefined] as const),
    [0x2003051c, undefined],
    // SIM interface initialization programs the interrupt mask and timing.
    [0x20036008, undefined], [0x20036014, undefined],
    // RAP routes the USB controller to IRQ 81 via this register block.
    ...[4, 12, 16, 32, 36, 48].map(offset => [0x20034000 + offset, undefined] as const),
    // The peripheral configured with receive/transmit IRQs 111 and 112.
    // Its initialization writes the buffer thresholds and clears events.
    ...[4, 8, 12, 16, 20, 24, 28, 32, 56, 68, 72, 92].map(offset => [0x20030600 + offset, undefined] as const),
    [0x20036914, undefined], [0x2003690c, undefined], [0x20036910, undefined],
    [0x20036908, undefined], [0x20036904, undefined], [0x20036918, undefined], [0x20036920, undefined], [0x20032da4, undefined], [0x20031c94, undefined], [0x20032d18, undefined],
    [0x20050004, undefined], [0x20050010, undefined], [0x20050008, undefined],
    ...[0x20032ca8, 0x20040388, 0x20032c34,
      0x20040104, 0x20040184, 0x20040108, 0x20040188,
      0x20040120, 0x20040124, 0x20040128, 0x2004012c, 0x20040130].map(address => [address, undefined] as const),
  ]);
  const nor = createNor(flash, (address: number, size: number) => {
    storage?.changed(address, size);
    physicalPages?.fill(-1);
    codeTags?.fill(0);
    if (paProgram && address < paProgram.address + paProgram.length && address + size > paProgram.address) {
      paProgram.failure = '已验签的 PA_CRYPT 闪存内容发生改变';
    }
    for (const image of signedImages) {
      if (address < image.start + image.length && address + size > image.start) image.verification = 'digest';
    }
  });
  let dram: ReturnType<typeof createDram>, ramTags: Uint32Array, ramOffsets: Uint32Array, runningCached = false;
  const clocks = createClocks();
  const poweredOff = new Error('AVilma power off');
  const cbus = createCbus(() => { throw poweredOff; }, storage, options.browserClock, (high: boolean) => gpio.setRetuInterrupt(high), options.devices?.battery);
  let irqAsserted = false;
  const interrupts = createInterrupts((asserted) => {
    irqAsserted = asserted;
    cpu.set_irq_line(asserted);
  });
  const timers = createTimers(interrupts.raise, interrupts.clear);
  const watchdogReset = new Error('RAP watchdog expired');
  const softwareReset = new Error('RAP software reset');
  const sleeping = new Error('CPU waiting for external interrupt');
  const gpio = createGpio(cbus.port2Inputs, interrupts, !!options.devices?.sd, options.onKeypadRead);
  const lcd = createLcd();
  const i2c = createI2c(interrupts, () => now());
  const mmc = createMmc(interrupts, options.devices?.sd);
  // Capture interface on IRQ 115. With the sensor off, its data and
  // interrupt status registers are idle while the driver configures it.
  const captureRegisters = new Uint32Array(11);
  const usb = createUsb();
  const dma = createDma((source: any, words: number) => {
    if (!Number.isInteger(source) || !Number.isInteger(words) || words <= 0 ||
        source < 0x10000000 || source + 4 * words > 0x12000000) return false;
    for (let i = 0; i < words; i++) {
      const word = dram('read', source + 4 * i, 4);
      if (lcd.transfer('write', 16, 4, word) === undefined) return false;
    }
    return true;
  }, interrupts, (address: number, halfwords: number, writing: boolean) => {
    const sd = options.devices?.sd;
    if (!sd || sd.writing !== writing || sd.remaining < halfwords * 2) return false;
    if (address < 0x10000000 || address + 2 * halfwords > 0x12000000) return false;
    for (let i = 0; i < halfwords; i++, address += 2) {
      if (writing) mmc('write', 32, 2, dram('read', address, 2));
      else dram('write', address, 2, mmc('read', 32, 2) as number);
    }
    return true;
  });
  // IRQ 110 peripheral. The guest masks eight sources, acknowledges their
  // pending bits, then configures the control register before enabling use.
  let irq110Mask = 0, irq110Control = 0;
  const semaphores = new Uint8Array(6);
  let timerStarted: number|undefined, timerSample = 0;
  let systemControl = 0;
  const sim = options.devices?.sim && createSimPort(options.devices.sim, interrupts);
  let simControl = 0, simLines = 0;
  let dspControl = 0;
  let dspPorts = 0;
  let startupTone = options.devices?.audio?.playEncoded && firmware.startupTone;
  const mdi = createMdi(ram, interrupts, options.browserClock ? (offset: number, packet) => {
    for (let i = 0; i < packet.length; i++) dram('write', 0x10000000 + offset + i, 1, packet[i]);
  } : undefined, options.devices?.audio && ((offset) => {
    if (offset > 0x02000000 - 30) return;
    const read = (at: number) => dram('read', 0x10000000 + offset + at, 1);
    const frequency = (at: number) => ((read(at) << 8) | read(at + 1)) / 4;
    options.devices!.audio.tone([frequency(14), frequency(16)].filter(Boolean), now() / 235200);
  }), (offset) => {
    if (startupTone && offset <= 0x02000000 - 12 &&
        dram('read', 0x10000000 + offset + 10, 2) === 0x0401) startupTone = undefined;
  }, (offset) => dram('read', 0x10000000 + offset, 1));
  let asicSelector: number;
  const channels = new Map();
  let xtiControl: number, xtiSignals = 0;
  let fetched = 0, pc = entry, thumb = false, opcode = 0, stopped: any;
  let preparing = preparedSystem, configuration: number | undefined, initializationFetches = 0;
  let elapsedPeripheralCycles = 0, wakeups = 0;
  let waitingForInterrupt = false, sliceEndCycle = Infinity;
  let hostEpoch: number | undefined, lastHostSlice: number | undefined;
  let observingLoop = false, batchedFetches = 0;
  const originalRam = new Map();
  const now = () => initializationFetches + fetched + fetchState[pending] + elapsedPeripheralCycles;
  function flushFetches() {
    if (!fetchState[pending]) return;
    fetched += fetchState[pending];
    fetchState[pending] = 0;
    pc = fetchState[lastPc];
    opcode = fetchState[lastWord];
    thumb = fetchState[lastWidth] === 2;
  }
  function armFetchClock() {
    fetchState[cursor] = fetched;
    fetchState[fuel] = Math.min(0xffffffff, Math.max(0, nextDeviceCycle - now()));
  }
  let nextDeviceCycle = Infinity;
  function scheduleDevices() {
    nextDeviceCycle = Math.min(timers.nextDeadline(), i2c.deadline, cbus.simDeadline);
    fetchState[fuel] = 0;
  }
  function advanceDevices(time: number) {
    if (time >= cbus.simDeadline) cbus.advanceSimTimer(time);
    if (time >= i2c.deadline) i2c.advance(time);
    if (timers.advance(time) === 'watchdog') throw watchdogReset;
    scheduleDevices();
  }
  const boardReady = new Error('board configuration published');
  const panelReady = new Error('panel initialization returned');
  const testReturned = new Error('LCD self-test returned');
  let entryBreakpoint = lcdTest?.init;
  let returnBreakpoint: number, testing = false;
  // NOLO publishes a pointer to a length-prefixed list of hardware records.
  // BSE reads record 10 for the TOC and record 4 for the SDRAM bank.
  function hasBootConfiguration(base: number) {
    let hasToc = false, hasDram = false;
    let address = base;
    while (address >= base && address + 12 <= 0x12000000) {
      const kind = dram('read', address, 4);
      const length = dram('read', address + 4, 4);
      if (!Number.isInteger(length) || length < 8 || length % 4 || address + length > 0x12000000) return false;
      const data = dram('read', address + 8, 4);
      if (kind === 10 && length === 12) hasToc = data === firmware.tocAddress;
      if (kind === 4 && length === 16) hasDram = data === 0x02000000 && dram('read', address + 12, 4) === 0x10000000;
      if (kind === 3) return hasToc && hasDram && length === 12 && data >= firmware.flashBase && data < firmware.flashBase + flash.byteLength;
      address += length;
    }
    return false;
  }
  let norSelected = false;
  function access(operation: string, address: number, width: number, value = 0) {
    address >>>= 0;
    if (observingLoop) observeMemory(operation, address, width);
    if (address < 0x04000000 && norSelected) {
      if (operation === 'write') codeTags?.fill(0);
      const result = nor(operation, address, width, value, now());
      // The guest copies U002 from PPM during its startup sequence. Bridge
      // that read until the multimedia DSP stream is emulated. Directory
      // scans only touch the header. Watch the middle of the payload so it
      // lives on a different cache page from the header and the next entry.
      if (startupTone && operation === 'read' && result !== undefined &&
          address >= startupTone.start + Math.floor(startupTone.length / 2) &&
          address < startupTone.start + startupTone.length - 1024) {
        const {start, length} = startupTone;
        startupTone = undefined;
        options.devices!.audio.playEncoded(bytes.subarray(start, start + length));
      }
      if (result !== undefined) return result;
      throw new BusStop(operation, address, width, value);
    }
    if (address >= 0x10000000 && address < 0x14000800) {
      const result = dram(operation, address, width, value);
      if (result !== undefined) return result;
      throw new BusStop(operation, address, width, value);
    }
    if (address >= 0x20032700 && address <= 0x20032768) {
      const result = mmc(operation, address - 0x20032700, width, value);
      if (operation === 'write' && address === 0x20032700) dma.advanceSd();
      if (result !== undefined) return result;
    }
    if (address >= 0x20020704 && address <= 0x20020728 && !(address & 3) && width === 4) {
      const index = (address - 0x20020700) >>> 2;
      if (operation === 'read') return captureRegisters[index];
      if (operation === 'write' && [5, 6, 9, 10].includes(index)) {
        captureRegisters[index] = value;
        return;
      }
    }
    if (sim && address >= 0x20036004 && address <= 0x20036034) {
      const result = sim(operation, address - 0x20036000, width, value);
      if (result !== undefined) return result;
    }
    if (width === 4 && address === 0x20036004) {
      if (operation === 'read') return simControl;
      if (operation === 'write') { simControl = value & 0x7f; return; }
    }
    if (width === 4 && operation === 'write' && (address === 0x20036030 || address === 0x20036034)) {
      simLines = (address === 0x20036030 ? simLines | value : simLines & ~value) >>> 0;
      return;
    }
    if (address >= 0x20040780 && address < 0x20042710) {
      const result = dma(operation, address, width, value);
      if (result !== undefined) return result;
    }
    if (address >= 0x20036600 && address < 0x20036800) {
      const result = usb(operation, address, width, value);
      if (result !== undefined) return result;
    }
    if (width === 4 && (operation === 'read' || operation === 'write')) {
      // IRQ 110 status with all external inputs idle.
      if (address === 0x2003200c && operation === 'read') return 0;
      if (address === 0x20032004) {
        if (operation === 'read') return irq110Control;
        irq110Control = value & 0xfff8;
        return;
      }
      if (address === 0x20032010) {
        if (operation === 'read') return irq110Mask;
        irq110Mask = value & 255;
        return;
      }
      if (address === 0x20032014 && operation === 'write') return;
    }
    if (address >= 0x20032200 && address < 0x20032240) {
      const result = i2c.transfer(operation, address - 0x20032200, width, value);
      scheduleDevices();
      if (result !== undefined) return result;
    }
    if ((address >= 0x20040100 && address < 0x20040200) || address === 0x20040504 || address === 0x20040508) {
      const result = timers.transfer(operation, address, width, value, now());
      scheduleDevices();
      if (result !== undefined) return result;
    }
    if (address >= 0x20022200 && address < 0x20022280) {
      const result = lcd.transfer(operation, address - 0x20022200, width, value);
      if (result !== undefined) return result;
    }
    // BSE assigns one token per RAP semaphore. Its CBUS driver acquires by
    // reading until positive, and writes -1 after the bus transaction.
    if (address >= 0x20040204 && address <= 0x20040218 && !(address & 3) && width === 4) {
      const index = (address - 0x20040204) >>> 2;
      if (operation === 'write' && (value === 1 || value === 0xffffffff)) {
        semaphores[index] = 1;
        return;
      }
      if (operation === 'read') {
        const available = semaphores[index];
        semaphores[index] = 0;
        return available;
      }
    }
    if (address >= 0x20031c00 && address < 0x20031e40) {
      const result = gpio.transfer(operation, address - 0x20031c00, width, value);
      if (result !== undefined) return result;
    }
    if (address >= 0x40000000 && address <= 0x4000009c) {
      const result = interrupts.transfer(operation, address - 0x40000000, width, value);
      if (result !== undefined) return result;
    }
    if (address >= 0x20030700 && address < 0x20030740 && width === 4) {
      const result = cbus.transfer(operation, address - 0x20030700, value, now() / 235200000);
      if (operation === 'write' && address === 0x2003071c && value === 0x5c) scheduleDevices();
      if (result !== undefined) return result;
      throw new BusStop(operation, address, width, value);
    }
    if ((address >= 0x20032c00 && address < 0x20032dc0) || (address >= 0x20031c00 && address < 0x20031d40)) {
      const result = clocks(operation, address, width, value, now());
      if (result !== undefined) return result;
    }
    if (width === 4 && address === 0x20022364) {
      if (operation === 'read') return dspControl;
      if (operation === 'write') { dspControl = value; return; }
    }
    // NOLO clears RAP control bits at +8. While installing DSP0's
    // boot parameters MCUSW sets bit 0 at the adjacent set alias.
    if (width === 4 && operation === 'write' && (address === 0x20040304 || address === 0x20040308)) {
      dspPorts = (address === 0x20040304 ? dspPorts | value : dspPorts & ~value) >>> 0;
      return;
    }
    if (width === 4 && operation === 'read' && address === 0x20040300) return dspPorts;
    if (operation === 'write' && width === 4 && address === 0x20032d18 && value === 1 &&
        mdiPeer && dspAuthenticated && (dspPorts & 1)) {
      mdi.start();
      return;
    }
    // The signalling helpers take a line mask. Initialization clears lines
    // 0..4, and the transmit helper sets individual lines at base +4.
    if (width === 4 && operation === 'write' && (address === 0x20040284 || address === 0x20040288)) {
      if (address === 0x20040284) mdi.set(value);
      else mdi.clear(value);
      return;
    }
    if (width === 4 && operation === 'read' && address === 0x20040280) return mdi.signals;
    // No service cable or forced update mode is present at normal power-on.
    if (width === 4 && address === 0x20040400) {
      if (operation === 'read') return systemControl;
      if (operation === 'write') { systemControl = value; return; }
    }
    // Bits 0..4 feed the exceptional reset causes in NOLO's startup reason.
    // A battery-powered start has no prior watchdog or software reset.
    if (operation === 'read' && width === 4 && address === 0x20032c18) return 0;
    // The reset routine polls bit 1 after configuring this peripheral.
    // With no completion signal it exhausts its counter, then asserts reset.
    if (operation === 'read' && width === 4 && address === 0x20050014) return 0;
    if (operation === 'write' && width === 4 && address === 0x20032d14 && value === 2)
      throw softwareReset;
    // NOLO and S40 share this 32.768 kHz free-running counter. Its input is
    // board time in 235.2 MHz cycles, including elapsed time while asleep.
    if (width === 4 && operation === 'write' && address === 0x20040484 && value === 1) {
      timerStarted ??= now();
      return;
    }
    if (width === 4 && operation === 'write' && address === 0x20040494 && timerStarted !== undefined) {
      timerSample = Math.floor((now() - timerStarted) * 32768 / 235200000) >>> 0;
      return;
    }
    if (width === 4 && operation === 'read' && address === 0x20040490 && timerStarted !== undefined) return timerSample;
    // NOLO selects the system ASIC revision using index 9. RM-303 service
    // readouts report the last ASICID word as 01013000 (RAP revision 3).
    if (address === 0x20030300 && width === 4) {
      if (operation === 'write') {
        asicSelector = value;
        return;
      }
      if (operation === 'read') {
        if (asicSelector === 3) return 0x226; // RAP family word in the RM-303 ASIC ID.
        if (asicSelector === 9) return 0x01013000;
        if (asicSelector === 10) return 0x3000; // RAP revision used by the voltage table
        if (asicSelector === 12) return 0; // Virtual board uses untrimmed VCore calibration.
      }
    }
    if (operation === 'write' && width === 4 && startupConfig.has(address)) {
      if (address === 0x20036914) norSelected = true;
      startupConfig.set(address, value);
      return;
    }
    // The firmware writes the format and its arguments into channel EF, then
    // commits the packet with an 8-bit channel number at the strobe register.
    if (operation === 'write' && address >= 0x20100000 && address < 0x201fd000 && !(address & 0xfff)) {
      const channel = (address - 0x20100000) >>> 12;
      if (!channels.has(channel)) channels.set(channel, []);
      const packet = channels.get(channel);
      for (let i = 0; i < width && packet.length < 4096; i++) packet.push((value >>> (8 * i)) & 255);
      return;
    }
    // Both MCUSW and UPDAPP signal the XTI receiver on port 0. Binary
    // packets on channel 1 end with strobe 0x10 at the same byte address.
    if (operation === 'write' && address === 0x20100800 && width === 1) {
      xtiControl = value;
      xtiSignals++;
      if (value === 0x10) channels.delete(1);
      return;
    }
    if (operation === 'write' && address === 0x201fd800 && width === 1) {
      const packet = channels.get(value) || [];
      const end = packet.indexOf(0, 1);
      if (packet[0] === 0xc7 && end > 1) {
        if (packets.length === 1024) packets.shift();
        packets.push({ format: new TextDecoder().decode(Uint8Array.from(packet.slice(1, end))), args: packet.slice(end + 1) });
      }
      channels.delete(value);
      return;
    }
    let memory, offset;
    if (rom && operation !== 'write' && address >= romBase && address + width <= 0x100000000) {
      memory = rom;
      offset = address - romBase;
    } else if (address >= ramBase && address + width <= ramBase + ram.byteLength) {
      memory = ram;
      offset = address - ramBase;
    } else if (address >= firmware.flashBase && address + width <= firmware.flashBase + flash.byteLength && operation !== 'write') {
      memory = flash;
      offset = address - firmware.flashBase;
    } else throw new BusStop(operation, address, width, value);
    if (operation === 'write') {
      if (width === 4) memory.setUint32(offset, value, true);
      else if (width === 2) memory.setUint16(offset, value, true);
      else memory.setUint8(offset, value);
      if (preparing && memory === ram && width === 4 && value >= 0x10000000 && value < 0x12000000 &&
          !(value & 3) && hasBootConfiguration(value)) {
        configuration = value;
        throw boardReady;
      }
    } else {
      if (width === 4) return memory.getUint32(offset, true);
      if (width === 2) return memory.getUint16(offset, true);
      return memory.getUint8(offset);
    }
  }
  const mmu = createMmu((address: number) => access('read', address, 4), (address: number) => dram.watchTable(address), () => {
    codeTags?.fill(0);
    ramTags?.fill(0);
  }, () => domainRegister?.[0]);
  // Only ordinary memory can take part in a repeated CPU loop. Device reads
  // can acknowledge IRQs or sample changing clocks even when the value repeats.
  function observeMemory(operation: string, address: number, width: number) {
    if (address >= 0x10000000 && address + width <= 0x12000000) {
      if (operation === 'write') {
        for (let i = address; i < address + width; i++) {
          if (!originalRam.has(i)) originalRam.set(i, dram('read', i, 1));
        }
      }
      return;
    }
    if (operation !== 'write' && (address < 0x04000000 && nor.isPlainArray() ||
        address >= firmware.flashBase && address + width <= firmware.flashBase + flash.byteLength ||
        address >= ramBase && address + width <= ramBase + ram.byteLength)) return;
    observingLoop = false;
  }
  function handleRomEntry() {
    if (authenticate && cpu.register(3) === 0) {
      const image = signedImages.find(image => image.operation === cpu.register(1) && image.start === (cpu.register(2) >>> 0));
      const descriptor = cpu.register(0) >>> 0;
      const offset = descriptor >= firmware.flashBase ? descriptor - firmware.flashBase : descriptor;
      if (image && authenticateId.every((byte, i) => bytes[offset + i] === byte)) {
        requestedImage = image;
        throw authRequest;
      }
    }
    if (!rom && unavailableBootQuery) {
      const descriptor = cpu.register(0) >>> 0;
      const selector = bytes[descriptor + 14], operation = cpu.register(1);
      // After Accept on the no-SIM prompt the caller requests eight bytes
      // from service 1B. It selects its built-in default on any non-success.
      const handled = (operation === 31 && bootQuerySelectors.has(selector)) ||
        // On shutdown MCUSW issues service 15 with the ROM entry itself
        // in R2. Its caller continues when the service is unavailable.
        (operation === 31 && selector === 0x15 && (cpu.register(2) >>> 0) === 0xffff0809) ||
        (operation === 0 && selector === 0x1b && cpu.register(2) === 1);
      if (handled && bytes[descriptor + 15] === 0 && servicePrefix.every((b, i) => bytes[descriptor + i] === b)) {
        if (selector === 0x12) {
          const address = cpu.register(2) >>> 0;
          const app = firmware.applications?.get(address);
          if (paProgram?.address === address && cpu.register(3) === 0 && romAuthenticated) {
            try {
              paCall = capturePaCrypt(cpu.register(13) >>> 0, (a: any) => mmu.translate(a, false, true), dram);
            } catch (error) {
              if (!(error instanceof MmuFault || error instanceof BusStop)) throw error;
              paCall = undefined;
            }
            if (paCall) throw dispatchPa;
          }
          lastUnavailableApplication = { address, name: app?.name };
        }
        unavailableSelectors.add(selector);
        throw missingQuery;
      }
    }
  }
  // Instructions, literal pools and resource data use the same read mapping.
  // A cached page must be complete and must never cover the ROM callback.
  function cacheNor(address: number, physical: number, privileged: boolean) {
    const page = address >>> 10, base = physical - (physical & 1023);
    const mask = mmu.domainMask(address, false, privileged);
    if (page === (0xffff0808 >>> 10) || base + 1024 > flash.byteLength || mask === undefined) return;
    const slot = (page ^ (page >>> 7)) & pageMask;
    if (physicalPages[slot] !== base) {
      codeBytes.set(bytes.subarray(base, base + 1024), slot * 1024);
      physicalPages[slot] = base;
    }
    codeDomains[slot] = mask;
    codeTags[slot] = 1 + page * 2 + Number(!!privileged);
  }
  function cacheRam(address: number, physical: number, write: boolean, privileged: boolean) {
    if (runningCached && physical >= 0x10000000 && physical < 0x12000000 &&
        dram.isLinear()) {
      const mask = mmu.domainMask(address, write, privileged);
      if (mask === undefined) return;
      const page = address >>> 10;
      const slot = 2 * ((page ^ (page >>> 7)) & pageMask) + Number(write);
      ramOffsets[slot] = (physical - 0x10000000) & ~1023;
      ramDomains[slot] = mask;
      ramTags[slot] = 1 + page * 2 + Number(!!privileged);
    }
  }
  function dataAddress(address: number, write: boolean, privileged: boolean) {
    const physical = mmu.translate(address, write, privileged);
    if (runningCached && !write && norSelected && physical < flash.byteLength && nor.isArrayPage(physical)) {
      cacheNor(address, physical, privileged);
    } else cacheRam(address, physical, write, privileged);
    return physical;
  }
  let enabled = false, prefetched: {address: number; word?: number; error?: unknown}[] = [];
  function waitForIrq() {
    // WFI can wake with the CPSR IRQ mask set. Keep the CPU asleep across
    // browser slices so a key or RTC interrupt can wake it between deadlines.
    while (!irqAsserted) {
      const until = Math.min(nextDeviceCycle, sliceEndCycle);
      if (!Number.isFinite(until)) throw sleeping;
      elapsedPeripheralCycles += Math.max(0, until - now());
      if (now() >= nextDeviceCycle) advanceDevices(now());
      if (!irqAsserted && now() >= sliceEndCycle) return false;
    }
    wakeups++;
    return true;
  }
  const board = {
    wait_for_interrupt() {
      observingLoop = false;
      waitingForInterrupt = !waitForIrq();
      if (waitingForInterrupt) cpu.yield_run();
    },
    configure_mmu(control: number, table: any, domains: any) {
      flushFetches();
      observingLoop = false;
      if (!!(control & 1) !== enabled) {
        // ARM has already fetched the two sequential words behind MCR.
        // A branch discards them. Subsequent fetches use the new page table.
        prefetched = [4, 8].map(delta => {
          const address = (pc + delta) >>> 0;
          try {
            return { address, word: access('fetch', mmu.translate(address, false, true), 4) };
          } catch (error) {
            return { address, error };
          }
        });
      }
      enabled = !!(control & 1);
      mmu.configure(control, table, domains);
    },
    read: (a: any, w: number, privileged: boolean) => access('read', dataAddress(a, false, privileged), w),
    write: (a: any, w: number, v: number, privileged: boolean) => access('write', dataAddress(a, true, privileged), w, v >>> 0),
    fetch(a: number, w: number, privileged: boolean, cacheableRun: any) {
      flushFetches();
      pc = a >>> 0;
      thumb = w === 2;
      const time = now();
      if (time >= nextDeviceCycle) advanceDevices(time);
      if (thumb && pc === 0xffff0808) handleRomEntry();
      if (lcdTest && thumb) {
        if (pc + 1 === entryBreakpoint) {
          returnBreakpoint = cpu.register(14) >>> 0;
          entryBreakpoint = undefined;
        } else if (pc + 1 === returnBreakpoint) {
          throw testing ? testReturned : panelReady;
        }
      }
      trace[fetched++ & (trace.length - 1)] = pc;
      opcode = 0;
      if (prefetched.length && !thumb && prefetched[0].address === pc) {
        const next = prefetched.shift()!;
        if (next.error) throw next.error;
        opcode = next.word!;
      } else {
        if (prefetched.length) prefetched = [];
        const physical = mmu.translate(pc, false, privileged);
        // Most mapped instructions come from the chip's normal array mode.
        // ID reads, command cycles and in-progress erases still use the bus.
        if (norSelected && physical + w <= flash.byteLength && nor.isArrayPage(physical)) {
          opcode = thumb ? flash.getUint16(physical, true) : flash.getUint32(physical, true);
          if (cacheableRun) cacheNor(pc, physical, privileged);
        } else {
          opcode = access('fetch', physical, w);
          if (cacheableRun) cacheRam(pc, physical, false, privileged);
        }
      }
      if (cacheableRun) armFetchClock();
      return opcode;
    },
  };
  const { instance, module: arm } = await WebAssembly.instantiate(wasm, { board });
  const cpu = instance.exports as ArmExports;
  if (options.virtualPa) {
    const ramBase = cpu.dram_address(); // May grow Wasm memory before taking views.
    const buffer = cpu.memory.buffer, base = cpu.fetch_cache_address();
    fetchState = new Uint32Array(buffer, base, 6);
    trace = new Uint32Array(buffer, base + fetchState.byteLength, 32);
    const slots = cpu.fetch_cache_slots();
    pageMask = slots - 1;
    codeTags = new Uint32Array(buffer, trace.byteOffset + trace.byteLength, slots);
    codeBytes = new Uint8Array(buffer, codeTags.byteOffset + codeTags.byteLength, slots * 1024);
    physicalPages = new Int32Array(slots).fill(-1);
    ramTags = new Uint32Array(buffer, codeBytes.byteOffset + codeBytes.byteLength, 2 * slots);
    ramOffsets = new Uint32Array(buffer, ramTags.byteOffset + ramTags.byteLength, 2 * slots);
    codeDomains = new Uint32Array(buffer, ramOffsets.byteOffset + ramOffsets.byteLength, slots);
    ramDomains = new Uint32Array(buffer, codeDomains.byteOffset + codeDomains.byteLength, 2 * slots);
    const tablePages = new Uint8Array(buffer, ramDomains.byteOffset + ramDomains.byteLength, 8192);
    domainRegister = new Uint32Array(buffer, cpu.domain_access_address(), 1);
    dram = createDram(mmu.invalidate, new DataView(buffer, ramBase, handsetMemory.rm303Dram), tablePages);
  } else dram = createDram(mmu.invalidate);
  cpu.start(entry);
  if (preparedSystem) {
    if (firmware.physicalEntry === undefined) throw new Error('该镜像缺少可用的物理主系统入口');
    // Direct boot uses NOLO only to initialize this virtual board. Give BSE a
    // fresh CPU with the published hardware table as its third argument.
    try {
      while (fetched < 1000000 && cpu.run(25000)) await new Promise(resolve => setTimeout(resolve, 0));
    } catch (error) {
      if (error !== boardReady) throw error;
    }
    if (!configuration) throw new Error('本次未取得引导程序生成的硬件配置');
    preparing = false;
    pc = firmware.physicalEntry;
    initializationFetches = fetched;
    fetched = 0;
    packets.length = 0;
    channels.clear();
    cpu.start(pc, 0, 0, configuration, 0);
  }
  let restarted = false, pendingPa: Promise<void>|undefined;
  function runCpu(limit: number, browserSlice = false) {
    if (waitingForInterrupt) {
      waitingForInterrupt = !waitForIrq();
      if (waitingForInterrupt) return true;
    }
    if (!options.virtualPa || preparing || lcdTest || limit < 256) return cpu.run(limit);
    // Browser slices already advance peripheral time from the host clock.
    // Polling guest RAM one instruction at a time to discover an idle loop
    // wastes time during composition. The cached core still stops for IRQs.
    if (browserSlice) return runCached(limit);
    const end = fetched + limit;
    while (fetched < end && now() < sliceEndCycle) {
      const firstPc = cpu.register(15) >>> 0;
      const before = fetched, irq = cpu.irq_entries();
      const deadline = nextDeviceCycle;
      const path = [];
      let batched = false;
      let firstWord = 0;
      originalRam.clear();
      cpu.remember_cpu();
      observingLoop = nor.isPlainArray() && !prefetched.length;
      try {
        while (observingLoop && path.length < 128 && fetched < end && now() < deadline) {
          if (!cpu.run(1)) return false;
          path.push(pc);
          if (!observingLoop || cpu.irq_entries() !== irq || (!thumb && (opcode & 0x0f000010) === 0x0e000010)) break;
          if (path.length === 1) firstWord = opcode;
          if ((cpu.register(15) >>> 0) !== firstPc) continue;
          const period = fetched - before;
          let cycles = Math.floor(Math.min(end - fetched, deadline - now()) / period);
          if (cycles <= 0) break;
          // A positive SUBS Rn,Rn,#1 followed by a taken BHS/BNE keeps
          // NZCV constant until the last iteration. Execute that edge normally.
          const rd = (firstWord >>> 12) & 15;
          if (period === 2 && !thumb && (firstWord >>> 20) === 0xe25 &&
              (firstWord & 0xfff) === 1 && (firstWord >>> 16 & 15) === rd &&
              (opcode === 0x2afffffd || opcode === 0x1afffffd) && pc === firstPc + 4) {
            cycles = cpu.repeat_subs(rd, cycles);
          } else {
            if (!cpu.cpu_repeated()) continue;
            let identical = true;
            for (const [addr, value] of originalRam) {
              if (dram('read', addr, 1) !== value) { identical = false; break; }
            }
            if (!identical) continue;
          }
          const next = fetched + cycles * period;
          for (let i = Math.max(fetched, next - trace.length); i < next; i++)
            trace[i % trace.length] = path[(i - before) % period];
          batched = next > fetched;
          batchedFetches += next - fetched;
          fetched = next;
          break;
        }
      } finally { observingLoop = false; }
      if (waitingForInterrupt) break;
      const remaining = Math.min(batched ? 128 : 32768, end - fetched);
      if (remaining && !runCached(remaining)) return false;
    }
    return true;
  }
  function runCached(limit: number) {
    armFetchClock();
    runningCached = true;
    try {
      return cpu.run_cached(limit);
    } finally {
      runningCached = false;
      flushFetches();
    }
  }
  function runBrowserCpu(limit: number) {
    // Give RAP timers host time even when the phone executes fewer than
    // 235.2M instructions per second. Stop at the first pending device event.
    const host = performance.now(), current = now();
    const epoch = host - current / cyclesPerMs;
    // Keep the same time origin across foreground slices, including a 30 Hz
    // host. Rebase after a long scheduling gap to bound resume catch-up.
    if (hostEpoch === undefined) hostEpoch = epoch;
    else if (lastHostSlice !== undefined && host - lastHostSlice >= 1000) {
      hostEpoch = Math.max(hostEpoch, epoch - 16);
    }
    lastHostSlice = host;
    const target = Math.round((host - hostEpoch) * cyclesPerMs);
    elapsedPeripheralCycles += Math.max(0, Math.min(target, nextDeviceCycle) - current);
    // Bound WFI lookahead and return to the player's input and paint loop
    // between CPU batches on slower devices.
    // Repeated slices in the same host tick share the same WFI lookahead.
    // Otherwise each call could advance standby timers another 8 ms.
    sliceEndCycle = Math.min(now(), target) + 8 * cyclesPerMs;
    try {
      if (now() >= sliceEndCycle) return true;
      let remaining = limit;
      do {
        const batch = Math.min(remaining, 32768);
        if (!runCpu(batch, true)) return false;
        remaining -= batch;
      } while (remaining > 0 && !waitingForInterrupt && now() < sliceEndCycle && performance.now() - host < 4);
      return true;
    } finally { sliceEndCycle = Infinity; }
  }
  function finishPa(call: any, result: any) {
    lastPaExecution = { address: paProgram.address, operation: call.operation, inputBytes: call.length,
      outputCapacity: call.buffer.length, virtualDevice: !!root, ...result };
    lastPaInput = call;
    cpu.return_from_service(result.returned);
  }
  function snapshot() {
    return {
      ...stopped, reason: stopped?.reason || (pendingPa ? 'pa-pending' : 'budget'),
      fetched, batchedFetches, pc, thumb, opcode, configuration, romAuthenticated, dspAuthenticated, mdi: mdi.state(),
      rejectedQueries, unavailableSelectors: [...unavailableSelectors], lastUnavailableApplication, lastPaExecution,
      irqEntries: cpu.irq_entries() >>> 0, wakeups, xtiControl, xtiSignals, packets: packets.slice(),
      registers: Array.from({ length: 17 }, (_, i) => cpu.register(i) >>> 0),
      trace: Array.from({ length: Math.min(fetched, trace.length) }, (_, i) =>
        trace[(Math.max(fetched - trace.length, 0) + i) % trace.length]),
    };
  }
  function run(limit = 100000, browserSlice = false) {
    if (!Number.isInteger(limit) || limit <= 0 || limit > 1_000_000) throw new RangeError('无效的指令预算');
    if (!stopped && !pendingPa) {
      try {
        cbus.advanceRtc(now() / 235200000);
        const running = browserSlice ? runBrowserCpu(limit) : runCpu(limit);
        if (!running) stopped = { reason: 'instruction' };
      } catch (error) {
        if (error === authRequest) {
          if (requestedImage.verification === 'verified') {
            if (requestedImage.name === 'MCUSW') romAuthenticated = true;
            else dspAuthenticated = true;
            cpu.return_from_service(1);
          } else stopped = { reason: 'authentication', partition: requestedImage.name, detail: requestedImage.verification };
        } else if (error === dispatchPa) {
          if (paProgram.failure) stopped = { reason: 'authentication', partition: 'PA_CRYPT', detail: paProgram.failure };
          else {
            try {
              const call = paCall;
              if (root) {
                pendingPa = runPaCryptOnDevice(arm, paProgram.unit, call, dram, root)
                  .then(result => finishPa(call, result))
                  .catch(error => { stopped = { reason: 'pa-service', detail: (error instanceof Error ? error.message : String(error)) }; })
                  .finally(() => { pendingPa = undefined; });
              } else finishPa(call, runPaCrypt(arm, paProgram.unit, call, dram));
            } catch (error) { stopped = { reason: 'pa-service', detail: (error instanceof Error ? error.message : String(error)) }; }
          }
          paCall = undefined;
        } else if (error === missingQuery) {
          // PRIMAPP uses 2 for an unhandled selector. In this diagnostic
          // only, exercise MCUSW's failure path without writing reply data.
          rejectedQueries++;
          cpu.return_from_service(2);
        } else if (error === panelReady) {
          testing = true;
          // Mode 8 makes the original driver write three component ramps.
          cpu.call_thumb(lcdTest!.test, 8, returnBreakpoint);
        } else if (error === watchdogReset) stopped = { reason: 'watchdog' };
        else if (error === softwareReset) stopped = { reason: 'reset', operation: 'write', address: 0x20032d14, width: 4, value: 2 };
        else if (error === poweredOff) stopped = { reason: 'power-off' };
        else if (error === sleeping) stopped = { reason: 'sleep' };
        else if (error === testReturned) stopped = { reason: 'lcd-test', result: cpu.register(0) >>> 0 };
        else if (error instanceof MmuFault) stopped = { reason: 'mmu', address: error.address, detail: (error instanceof Error ? error.message : String(error)) };
        else if (error instanceof BusStop) stopped = { reason: 'bus', operation: error.operation, address: error.address, width: error.width, value: error.value };
        else throw error;
      }
    }
    return snapshot();
  }
  return {
    get elapsedMs() { return now() / cyclesPerMs; },
    get clockLeadMs() {
      return hostEpoch === undefined ? 0 : Math.max(0, now() / cyclesPerMs + hostEpoch - performance.now());
    },
    flushFlash() {
      cbus.saveRtc(now() / 235200000);
      storage?.flush();
    },
    closeFlash() {
      cbus.saveRtc(now() / 235200000);
      storage?.close();
    },
    async powerCycle() {
      if (!stopped || restarted) throw new Error('当前固件运行尚未停止或已经重新开机');
      restarted = true;
      try {
        return await powerOn(firmware, wasm, options, bytes, root, storage);
      } catch (error) {
        restarted = false;
        throw error;
      }
    },
    display: lcd.snapshot,
    get keypadLight() { return cbus.keypadLight; },
    queryNetworkRegistration: mdi.queryNetworkRegistration,
    get signalStrengthPercent() { return mdi.signalStrengthPercent; },
    get networkRegistration() { return mdi.networkRegistration; },
    syncClock: mdi.syncClock,
    get clockConfirmed() { return mdi.clockConfirmed; },
    setKey: gpio.setKey,
    keyScans: gpio.keyScans,
    async replayLastPaCall() {
      if (!lastPaInput) return;
      const result = root ? await runPaCryptOnDevice(arm, paProgram.unit, lastPaInput, undefined, root)
        : runPaCrypt(arm, paProgram.unit, lastPaInput);
      return { ...lastPaExecution, ...result };
    },
    async runSlice(limit: number|undefined) {
      const state = run(limit, options.browserClock);
      if (!pendingPa) return state;
      await pendingPa;
      return snapshot();
    },
    run(limit?: number) { return run(limit); },
  };
}
