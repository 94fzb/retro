// SPDX-License-Identifier: MIT
import {createVirtualRecords} from './virtual-records.js';
// KN16Z030 service-image adapter for the startup routine described by ROMINFO.
// This particular image already contains the plaintext Thumb routine. The
// CPU still copies every word through the peripheral, calculates its own CRC
// and runs its own code. This adapter cannot decode other data or a NOR dump.
export function createOt708FactoryCodePort(main: Uint8Array<ArrayBuffer>, factoryRecord: any, onRecordRead: () => void, onLocalWrite: () => void, storage: {records?: ReturnType<typeof createVirtualRecords>} = {}) {
  const rom = new DataView(main.buffer, main.byteOffset, main.byteLength);
  const offset = rom.getUint32(0x1578, true);
  const length = rom.getUint32(0x157c, true);
  if (offset < 4 || !length || length % 4 || offset + length > main.length) {
    throw new Error('ROMINFO 启动例程范围无效');
  }
  const payload = main.subarray(offset, offset + length);
  // The checksum routine at 0x086805e4 uses a reflected CRC32 with this
  // caller-supplied start value and no final inversion.
  let crc = 0x2be;
  for (const byte of payload) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  if ((crc >>> 0) !== rom.getUint32(0x1574, true)) throw new Error('刷机包中的启动例程与原厂 CRC 不符');
  const expectedSeed = rom.getUint32(offset - 4, true);
  const localRecords = factoryRecord && (storage.records ??= createVirtualRecords());
  let reportedLocal = false;
  let control = 0, seed = 0, source: number|undefined, cursor = 0;
  return function transfer(register: number, size: number, value: number|undefined, recordSource?: number) {
    if (size === 4) {
      switch (register) {
        case 0:
          if (value === undefined) return control;
          control = value & 15;
          return;
        case 8:
          if (value !== undefined) { seed = value >>> 0; cursor = 0; source = undefined; return; }
          break;
        case 4:
          if (value !== undefined) { source = value >>> 0; return; }
          break;
        case 12:
        case 16:
          if (register === 16 && value === undefined && control === 2 && seed === expectedSeed && cursor < length) {
            const word = rom.getUint32(offset + cursor, true);
            if (word === source) { cursor += 4; source = undefined; return word; }
          }
          // This optional service-image profile supplies the known factory
          // record at the firmware's decoded-data interface. Only accept the
          // original record, its NOR base and an in-order word-for-word read.
          if (register === 16 && value === undefined && factoryRecord && recordSource === factoryRecord.base &&
              control === 14 && seed === 0xfedcba98 && cursor < factoryRecord.view.byteLength) {
            const word = factoryRecord.view.getUint32(cursor, true);
            if (word === source) {
              cursor += 4;
              source = undefined;
              if (cursor === factoryRecord.view.byteLength) onRecordRead();
              return word;
            }
          }
          if (localRecords && value === undefined && source !== undefined && control === 14 && recordSource !== undefined && recordSource < 0x800000) {
            const writing = register === 12;
            const word = localRecords(writing, seed, cursor, source);
            if (word !== undefined) {
              cursor += 4;
              source = undefined;
              if (writing && !reportedLocal) {
                reportedLocal = true;
                onLocalWrite();
              }
              return word;
            }
          }
      }
    }
    throw new Error('此芯片请求超出已核对的刷机包启动例程');
  };
}
