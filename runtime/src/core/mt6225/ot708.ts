// SPDX-License-Identifier: MIT
import {sha256Digest} from '../sha256';
// The Alcatel service package concatenates the payloads, not their NOR addresses.
const signature = 'POL_ALC_O708_PACKFLS';
const fieldMask = [0x34, 0x95, 0xad, 0xc4, 0x56, 0x89, 0xfd, 0x3a];
const decoder = new TextDecoder('ascii');
const wide = new TextDecoder('utf-16le');

function readLanguageRecords(bytes: Uint8Array<ArrayBuffer>) {
  const locales = new Set<string>();
  // MAUI's 96-byte language records include the UTF-16 display name, the
  // language dial string at +40 and an eight-byte locale field at +88.
  for (let i = bytes.indexOf(0x2a, 40); i >= 0 && i + 56 <= bytes.length; i = bytes.indexOf(0x2a, i + 1)) {
    if (bytes[i + 1] !== 0x23 || !/^\*#\d{4}#$/.test(ascii(bytes, i, 8))) continue;
    const tag = ascii(bytes, i + 48, 8);
    const label = wide.decode(bytes.subarray(i - 40, i)).split('\0')[0];
    if (/^[a-z]{2}-[A-Z]{2}$/.test(tag) && label.trim().length) locales.add(tag);
  }
  return [...locales];
}

export async function verifyOt708System(main: BufferSource) {
  const digest = new Uint8Array(await sha256Digest(main));
  if (Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') !==
      'd363aa8cf76c00dac6bcc2e249bccf42115c12e1c5cea84ceda9fce92140a25a') {
    throw new Error('此系统诊断适用于 KN16Z030，固件代码版本不匹配');
  }
}

function ascii(bytes: Uint8Array<ArrayBuffer>, offset: number, length: number) {
  const field = bytes.subarray(offset, offset + length);
  const end = field.indexOf(0);
  return decoder.decode(end < 0 ? field : field.subarray(0, end));
}

function descriptorField(bytes: Uint8Array<ArrayBuffer>, offset: number) {
  return String.fromCharCode(...fieldMask.map((mask, i) => bytes[offset + i] ^ mask));
}

export function readOt708Package(bytes: Uint8Array<ArrayBuffer>) {
  if (ascii(bytes, 0, signature.length) !== signature) throw new Error('需要 OT-708 的 PACKFLS 刷机包');
  let cursor = signature.length;
  const descriptors: {name: string; length: number}[] = [];
  const names = new Set();
  while (cursor + 32 <= bytes.length) {
    const tag = ascii(bytes, cursor, 2);
    if (tag !== 'NV' && tag !== 'PT') break;
    if ([18, 20, 30].some(n => ascii(bytes, cursor + n, 2) !== tag)) throw new Error('分段标记损坏');
    const name = descriptorField(bytes, cursor + 2);
    const length = descriptorField(bytes, cursor + 10);
    const tail = descriptorField(bytes, cursor + 22);
    if (!/^[A-Z0-9]{8}$/.test(name) || names.has(name) || !/^\d{8}$/.test(length) || Number(length) === 0) {
      throw new Error('分段名称或长度无效');
    }
    // X is the standalone customization record. Its trailer field is zero.
    if (!/^\d{8}$/.test(tail) || Number(tail) !== (name.startsWith('X') ? 0 : Number(length) % 512)) {
      throw new Error('分段尾扇区长度不符');
    }
    descriptors.push({name, length: Number(length)});
    names.add(name);
    cursor += 32;
  }
  const sections = descriptors.map(part => {
    const offset = cursor;
    cursor += part.length;
    if (cursor > bytes.length) throw new Error('刷机包分段被截断');
    return {...part, offset, bytes: bytes.subarray(offset, cursor)};
  });
  if (cursor !== bytes.length) throw new Error('分段长度与文件不一致');
  const boot = sections.find(part => part.name.startsWith('B'))?.bytes;
  const main = sections.find(part => part.name.startsWith('K'))?.bytes;
  if (!boot || !main || main.length < 0x15a0 || ascii(main, 0x1000, 16) !== 'MTK_SEC_INFO' ||
      ascii(main, 0x1018, 32) !== 'JRDHUIZHOU_MT6225_OTMINI_SERIES' ||
      ascii(main, 0x1440, 16) !== 'MTK_ROMINFO_v07') throw new Error('无法识别此 OT-708 系统段');
  const footer = boot.length - 0x84;
  if (footer < 0 || ascii(boot, footer, 24) !== 'MTK_BLOADER_INFO_v02' ||
      ascii(boot, footer + 0x78, 8) !== 'MTK_BIN' ||
      new DataView(boot.buffer, boot.byteOffset + footer).getUint32(0x80, true) !== 0x84) {
    throw new Error('引导程序尾部无效');
  }
  const customization = sections.find(part => part.name.startsWith('C'));
  const languages = customization ? readLanguageRecords(customization.bytes) : [];
  return {sections, main, boot, languages, version: ascii(main, 0x14d0, 64), bootName: ascii(boot, footer + 24, 64)};
}
