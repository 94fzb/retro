// SPDX-License-Identifier: MIT
function readAutoSelect(ids: number[], byteOffset: number) {
  const id = ids[[0, 2, 0x1c, 0x1e].indexOf(byteOffset)];
  if (id === undefined) throw new Error('未实现的 NOR 识别寄存器');
  return id;
}

// The JEDEC ID bus is at the physical chip select, independent of the
// writable file-system window. Word address 555h is byte address AAAh.
export function createNorChipPort(chipBase: number, hiddenBase: number, ids: number[], bytes: Uint8Array | undefined, onFirstRead: () => void) {
  const memory = bytes && new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const spansion = ids[0] === 0x0001;
  let mode = 'array', phase = 0, observed = false;
  return function access(address: number, size: number, value?: number) {
    const offset = address - hiddenBase;
    const command = address - chipBase;
    if (value === undefined) {
      if (mode === 'identify' && command >= 0 && command < 0x20 && size === 2) {
        return readAutoSelect(ids, command);
      }
      if (mode === 'hidden' && offset >= 0 && offset < 512) {
        if (offset + size > (memory?.byteLength ?? 512)) throw new Error('闪存隐藏区备份缺少固件请求的字节');
        // S29WS-N Secured Silicon Sector table reserves words 00h..7Fh for the factory.
        if (spansion && !memory && offset < 256) throw new Error('缺少 Spansion 闪存的原厂只读区数据');
        if (!observed) { onFirstRead?.(); observed = true; }
        return memory ? memory[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](offset, true) : 2 ** (size * 8) - 1;
      }
      return;
    }
    if (size !== 2 || (command !== 0 && command !== 0xaaa && command !== 0x554)) return;
    if (command === 0 && (value === 0xf0 || value === 0xff) && mode !== 'hidden') { mode = 'array'; phase = 0; }
    else if (phase === 0 && command === 0xaaa && value === 0xaa) phase = 1;
    else if (phase === 1 && command === 0x554 && value === 0x55) phase = 2;
    else if (phase === 2 && mode === 'array' && command === 0xaaa && value === 0x88) { mode = 'hidden'; phase = 0; }
    else if (phase === 2 && mode === 'array' && command === 0xaaa && value === 0x90) { mode = 'identify'; phase = 0; }
    else if (phase === 2 && mode === 'hidden' && command === 0xaaa && value === 0x90) phase = 3;
    else if (phase === 3 && command === 0 && value === 0) { mode = 'array'; phase = 0; }
    else throw new Error('未实现的闪存总线命令 0x' + value.toString(16));
    return 0;
  };
}

// x16 AMD-command-set NOR. Only the handset's file-system area is writable.
export function createFileSystemNor(base: number, regions: any, ids: number[], storage: {norBytes?: Uint8Array} = {}, onFirstPageProgram?: ((arg0: string) => void)|undefined) {
  const length = regions.reduce((sum: number, [size, count]: any[]) => sum + size * count, 0);
  // Memory cells survive a power cycle. Command phases and the program
  // buffer below belong to this individual instance of the controller.
  const bytes = storage.norBytes ??= new Uint8Array(length).fill(0xff);
  if (bytes.length !== length) throw new Error('虚拟 NOR 容量与固件指定的几何布局不符');
  const memory = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const spansion = ids[0] === 0x0001;
  let phase = 'array';
  const page = new Uint16Array(8);
  let pageStart = 0, pageWords = 0;
  const buffer = new Map();
  let bufferSector: any, bufferLine, remainingWords: number;
  function sectorBounds(offset: number) {
    let region = 0;
    for (const [size, count] of regions) {
      if (offset < region + size * count) {
        const sector = region + Math.floor((offset - region) / size) * size;
        return [sector, sector + size];
      }
      region += size * count;
    }
  }
  return function access(address: number, size: number, value?: number) {
    const offset = address - base;
    if (offset < 0 || offset + size > length) return;
    if (value === undefined) {
      if (phase === 'identify' && size === 2) {
        return readAutoSelect(ids, offset & 0xff);
      }
      return memory[('getUint' + size * 8) as 'getUint8' | 'getUint16' | 'getUint32'](offset, true);
    }
    if (size !== 2 || offset % 2) throw new Error('不支持的 NOR 写入宽度');
    const commandAddress = offset & 0xfff;
    const start = commandAddress === 0xaaa, confirm = commandAddress === 0x554;
    if (phase === 'bufferCount') {
      if (sectorBounds(offset)![0] !== bufferSector || value >= 32) throw new Error('Spansion 写缓冲计数无效');
      remainingWords = value + 1;
      bufferLine = undefined;
      phase = 'bufferData';
    } else if (phase === 'bufferData') {
      const line = offset & ~63;
      bufferLine ??= line;
      if (line !== bufferLine || sectorBounds(offset)![0] !== bufferSector) throw new Error('Spansion 写缓冲跨越页或扇区');
      buffer.set(offset, value);
      if (--remainingWords === 0) phase = 'bufferConfirm';
    } else if (phase === 'bufferConfirm') {
      if (sectorBounds(offset)![0] !== bufferSector || value !== 0x29) throw new Error('Spansion 写缓冲确认命令无效');
      for (const [dst, data] of buffer) memory.setUint16(dst, memory.getUint16(dst, true) & data, true);
      buffer.clear();
      onFirstPageProgram?.('Spansion 写缓冲编程');
      onFirstPageProgram = undefined;
      phase = 'array';
    } else if (phase === 'page') {
      if (!pageWords) pageStart = offset;
      if (pageStart % 16 || offset !== pageStart + pageWords * 2) throw new Error('NOR 页编程地址不连续');
      page[pageWords++] = value;
      if (pageWords === page.length) {
        for (let i = 0; i < page.length; i++) {
          const dst = pageStart + i * 2;
          memory.setUint16(dst, memory.getUint16(dst, true) & page[i], true);
        }
        onFirstPageProgram?.('Toshiba 页编程');
        onFirstPageProgram = undefined;
        phase = 'array';
      }
    } else if (phase === 'program') {
      memory.setUint16(offset, memory.getUint16(offset, true) & value, true);
      phase = 'array';
    } else if (value === 0xf0 || value === 0xff) phase = 'array';
    else if (phase === 'array' && start && value === 0xaa) phase = 'unlock';
    else if (phase === 'unlock' && confirm && value === 0x55) phase = 'command';
    else if (phase === 'command' && start && value === 0x90) phase = 'identify';
    else if (phase === 'command' && start && value === 0xa0) phase = 'program';
    else if (phase === 'command' && spansion && value === 0x25) {
      bufferSector = sectorBounds(offset)![0];
      phase = 'bufferCount';
    }
    else if (phase === 'command' && !spansion && start && value === 0xe6) { pageWords = 0; phase = 'page'; }
    else if (phase === 'command' && start && value === 0x80) phase = 'erase';
    else if (phase === 'erase' && start && value === 0xaa) phase = 'eraseUnlock';
    else if (phase === 'eraseUnlock' && confirm && value === 0x55) phase = 'eraseSector';
    else if (phase === 'eraseSector' && value === 0x30) {
      const [begin, end] = sectorBounds(offset)!;
      bytes.fill(255, begin, end);
      phase = 'array';
    } else throw new Error('未实现的 NOR 命令 0x' + value.toString(16) + ' · ' + phase);
    return 0;
  };
}
