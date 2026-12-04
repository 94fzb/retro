// SPDX-License-Identifier: MIT
// ARMv5 short descriptors. Page tables are always read on the physical bus.
export class MmuFault extends Error {
  declare address: any;

  constructor(address: number, detail: string|undefined) {
    super(detail);
    this.address = address;
  }
}

export function createMmu(readWord: (firstAddress: number) => any, watchTable: (firstAddress: number) => any, onInvalidate: () => void, liveDomains: () => any) {
  let control = 0, table = 0, domains = 0;
  // A 1 KiB entry cannot cross an ARMv5 subpage protection boundary.
  // Cache only translations whose physical descriptors are watched in RAM.
  const tags = new Uint32Array(256), physical = new Uint32Array(256);
  const domainMasks = new Uint32Array(tags.length);
  function invalidate() {
    tags.fill(0);
    onInvalidate?.();
  }
  function domainMask(address: number, write: boolean, privileged: boolean) {
    if (!(control & 1)) return 0;
    const key = 1 + ((address >>> 10) << 2) + (write ? 2 : 0) + Number(!!privileged);
    const slot = (key ^ (key >>> 8)) & 255;
    return tags[slot] === key ? domainMasks[slot] : undefined;
  }
  function translate(address: number, write: boolean, privileged: boolean) {
    address >>>= 0;
    if (!(control & 1)) return address;
    const key = 1 + ((address >>> 10) << 2) + (write ? 2 : 0) + (privileged ? 1 : 0);
    const slot = (key ^ (key >>> 8)) & 255;
    const access = liveDomains?.() ?? domains;
    if (tags[slot] === key && ((access & domainMasks[slot]) >>> 0) === domainMasks[slot]) return (physical[slot] | (address & 1023)) >>> 0;
    const firstAddress = ((table & 0xffffc000) | ((address >>> 18) & 0x3ffc)) >>> 0;
    const first = readWord(firstAddress);
    let secondAddress;
    const type = first & 3;
    if (!type) throw new MmuFault(address, '一级页表未映射');
    const shift = ((first >>> 5) & 15) * 2;
    const domain = (access >>> shift) & 3;
    let descriptor = first, offsetMask = 0xfffff, ap = (first >>> 10) & 3;
    if (type !== 2) {
      const fine = type === 3;
      const base = first & (fine ? 0xfffff000 : 0xfffffc00);
      const index = fine ? (address >>> 8) & 0xffc : (address >>> 10) & 0x3fc;
      secondAddress = (base | index) >>> 0;
      descriptor = readWord(secondAddress);
      const page = descriptor & 3;
      if (!page || (page === 3 && !fine)) throw new MmuFault(address, '二级页表未映射或不支持该页类型');
      offsetMask = page === 1 ? 0xffff : page === 2 ? 0xfff : 0x3ff;
      const subpage = page === 1 ? address >>> 14 : page === 2 ? address >>> 10 : 0;
      ap = (descriptor >>> (4 + (subpage & 3) * 2)) & 3;
    }
    if (!(domain & 1)) throw new MmuFault(address, '内存域访问受限');
    const protection = (control >>> 8) & 3;
    const client = ap === 3 || (ap === 2 && (privileged || !write)) || (ap === 1 && privileged) ||
      (ap === 0 && !write && (protection === 2 || (protection === 1 && privileged)));
    if (domain !== 3 && !client) throw new MmuFault(address, '页访问权限不足');
    const result = ((descriptor & ~offsetMask) | (address & offsetMask)) >>> 0;
    if (watchTable?.(firstAddress) && (secondAddress === undefined || watchTable(secondAddress))) {
      // A client-accessible page also works in manager mode. Other pages
      // require both domain bits. A DACR write changes permissions immediately.
      domainMasks[slot] = (client ? 1 : 3) << shift;
      physical[slot] = result & ~1023;
      tags[slot] = key;
    }
    return result;
  }
  return { translate, invalidate, domainMask, configure(c: number, t: number, d: number) {
    if (control !== c || table !== t) invalidate();
    control = c; table = t; domains = d;
  } };
}
