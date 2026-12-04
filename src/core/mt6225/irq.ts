// SPDX-License-Identifier: MIT
// MT6225 CIRQ, data sheet section 3.5. Six five-bit source selectors
// fit in each routing word. IRQ0 has the highest IRQ priority.
export function createInterruptController(setIrqLine: (active: boolean) => void) {
  const routes = new Uint32Array(6);
  for (let line = 0; line < 32; line++) {
    routes[Math.floor(line / 6)] |= line << (line % 6 * 5);
  }
  let mask = 0xffffffff, sensitivity = 0, fiqSource = 0;
  let pending = 0, servicing = 0, asserted = false;
  let activeSources = 0, activeLines = 0;

  function highest() {
    // An interrupt already in service can only be preempted by a higher priority.
    const ceiling = servicing ? (servicing & -servicing) - 1 : -1;
    const eligible = (pending | (activeLines & sensitivity)) & ~mask & ceiling;
    return (eligible & -eligible) >>> 0;
  }
  function update() {
    const next = Boolean(highest());
    if (next !== asserted) {
      asserted = next;
      setIrqLine(asserted);
    }
  }
  function routeSources(sources: number) {
    let lines = 0;
    for (let line = 0; line < 32; line++) {
      const route = routes[Math.floor(line / 6)] >>> (line % 6 * 5) & 31;
      if (sources & (1 << route)) lines |= 1 << line;
    }
    return lines;
  }
  function pulse(source: number) {
    pending |= routeSources(1 << source) & ~servicing;
    update();
  }
  function setSource(source: number, active: boolean) {
    const bit = 1 << source;
    if (Boolean(activeSources & bit) === active) return;
    if (active) activeSources |= bit;
    else activeSources &= ~bit;
    const next = routeSources(activeSources);
    pending |= next & ~activeLines & ~sensitivity & ~servicing;
    activeLines = next;
    update();
  }
  function access(offset: number, size: number, value?: number) {
    if (size === 4 && offset % 4 === 0 && offset >= 0) {
      const write = value !== undefined;
      if (offset < 0x18) {
        if (write) {
          routes[offset / 4] = value & (offset === 0x14 ? 0x3ff : 0x3fffffff);
          activeLines = routeSources(activeSources);
          update();
        }
        return routes[offset / 4];
      }
      switch (offset) {
        case 0x18:
          if (write) fiqSource = value & 31;
          return fiqSource;
        case 0x1c:
          if (write) { mask = value >>> 0; update(); }
          return mask;
        case 0x20:
          if (write) { mask &= ~value; update(); return; }
          break;
        case 0x24:
          if (write) { mask |= value; update(); return; }
          break;
        case 0x28:
        case 0x40: {
          if (write) return;
          const bit = highest();
          pending &= ~bit;
          servicing |= bit;
          update();
          return offset === 0x28 ? bit : bit ? 31 - Math.clz32(bit) : 0x100;
        }
        case 0x2c:
        case 0x44:
          if (write) {
            servicing &= ~(offset === 0x2c ? value : 1 << (value & 31));
            update();
            return;
          }
          break;
        case 0x30:
          if (write) { sensitivity = value >>> 0; update(); }
          return sensitivity;
      }
    }
    throw new Error('未实现的中断寄存器 0x' + offset.toString(16));
  }
  return {access, pulse, setSource};
}
