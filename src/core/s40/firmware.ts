// SPDX-License-Identifier: MIT
const decoder = new TextDecoder('latin1');
const releasePattern = /V ([\d.]+)\r?\n([\d-]+)\r?\n((?:RM|RH)-\d+)/;
const maxFlashSize = 128 * 1024 * 1024;
const viewOf = (b: Uint8Array<ArrayBuffer>) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const textAt = (b: Uint8Array<ArrayBuffer>, offset: number, length: number) => decoder.decode(b.subarray(offset, offset + length)).split('\0', 1)[0];

interface FlashChunk {
  address: number;
  bytes: Uint8Array<ArrayBuffer>;
  variant: string;
}

function parseContainer(bytes: Uint8Array<ArrayBuffer>, name: string) {
  const fail = (message: string): never => { throw new Error(name + '：' + message); };
  if (bytes.length < 13 || bytes[0] !== 0xb2) fail('需要 BB5 刷写文件');
  const view = viewOf(bytes);
  let pos = 5 + view.getUint32(1);
  if (pos >= bytes.length) fail('刷写文件被截断');
  const headerEnd = pos;
  const chunks = [];
  while (pos < bytes.length) {
    if (pos + 4 > bytes.length) fail('刷写块头被截断');
    const [type, version, sub, len] = bytes.subarray(pos, pos + 4);
    const cert = type === 0x5d && ((sub === 0x27 && len === 45) || (sub === 0x28 && len === 67));
    if (version !== 1 || !(cert || (type === 0x54 && sub === 0x17 && len === 14))) fail('尚未支持的刷写块格式');
    const start = pos + 5 + len;
    if (start > bytes.length) fail('刷写块头被截断');
    let sum = 0;
    for (let i = pos + 1; i < start; i++) sum += bytes[i];
    if ((sum & 255) !== 255) fail('刷写块头校验失败');
    const field = pos + (cert ? 41 : 10);
    const size = view.getUint32(field);
    const address = view.getUint32(field + 4);
    const end = start + size;
    if (!size || end > bytes.length || address + size > maxFlashSize) fail('刷写块大小或地址越界');
    let even = 0, odd = 0;
    for (let i = start; i < end; i += 2) {
      even ^= bytes[i];
      if (i + 1 < end) odd ^= bytes[i + 1];
    }
    if ((even << 8 | odd) !== view.getUint16(pos + (cert ? 39 : 7))) fail('刷写数据校验失败');
    const variant = cert ? Array.from(bytes.subarray(pos + 4, pos + 24), byte => byte.toString(16).padStart(2, '0')).join('') : '';
    chunks.push({ address, bytes: bytes.subarray(start, end), variant });
    pos = end;
  }
  // The final F7 header field records the number of this file's blocks. In
  // MCU files it omits the trailing NOR configuration data block.
  if (headerEnd >= 8 && bytes[headerEnd - 8] === 0xf7 && bytes[headerEnd - 7] === 6) {
    const declared = view.getUint32(headerEnd - 6);
    const extra = chunks.length >= 2 && chunks[chunks.length - 1].address < chunks[chunks.length - 2].address && chunks.some(c => c.variant) ? 1 : 0;
    if (chunks.length !== declared + extra) fail('刷写块数量校验失败');
  }
  return chunks;
}

function readPartitions(chunk: Pick<FlashChunk, 'bytes'>) {
  const parts = new Map<string, {offset: number; length: number}>();
  const view = viewOf(chunk.bytes);
  for (let i = 0; i + 32 <= chunk.bytes.length; i += 32) {
    const offset = view.getUint32(i, true);
    if (offset === 0xffffffff) break;
    const name = textAt(chunk.bytes, i + 20, 12);
    if (parts.has(name)) throw new Error('分区目录含重复条目');
    parts.set(name, { offset, length: view.getUint32(i + 4, true) });
  }
  return parts;
}

// The little-endian PPM's first TEXT chunk contains one aligned subchunk
// per language. Its four-byte name distinguishes ZH00 and ZH10.
function readLanguages(chunks: FlashChunk[]) {
  const first = chunks[0], header = first.bytes;
  if (header.length < 0x58 || textAt(header, 0x4c, 4) !== 'TXET') return [];
  const length = viewOf(header).getUint32(0x48, true) + 0x44;
  if (length > chunks.reduce((n, c) => n + c.bytes.length, 0)) return [];
  const data = new Uint8Array(length);
  for (const chunk of chunks) {
    const at = chunk.address - first.address;
    if (at >= 0 && at < length) data.set(chunk.bytes.subarray(0, length - at), at);
  }
  const view = viewOf(data), languages = [];
  for (let at = 0x58; at + 16 <= length;) {
    const size = view.getUint32(at + 4, true), code = textAt(data, at + 8, 4);
    if (size < 16 || size > length - at) return [];
    if (/^[A-Z]{2}[0-9]{2}$/.test(code)) languages.push(code);
    at += Math.ceil(size / 4) * 4;
  }
  return languages;
}

export function loadFirmware(files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>) {
  const groups = new Map<string, {name: string; chunks: FlashChunk[]}>();
  for (const [name, bytes] of files) {
    const role = /\.mcusw$/i.test(name) ? 'mcu' : /\.ppm(?:_\w+)?$/i.test(name) ? 'ppm' :
      /\.image(?:_\w+)?$/i.test(name) ? 'content' : null;
    if (!role) continue;
    if (groups.has(role)) throw new Error('一次请选择同一套固件，每类文件各一份');
    groups.set(role, { name, chunks: parseContainer(bytes, name) });
  }
  if (!['mcu', 'ppm', 'content'].every(k => groups.has(k))) throw new Error('请选择同一版本的 MCU、PPM 和 IMAGE 三个文件');
  const mcu = groups.get('mcu')!.chunks;
  const toc = mcu.find((c) => textAt(c.bytes, 20, 12) === 'SWBL');
  if (!toc) throw new Error('未找到 BB5 主分区目录');
  const partitions = readPartitions(toc);
  if (!['NOLO', 'MCUSW', 'PPM'].every(k => partitions.has(k))) throw new Error('该固件的分区布局尚未支持');
  const ppm = groups.get('ppm')!.chunks[0];
  const release = releasePattern.exec(textAt(ppm.bytes, 4, 128));
  if (!release || textAt(ppm.bytes, 1, 3) !== 'MPP' || ppm.address !== toc.address + partitions.get('PPM')!.offset)
    throw new Error('PPM 的设备信息或分区地址不匹配');
  const [, version, date, model] = release;
  const stamp = new TextEncoder().encode(release[0]);
  const os = partitions.get('MCUSW')!;
  const osStart = toc.address + os.offset;
  const segments = new Map<number, Uint8Array<ArrayBuffer>>(), variants = new Map<number, Map<string, Uint8Array<ArrayBuffer>>>();
  for (const { name, chunks } of groups.values()) {
    const tag = /^(rm|rh)-?(\d+)_{1,2}([\d]+\.[\d]+)/i.exec(name);
    if (tag && (tag[1].toUpperCase() + '-' + tag[2] !== model || tag[3] !== version))
      throw new Error('文件与固件机型或版本不匹配：' + name);
    for (const c of chunks) {
      if (c.variant) {
        if (!variants.has(c.address)) variants.set(c.address, new Map());
        const bank = variants.get(c.address)!;
        if (bank.has(c.variant) || segments.has(c.address)) throw new Error('重复的刷写块');
        bank.set(c.variant, c.bytes);
      } else {
        if (segments.has(c.address) || variants.has(c.address)) throw new Error('重复的数据地址');
        segments.set(c.address, c.bytes);
      }
    }
  }
  // Match the embedded MCU release to the PPM, even when files were renamed.
  const pages = mcu.filter((c) => !c.variant && c.address >= osStart && c.address < osStart + os.length);
  const found = pages.some(({ bytes }) => {
    let at = bytes.indexOf(stamp[0]);
    while (at !== -1) {
      if (stamp.every((v, i) => bytes[at + i] === v)) return true;
      at = bytes.indexOf(stamp[0], at + 1);
    }
    return false;
  });
  if (!found) throw new Error('MCU 与 PPM 的内置版本不匹配');
  return { model, version, date, languages: readLanguages(groups.get('ppm')!.chunks),
    ppmName: groups.get('ppm')!.name, tocAddress: toc.address, partitions, segments, variants };
}

// RM-303 stores the startup recording in the little-endian PPM TONE directory.
// Subchunk lengths include the UTF-16 name and alignment padding.
function findWakeupTone(ppm: Uint8Array<ArrayBuffer>) {
  const view = viewOf(ppm);
  for (let chunk = 0x44; chunk + 20 <= ppm.length;) {
    const size = view.getUint32(chunk + 4, true), end = chunk + size;
    if (size < 20 || end > ppm.length) return;
    if (textAt(ppm, chunk + 8, 4) === 'ENOT') {
      for (let sub = chunk + 20; sub + 24 <= end;) {
        const length = view.getUint32(sub + 4, true);
        if (length < 24 || sub + length > end) return;
        if (textAt(ppm, sub + 8, 4) === 'U002') {
          const offset = sub + 24 + 2 * ppm[sub + 17];
          const bytes = view.getUint32(sub + 20, true);
          if (bytes >= 7 && offset + bytes <= sub + length &&
              ppm[offset] === 255 && (ppm[offset + 1] & 0xf6) === 0xf0) return {offset, bytes};
          return;
        }
        sub += Math.ceil(length / 4) * 4;
      }
      return;
    }
    chunk += Math.ceil(size / 4) * 4;
  }
}

export function mapFlash(image: ReturnType<typeof loadFirmware>, board: {variant: string; norBase: number}) {
  const segments = new Map(image.segments);
  for (const [address, bank] of image.variants) {
    const bytes = bank.get(board.variant);
    if (!bytes) throw new Error('此固件缺少所选主板的刷写块');
    segments.set(address, bytes);
  }
  const ordered = [...segments].sort(([a], [b]) => a - b);
  let end = 0;
  for (const [a, bytes] of ordered) {
    if (a < end) throw new Error('刷写地址重叠');
    end = a + bytes.length;
  }
  const nor = new Uint8Array(end).fill(0xff);
  for (const [a, bytes] of ordered) nor.set(bytes, a);
  function entryOf(name: string) {
    const { offset, length } = image.partitions.get(name)!;
    const header = segments.get(image.tocAddress + offset);
    if (!header || header.length < 32) throw new Error('缺少分区头：' + name);
    const entry = viewOf(header).getUint32(28, true);
    if (entry >= length || (entry & 3)) throw new Error('无效的分区入口：' + name);
    return board.norBase + offset + entry;
  }
  const flashBase = board.norBase - image.tocAddress;
  const system = image.partitions.get('MCUSW')!;
  const physicalSystem = image.tocAddress + system.offset;
  const systemHeader = segments.get(physicalSystem);
  const entry = entryOf('MCUSW');
  // NOLO reads the code entry from the signed BB5 v2 header at 0x148.
  const offset = systemHeader && systemHeader.length >= 0x14c ? viewOf(systemHeader).getUint32(0x148, true) : undefined;
  const physicalEntry = offset !== undefined && offset >= 0x14c && offset < system.length && !(offset & 3) ? physicalSystem + offset : undefined;
  const dsp = image.partitions.get('DSP0');
  // Service 12 takes a physical PA header address. Resolve names from
  // the selected flash variant; releases can add entries and move headers.
  const applications = new Map();
  const pa = image.partitions.get('PASUBTOC');
  if (pa) {
    const start = image.tocAddress + pa.offset;
    const directory = nor.subarray(start, start + pa.length);
    for (const [name, part] of readPartitions({ bytes: directory })) {
      if (part.length && part.offset + part.length <= directory.length)
        applications.set(start + part.offset, { name, length: part.length });
    }
  }
  const ppm = image.partitions.get('PPM')!, ppmStart = image.tocAddress + ppm.offset;
  const tone = image.model === 'RM-303' && findWakeupTone(nor.subarray(ppmStart, ppmStart + ppm.length));
  return { nor, flashBase, entry, loaderEntry: entryOf('NOLO'), physicalEntry, tocAddress: image.tocAddress,
    startupTone: tone ? { start: ppmStart + tone.offset, length: tone.bytes } : undefined,
    model: image.model, mcuStart: physicalSystem, mcuLength: system.length, applications,
    dspStart: dsp && image.tocAddress + dsp.offset, dspLength: dsp?.length };
}
