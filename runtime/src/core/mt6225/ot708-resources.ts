// SPDX-License-Identifier: MIT
import {sha256Digest} from '../sha256';
// The KN16Z030 resource initializer contains a second, linked copy of the
// language and customization region addresses. It also references their
// second-level tables immediately after the 0x34-byte MAUI preambles.
function locateImageTable(bytes: number[], view: DataView, base: number) {
  const label = new TextEncoder().encode('PLUTO240X320\0');
  for (let i = bytes.indexOf(label[0]); i >= 0; i = bytes.indexOf(label[0], i + 1)) {
    if (!label.every((b, j) => bytes[i + j] === b)) continue;
    const sizeAt = (i + label.length + 3) & ~3;
    if (sizeAt + 4 > bytes.length) continue;
    const count = view.getUint32(sizeAt, true);
    const start = sizeAt + 4;
    if (!count || count > 0xffff || start + count * 4 > bytes.length) continue;
    for (let n = 0; n < count; n++) {
      const offset = view.getUint32(start + n * 4, true) - base;
      if (offset < 0x400 || offset + 8 > bytes.length) break;
      const size = bytes[offset + 2] | bytes[offset + 3] << 8 | bytes[offset + 4] << 16;
      if (offset + 8 + size > bytes.length) break;
      if (n === count - 1) return {table: base + start, count: base + sizeAt};
    }
  }
}

// In CN16AS37 the named theme objects are outside the encoded prefix. Each
// object ends in a linked UTF-16 name pointer at +0x698, and starts with six
// pointers to its base style. Build a diagnostic index in ROM order. This
// does not determine the handset's active theme or reconstruct the prefix.
function readOt708Themes(view: DataView, base: number) {
  const themes = [];
  const nameOffset = 0x698;
  for (let end = 0x400 + nameOffset; end + 24 <= view.byteLength; end += 4) {
    if (view.getUint32(end, true) !== base + end + 4) continue;
    const start = end - nameOffset;
    const style = view.getUint32(start, true);
    if (style < base + 0x400 || style + 4 > base + start) continue;
    if (![4, 8, 12, 16, 20].every(offset => view.getUint32(start + offset, true) === style)) continue;
    const name = new TextDecoder('utf-16le').decode(new Uint8Array(view.buffer, view.byteOffset + end + 4, 20)).split('\0')[0];
    if (name) themes.push({address: base + start, name});
  }
  return themes;
}

async function sectionMatches(section: any, name: string, expectedHash: string) {
  if (section?.name !== name) return false;
  const digest = new Uint8Array(await sha256Digest(section.bytes));
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') === expectedHash;
}

// Build the V32 JAM directory from the service image's own packed file
// names, lengths and payloads. The generator aligns payloads to two bytes
// and inserts the suite JAR between its JAD and standalone manifest.
function readJavaCatalog(bytes: Uint8Array<ArrayBuffer>, view: DataView, base: number, indexBase: number) {
  const text = new TextDecoder();
  const jarOffset = 0x1e16de, jarSizeAt = 0x210a10;
  const jarSize = view.getUint32(jarSizeAt, true);
  const jarName = 0x2109fa;
  let name = jarSizeAt + 4;
  const names = [], files = [];
  for (let i = 0; i < 18; i++) {
    const end = bytes.indexOf(0, name);
    if (end <= name || end - name > 64) return;
    names.push(name);
    files.push(text.decode(bytes.subarray(name, end)));
    name = end + 1;
  }
  const sizes = (name + 3) & ~3;
  const namesAt = 44, dataAt = namesAt + 4 * names.length;
  const catalog = new DataView(new ArrayBuffer(dataAt + 4 * names.length));
  const header = [1, 1, indexBase + 36, indexBase + 40, base + jarSizeAt, names.length,
    indexBase + namesAt, indexBase + dataAt, base + sizes, base + jarName, base + jarOffset];
  header.forEach((v, i) => catalog.setUint32(i * 4, v, true));
  let cursor = 0x1e157c;
  for (const [i, file] of files.entries()) {
    const length = view.getUint32(sizes + 4 * i, true);
    catalog.setUint32(namesAt + 4 * i, base + names[i], true);
    catalog.setUint32(dataAt + 4 * i, base + cursor, true);
    if (file === '00000001_suite.jad') {
      const jad = text.decode(bytes.subarray(cursor, cursor + length));
      if (!jad.includes('MIDlet-Jar-Size: ' + jarSize + '\r\n') || !jad.includes('MIDlet-Jar-URL: Encore.jar\r\n')) return;
      cursor = (cursor + length + 1) & ~1;
      if (cursor !== jarOffset || view.getUint32(cursor, true) !== 0x04034b50 ||
          view.getUint32(cursor + jarSize - 22, true) !== 0x06054b50) return;
      cursor += jarSize;
    } else {
      cursor += length;
    }
    cursor = (cursor + 1) & ~1;
  }
  if (cursor === jarName && text.decode(bytes.subarray(cursor, cursor + 18)) === '00000001_suite.jar') return catalog;
}

// Produce the documented-by-image V32 descriptor layout for the diagnostic
// board. OT-706 and OT-800 raw parameter/customization images agree on the
// 32-byte release, resource classes 9/7 and trailing MAUI format marker.
// Only expose these fields and the target build's own linked addresses.
// Unknown length fields at +0x28/+0x2c stay inaccessible.
function createDiagnosticHeaders(rom: DataView, jump: any, study: any, customization: any, mappings: any) {
  const same = (a: any, b: any) => a.length === b.length && a.every((v: any, i: string|number) => v === b[i]);
  if (!same(jump.bytes.subarray(0, 48), study.bytes.subarray(0, 48)) ||
      !same(study.bytes.subarray(0, 32), customization.bytes.subarray(0, 32)) ||
      !same(jump.bytes.subarray(0x38, 0x50), jump.bytes.subarray(0xa0, 0xb8))) {
    throw new Error('包内重复的 MAUI 资源描述不一致');
  }
  const headers: [number, DataView][] = [];
  for (const [index, resourceClass, region] of [[0, 9, 2], [1, 7, 1]] as const) {
    const target = mappings[region][1];
    const view = new DataView(new ArrayBuffer(0x34));
    new Uint8Array(view.buffer, 0, 32).set(new Uint8Array(rom.buffer, rom.byteOffset + 0x14d0, 32));
    view.setUint32(0x20, resourceClass << 24, true);
    view.setUint32(0x24, target, true);
    view.setUint32(0x30, 0x12345678, true);
    headers.push([target, view], [mappings[0][1] + index * 0x34, view]);
  }
  return headers;
}

export async function mapOt708Resources(sections: any, rom: DataView, systemBase: number, report: (value0: string) => void, {factoryImage = false} = {}) {
  const linked = (address: number) => rom.getUint32(address - systemBase, true);
  const jumpBase = linked(0x08664730);
  const mappings: [string, number][] = [
    ['J', jumpBase],
    ['C', linked(0x08664768)],
    ['S', linked(0x08664790)]
  ];
  const pointers = new Map();
  // Private read-only diagnostic space, outside the linked J/C/S regions.
  const themeIndexBase = 0x09fff000;
  const javaIndexBase = themeIndexBase + 0x100;
  const imageCountsBase = themeIndexBase + 0x200;
  const imageCounts = new Map();
  const boardDefaults = new Map();
  let acousticDefault: any, reportedAcoustic = false;
  let nvDefaults: any, reportedNvDefaults = false;
  let themeIndex: DataView<ArrayBuffer>;
  let themeFonts: any;
  let javaIndex: DataView<ArrayBuffer>|undefined;
  const customization = sections.find((part: any) => part.name.startsWith('C'));
  const study = sections.find((part: any) => part.name.startsWith('S'));
  const jump = sections.find((part: any) => part.name.startsWith('J'));
  const [knownCustomization, knownStudy, knownJump] = await Promise.all([
    sectionMatches(customization, 'CN16AS37', 'de8f113a5f2163a622d8ff74b16bfbea1c9f9303f963ba4790311a36721e44da'),
    sectionMatches(study, 'SN16Z050', '051760996c1c6b5c16ca3a410d6b680109ad43e9feceee93fd4b39ed32187fde'),
    sectionMatches(jump, 'JN16Z030', '1257d6a1cd751be3a8df3c150b3fc3ea765514afb81c66868355b31cf63485ac')
  ]);
  if (linked(0x08664764) !== mappings[1][1] + 0x34 || linked(0x0866478c) !== mappings[2][1] + 0x34) {
    throw new Error('资源分段与固件二级表地址不一致');
  }
  pointers.set(jumpBase + 0x58, mappings[1][1]);
  pointers.set(jumpBase + 0x24, mappings[2][1]);
  const headers = knownCustomization && knownStudy && knownJump ?
    createDiagnosticHeaders(rom, jump, study, customization, mappings) : [];

  const regions = mappings.map(([type, base]) => {
    const part = sections.find((item: any) => item.name.startsWith(type));
    if (!part || part.length < 0x400) throw new Error('缺少有效的 ' + type + ' 资源分段');
    const view = new DataView(part.bytes.buffer, part.bytes.byteOffset, part.length);
    if (type === 'J') {
      const label = part.length - 20;
      if (view.getUint32(label - 4, true) !== base + label ||
          new TextDecoder().decode(part.bytes.subarray(label, label + 8)) !== part.name) {
        throw new Error('J 分段末尾的地址与版本标签不符');
      }
    }
    if (type === 'S' && knownStudy) {
      // The parameter ROM ends in four linked arrays of 23, 10, 9 and 2
      // pointers. The fifth entry of array two points to the version
      // record's parameter bytes at +0x1a. Its prefix stays unreadable.
      const tables = [0x38a0, 0x38fc, 0x3924, 0x3948];
      // The NV default copy at 0x085cb002 requests 191 bytes (r2 is 159
      // after memcpy subtracts its first 32-byte chunk). The linked
      // US acoustic profile in this same package lies beyond the encoded
      // prefix. Use its levels only for the diagnostic board's sound profile.
      if (factoryImage && new TextDecoder().decode(part.bytes.subarray(0x41c, 0x442)).startsWith('OT-MINI_AUDIO_ACOUSTIC_US_20090731_V06')) {
        const source = view.getUint32(tables[1] + 8, true) - base;
        if (source === 0x443) acousticDefault = {start: view.getUint32(tables[1] + 4, true), source, view};
      }
      const versionRecord = view.getUint32(tables[1] + 16, true) - 0x1a;
      pointers.set(base + 0x34, versionRecord);
      // Both unencoded V32 reference records (SN36B013 and SK17R050)
      // set these two configuration flags. Expose them as board defaults,
      // distinct from decoded SN16Z050 values.
      boardDefaults.set(versionRecord + 24, 1);
      boardDefaults.set(versionRecord + 25, 1);
      tables.forEach((offset, index) => pointers.set(base + 0x38 + index * 4, base + offset));
    }
    if (type === 'C') {
      // StandaloneRes reads an image pointer table and a pointer to its count
      // at second-level slots 7 and 8. The generator keeps both objects next
      // to its resolution label in the unencoded portion of this same ROM.
      const images = locateImageTable(part.bytes, view, base);
      if (images) {
        pointers.set(base + 0x50, images.table);
        pointers.set(base + 0x54, images.count);
      }
      if (knownCustomization) {
        // The kernel's CT78 descriptor gives 15 records of 310 bytes.
        // Entries 4..8 are identical; the clear suffix of entry 3 also
        // matches them, including the final field. Use that local template
        // for the first three slots in the service-image diagnostic.
        const nvType = 0xa02070;
        const nvSize = rom.getUint16(nvType + 2, true);
        const nvStart = view.getUint32(0x6f6c, true) - base;
        if (factoryImage && nvSize === 310 && rom.getUint16(nvType + 4, true) === 15 &&
            rom.getUint32(nvType + 20, true) === 0x38375443 && nvStart === 0x190) {
          const exemplar = part.bytes.subarray(nvStart + 3 * nvSize, nvStart + 4 * nvSize);
          const agrees = part.bytes.subarray(0x400, nvStart + 8 * nvSize)
            .every((byte: number, i: number) => byte === exemplar[(0x400 - nvStart + i) % nvSize]);
          if (agrees) {
            const first = new Uint8Array(3 * nvSize);
            for (let i = 0; i < 3; i++) first.set(exemplar, i * nvSize);
            nvDefaults = {base: base + nvStart, view: new DataView(first.buffer)};
          }
        }
        // Original version record, and the count/pointer pair for 16 stock
        // graphics (including the two animated Alcatel logos).
        pointers.set(base + 0x34, base + 0xd268);
        pointers.set(base + 0x38, base + 0x29b7d8);
        // StandaloneRes adds 8, 0xb00, 0xf68, 0x13d0, 0x1608 and 0x1958
        // to the ringtone catalog. All six land on named audio records with
        // valid size and payload pointers in this C image.
        pointers.set(base + 0x3c, base + 0x1df9f4);
        pointers.set(base + 0x40, base + 0x626d9c); // count and auxiliary map pointer
        pointers.set(base + 0x44, base + 0x6f00);
        pointers.set(base + 0x48, base + 0x37f94); // includes bookmark strings
        // The six-item auxiliary resource table and its preceding count.
        pointers.set(base + 0x60, base + 0x62b010);
        pointers.set(base + 0x64, base + 0x62b00c);
        // The two leading JAM fields delimit the installed suites. This ROM
        // contains exactly one factory suite, ID 00000001. The bound in
        // the JAD, the ZIP extent and the stored JAR length agree.
        javaIndex = readJavaCatalog(part.bytes, view, base, javaIndexBase);
        if (javaIndex) pointers.set(base + 0x68, javaIndexBase);
        pointers.set(base + 0x6c, base + 0x7c8280); // language records, count and tables
        pointers.set(base + 0x70, base + 0x63c050); // count and UTC offset records
        pointers.set(base + 0x78, base + 0x64e118); // multitap input maps
        pointers.set(base + 0x7c, base + 0x63bbc4); // two map pointers and entry count
        // Every sorted range is (first ID, last ID, first index). Validate
        // coverage against its adjacent index array and the image pool.
        const imageMaps = [
          [0x625c20, 0x626802, 0x626d60, 1357],
          [0x626d60, 0x626d80, 0x626d8c, 16]
        ];
        const mapRoot = view.getUint32(0xd268 + 0xd0, true);
        imageMaps.forEach(([indices, ranges, end, poolSize], i) => {
          let nextIndex = 0, previousId = -1;
          for (let pos = ranges; pos < end; pos += 6) {
            const first = view.getUint16(pos, true), last = view.getUint16(pos + 2, true);
            if (first <= previousId || last < first || view.getUint16(pos + 4, true) !== nextIndex) {
              throw new Error('图像资源 ID 区间不连续');
            }
            nextIndex += last - first + 1;
            previousId = last;
          }
          if (indices + 2 * nextIndex !== ranges) throw new Error('图像资源索引长度不符');
          for (let pos = indices; pos < ranges; pos += 2) {
            if (view.getUint16(pos, true) >= poolSize) throw new Error('图像资源索引超出图像池');
          }
          const slot = mapRoot + i * 16, count = imageCountsBase + i * 4;
          imageCounts.set(count, nextIndex);
          imageCounts.set(count + 2, (end - ranges) / 6);
          pointers.set(slot, count);
          pointers.set(slot + 4, base + indices);
          pointers.set(slot + 8, count + 2);
          pointers.set(slot + 12, base + ranges);
        });
        const themes = readOt708Themes(view, base);
        if (themes.map(theme => theme.name).join(',') === 'Blue,Pink,Grey') {
          themeIndex = new DataView(new ArrayBuffer(4 + themes.length * 4));
          themeIndex.setUint32(0, themes.length, true);
          themes.forEach((theme, i) => themeIndex.setUint32(4 + i * 4, theme.address, true));
          pointers.set(base + 0x58, themeIndexBase + 4);
          pointers.set(base + 0x5c, themeIndexBase);
          if (factoryImage) {
            // All three CN16AS37 themes refer to these three packed fonts.
            // The corresponding OT-706 and OT-800 theme tables agree on all
            // 24 bytes. Use matching KN16Z030 font templates as the source.
            const bytes = new Uint8Array(24);
            bytes.set(new Uint8Array(rom.buffer, rom.byteOffset + 0xa06da4, 16));
            bytes.set(new Uint8Array(rom.buffer, rom.byteOffset + 0xa06dec, 8), 16);
            themeFonts = {base: base + 0x168, view: new DataView(bytes.buffer)};
          }
        }
      }
    }
    return {base, view, part};
  });
  return function readResource(address: number, size: number) {
    if (themeFonts && address >= themeFonts.base && address + size <= themeFonts.base + themeFonts.view.byteLength) {
      return themeFonts.view[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](address - themeFonts.base, true);
    }
    if (nvDefaults && address >= nvDefaults.base && address < nvDefaults.base + (0x400 - 0x190) &&
        address + size <= nvDefaults.base + nvDefaults.view.byteLength) {
      if (!reportedNvDefaults) {
        report?.('诊断使用包内相同的 CT78 默认记录初始化前三项');
        reportedNvDefaults = true;
      }
      return nvDefaults.view[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](address - nvDefaults.base, true);
    }
    if (acousticDefault && address >= acousticDefault.start && address + size <= acousticDefault.start + 191) {
      if (!reportedAcoustic) {
        report?.('诊断音量参数取自同一刷机包的 OT-MINI 美国版声学配置');
        reportedAcoustic = true;
      }
      return acousticDefault.view[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](acousticDefault.source + address - acousticDefault.start, true);
    }
    if (size === 2 && imageCounts.has(address)) return imageCounts.get(address);
    if (size === 1 && boardDefaults.has(address)) {
      report?.('读取同代机型的硬件配置默认值 · 0x' + address.toString(16));
      return boardDefaults.get(address);
    }
    for (const [start, view] of headers) {
      const offset = address - start;
      if (offset < 0 || offset + size > 0x34 || (offset < 0x30 && offset + size > 0x28)) continue;
      if (offset === 0x20 && start === mappings[2][1]) report?.('诊断按 MAUI 原厂格式重建资源版本头');
      return view[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](offset, true);
    }
    const javaOffset = address - javaIndexBase;
    if (javaIndex && javaOffset >= 0 && javaOffset + size <= javaIndex.byteLength) {
      if (javaOffset === 0) report?.('固件读取预装 Java 目录 · Encore.jar（1 个 MIDlet 套件）');
      return javaIndex[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](javaOffset, true);
    }
    const indexOffset = address - themeIndexBase;
    if (themeIndex && indexOffset >= 0 && indexOffset + size <= themeIndex.byteLength) {
      if (indexOffset === 0 && size === 4) report?.('固件读取诊断重建的主题数量 · Blue、Pink、Grey');
      return themeIndex[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](indexOffset, true);
    }
    for (const {base, view, part} of regions) {
      const offset = address - base;
      if (offset < 0 || offset + size > view.byteLength) continue;
      if (offset >= 0x400) return view[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](offset, true);
      if (size === 4 && pointers.has(address)) return pointers.get(address);
      throw new Error('读取 ' + part.name + ' 尚待还原的资源表 · 0x' + address.toString(16));
    }
  };
}
