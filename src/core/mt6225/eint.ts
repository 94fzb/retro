// SPDX-License-Identifier: MIT
// MT6225 data sheet §3.5, Table 12. The OT-708 panel is wired to EINT4,
// one of the four inputs without a hardware debounce counter.
export function createExternalInterrupts(setSource: (active: boolean) => void) {
  const control = new Uint16Array(8);
  let mask = 0xff, sensitivity = 0xff, polarity = 0;
  let connected = 0, high = 0, edges = 0, observed = 0;
  function active() {
    return ~(high ^ polarity) & connected;
  }
  function update() {
    setSource(Boolean(((edges & ~observed) | (active() & sensitivity)) & ~mask));
  }
  function setLine(line: number, level: boolean) {
    const bit = 1 << line;
    const previous = active();
    connected |= bit;
    if (level) high |= bit;
    else high &= ~bit;
    const edge = active() & ~previous & ~sensitivity & bit;
    edges |= edge;
    observed &= ~edge;
    update();
  }
  function access(offset: number, size: number, value?: number) {
    if (size !== 4 && size !== 2) return;
    const writing = value !== undefined;
    switch (offset) {
      case 0x100: {
        if (writing) return;
        const status = ((active() & sensitivity) | edges) & ~mask;
        observed |= status & ~sensitivity;
        update();
        return status;
      }
      case 0x104:
        if (!writing) return mask;
        mask = value & 255;
        break;
      case 0x108: if (writing) mask &= ~value; break;
      case 0x10c: if (writing) mask |= value & 255; break;
      case 0x110:
        if (writing) {
          edges &= ~value;
          observed &= ~value;
        }
        break;
      case 0x114:
        if (!writing) return sensitivity;
        sensitivity = value & 255;
        edges &= ~sensitivity;
        observed &= ~sensitivity;
        break;
      default: {
        if (offset < 0x120 || offset > 0x190 || offset % 16) {
          throw new Error('未实现的外部中断寄存器 0x' + offset.toString(16));
        }
        const line = (offset - 0x120) / 16;
        if (!writing) return control[line];
        control[line] = value & (line < 4 ? 0x8fff : 0x800);
        if (value & 0x800) polarity |= 1 << line;
        else polarity &= ~(1 << line);
      }
    }
    update();
    return 0;
  }
  return {access, setLine};
}
