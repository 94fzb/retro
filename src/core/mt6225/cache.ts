// SPDX-License-Identifier: MIT
// MT6225 data sheet §§3.6–3.7. Memory remains write-through. Cache tags
// model the firmware-visible 48-bit counters and invalidate operations.
export function createMt6225Cache() {
  const tags = new Int32Array(512).fill(-1);
  const nextWay = new Uint8Array(256);
  const counts = new Float64Array(4);
  const cacheRegions = new Uint32Array(8);
  const protection = new Uint32Array(8).fill(0xc0);
  // The smallest selectable region is 1 KiB. All addresses on the same
  // page select the same descriptor until the guest rewrites the region table.
  const pageTags = new Int32Array(256).fill(-1);
  const cacheIndex = new Int8Array(256), protectionIndex = new Int8Array(256);
  let control = 0;
  function regionOf(regions: Uint32Array, address: number) {
    for (let i = 0; i < regions.length; i++) {
      const r = regions[i];
      if (!(r & 1)) continue;
      const size = 1024 * 2 ** ((r >>> 1) & 31);
      if (Math.floor(address / size) === Math.floor(((r & 0xfffffc00) >>> 0) / size)) return i;
    }
    return -1;
  }
  function observe(address: number, write: boolean) {
    if (!(control & 3)) return;
    const page = address >>> 10, slot = (page ^ (page >>> 8)) & 255;
    if (pageTags[slot] !== page) {
      pageTags[slot] = page;
      cacheIndex[slot] = regionOf(cacheRegions, address);
      protectionIndex[slot] = regionOf(protection, address);
    }
    if (control & 2) {
      const i = protectionIndex[slot];
      if (i >= 0 && !(protection[i] & (write ? 0x40 : 0x80))) {
        throw new Error('MT6225 MPU 访问异常 0x' + address.toString(16));
      }
    }
    const ways = (control >>> 8) & 3;
    if (!(control & 1) || !ways || address >= 0x40000000) return;
    const i = cacheIndex[slot];
    if (i < 0 || !(cacheRegions[i] & 0x40)) return;
    const index = (address >>> 5) & 255, tag = address >>> 13;
    const hit = tags[index] === tag || (ways === 2 && tags[index + 256] === tag);
    const bank = i >>> 2;
    if (control & (4 << bank)) {
      // Counts stay exact within a JS double. Only the 48-bit rollover
      // needs special handling, even for a continuous run.
      const hits = bank * 2, accesses = hits + 1;
      if (++counts[accesses] === 2 ** 48) counts[accesses] = 0;
      if (hit && ++counts[hits] === 2 ** 48) counts[hits] = 0;
    }
    if (!write && !hit) {
      const way = ways === 1 ? 0 : nextWay[index];
      tags[index + way * 256] = tag;
      nextWay[index] = way ^ 1;
    }
  }
  function access(offset: number, width: number, value?: number) {
    const write = value !== undefined;
    if (offset === 0 && (width === 2 || width === 4)) {
      if (write) control = value & 0x30f;
      return control;
    }
    if (width !== 4 || offset % 4) return;
    if (offset === 4 && write) {
      if (!(value & 1)) return 0;
      const index = (value >>> 5) & 255;
      switch ((value >>> 1) & 15) {
        case 1: tags.fill(-1); break;
        case 2:
          for (const slot of [index, index + 256]) if (tags[slot] === value >>> 13) tags[slot] = -1;
          break;
        case 4:
          if (value & 0x10000) tags[index] = -1;
          if (value & 0x20000) tags[index + 256] = -1;
          break;
        default: throw new Error('未知 MT6225 缓存操作');
      }
      return 0;
    }
    if (offset >= 8 && offset <= 0x24) {
      const index = (offset - 8) >>> 3;
      if (write) counts[index] = 0;
      return offset & 4 ? Math.floor(counts[index] / 2 ** 32) : counts[index] >>> 0;
    }
    const regions = offset >= 0x1040 && offset < 0x1060 ? cacheRegions :
      offset >= 0x1000 && offset < 0x1020 ? protection : null;
    if (regions) {
      const index = (offset & 31) >>> 2;
      if (write) {
        regions[index] = value >>> 0;
        pageTags.fill(-1);
      }
      return regions[index];
    }
  }
  return {observe, access, get tcmBytes() { return (88 - ((control >>> 8) & 3) * 8) * 1024; }};
}
