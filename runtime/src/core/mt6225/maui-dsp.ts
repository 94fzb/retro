// SPDX-License-Identifier: MIT
import {createDspIdma} from './dsp-idma.js';
// MCU-visible offline DSP bootstrap for H888 V1403. Its ARM control flow
// at ITCM +0x22b4, +0x235c and +0x36dc defines the reset and patch protocol.
// This models the transport. The DSP instruction decoder and GSM modem are separate.
export function createMauiDsp(readMemory?: (address: number, width: number) => number) {
  const shared = new DataView(new ArrayBuffer(0x10000));
  const patchRegisters = new Uint16Array(128);
  const control = new Uint16Array(16);
  const patchTable = new Map();
  const idma = createDspIdma();
  let downloadModule = 0, downloadWords = 0, loadReply = 0, residentModule = 0;
  let wavetable: {commands: number; words: Uint16Array} | undefined;
  let running = false, ready = false, command = 0, descriptorHalfwords = 0;
  let enabledMask = 0;

  // Each descriptor is four consecutive halfwords: tagged instruction high
  // byte, instruction low half, target DSP word address and target page.
  function installDescriptors() {
    if (!descriptorHalfwords || descriptorHalfwords % 4) throw new Error('MT6225 DSP 补丁描述符传输不完整');
    const end = 0x20 + descriptorHalfwords * 2;
    for (let offset = 0x20; offset < end; offset += 8) {
      const tag = shared.getUint16(offset, true);
      const enabled = tag >>> 8;
      const page = shared.getUint16(offset + 6, true);
      const address = shared.getUint16(offset + 4, true);
      if ((enabled !== 0xa5 && enabled !== 0x5a) || page > 7 || address >= 0x4000) {
        throw new Error('MT6225 DSP 补丁描述符格式未知');
      }
      const target = page * 0x4000 + address;
      if (enabled === 0xa5) patchTable.set(target, (tag & 0xff) << 16 | shared.getUint16(offset + 2, true));
      else patchTable.delete(target);
    }
    descriptorHalfwords = 0;
  }
  function access(address: number, size: number, value?: number): number | undefined {
    if (address >= 0x60000000 && address <= 0x60310000) {
      const result = idma(address, size, value);
      if (result !== undefined && value !== undefined && downloadModule) downloadWords++;
      return result;
    }
    if (address === 0x80310100 && (size === 2 || size === 4)) {
      if (value !== undefined) enabledMask = size === 2 ? ((enabledMask & 0xffff0000) | (value & 0xffff)) >>> 0 : value >>> 0;
      return size === 2 ? enabledMask & 0xffff : enabledMask;
    }
    if (address >= 0x80310000 && address < 0x80310200 && !(address & 3) && (size === 2 || size === 4)) {
      const index = (address - 0x80310000) >>> 2;
      if (value !== undefined) patchRegisters[index] = value;
      return patchRegisters[index];
    }
    if (address >= 0x80300000 && address < 0x80300040 && !(address & 3) && size === 2) {
      const index = (address - 0x80300000) >>> 2;
      if (value !== undefined) {
        const previous = control[index];
        control[index] = value;
        if (index === 0 && value === 12) {
          running = false; ready = false; command = 0; descriptorHalfwords = 0;
          downloadModule = 0; downloadWords = 0; loadReply = 0; residentModule = 0; wavetable = undefined;
        }
        if (index === 0 && previous === 12 && value === 13) {
          running = true; ready = true;
        }
        if (index === 2 && ready) {
          // ddload.c requests a quiescent loading window using the module
          // bitmap at +45e. It resumes only after uploading the NOR blocks
          // to DSP IDMA and clearing the bitmap (V1403 0x5c77a8/0x5c7888).
          const request = shared.getUint16(0x45e, true);
          if (value === 0 && (request & 0x8000) && !downloadModule) {
            downloadModule = request;
            downloadWords = 0;
            loadReply = 0x8888;
          } else if (value === 1 && !request && downloadWords && downloadModule) {
            residentModule = downloadModule & 0x7fff;
            downloadModule = 0;
            loadReply = 0x8888;
          }
        }
      }
      return control[index];
    }
    const offset = address - 0x50000000;
    if (size === 1 && offset >= 0 && offset < shared.byteLength && value === undefined) {
      const dataWord = access(address & ~1, 2);
      return (dataWord! >>> ((address & 1) * 8)) & 0xff;
    }
    if (offset < 0 || offset + size > shared.byteLength || (size !== 2 && size !== 4) || offset % size) return;
    if (offset === 0 && size === 2) {
      if (value !== undefined) {
        shared.setUint16(0, value, true);
        if (!value) ready = false;
      }
      return ready ? 0x5555 : shared.getUint16(0, true);
    }
    if (offset === 0x0e && size === 2) {
      if (value !== undefined) loadReply = value;
      return loadReply;
    }
    if (offset === 0x260 && size === 2) {
      if (value !== undefined) {
        command = value;
        if (running && shared.getUint16(2, true) === 0x6666 && (command === 0x1111 || command === 0x2222)) {
          installDescriptors();
          if (command === 0x2222) ready = true;
          command = 0;
        }
      }
      return command;
    }
    if (value !== undefined) {
      if (size === 2) shared.setUint16(offset, value, true);
      else shared.setUint32(offset, value, true);
      if (running && !ready && offset >= 0x20 && offset < 0x90 && size === 2) {
        if (offset === 0x20 + descriptorHalfwords * 2) descriptorHalfwords++;
      }
    }
    return size === 2 ? shared.getUint16(offset, true) : shared.getUint32(offset, true);
  }
  function frameInterrupt() {
    // V1403's L1 writes the frame request at ITCM +0x2e40. The next
    // frame accepts a consumed request (0) or a reported fault (0x1234).
    // DTIRQ is when the DSP samples the frame command (§10.1).
    if (ready && shared.getUint16(0x596, true) === 1) shared.setUint16(0x596, 0, true);
    // V1403 dspsyn.c (0x5c7300): the MCU publishes the bank, gain and
    // command-buffer addresses before starting the downloaded WT module.
    // The mailbox accepts the setup only with readable bank descriptors.
    if (!ready || residentModule !== (1 << 3) || !readMemory) return;
    const wtControl = shared.getUint16(0xae, true);
    if (wtControl === 1) {
      const bank = shared.getUint32(0x24, true), gains = shared.getUint32(0x28, true);
      const commands = shared.getUint32(0x34, true);
      if (!bank || !gains || !commands || ((bank | gains | commands) & 1)) return;
      readMemory(bank, 4);
      readMemory(gains, 2);
      wavetable = {commands, words: new Uint16Array(128)};
      shared.setUint16(0xae, 2, true);
    } else if (wtControl === 2 && wavetable) {
      // 0x5c74bc publishes up to 128 halfwords per RTMIDI buffer.
      const count = shared.getUint16(0x22, true);
      if (count > wavetable.words.length) throw new Error('MT6225 DSP 波表命令超出缓冲区');
      for (let i = 0; i < count; i++) wavetable.words[i] = readMemory(wavetable.commands + 2 * i, 2);
      shared.setUint16(0x22, 0, true);
    } else if (wtControl === 3 && wavetable) {
      wavetable = undefined;
      shared.setUint16(0xae, 0, true);
    }
  }
  return {access, patchTable, frameInterrupt};
}
