// SPDX-License-Identifier: MIT
// MT6225 Baseband Serial Interface, section 8.1, Table 47.
export function createBasebandSerial(onWord?: (arg0: number,arg1: number,arg2: number) => void) {
  const staged = new Uint32Array(54), active = new Uint32Array(54);
  let control = 0, enabled = 0xffff;
  function send(event: number) {
    for (let i = 0; i < active.length; i += 2) {
      const descriptor = active[i];
      if ((descriptor & 31) !== event) continue;
      const bits = ((descriptor >>> 8) & 31) + 1;
      onWord?.(descriptor >>> 15, active[i + 1], bits);
    }
  }
  function access(offset: number, size: number, value?: number) {
    if (offset === 0 && size === 2) {
      if (value !== undefined) {
        control = value & 0x1f7; // IMOD is a write-only strobe.
        if (value & 8) send(31);
      }
      return control;
    }
    if (offset === 0x190 && size === 2) {
      if (value !== undefined) enabled = value & 0xffff;
      return enabled;
    }
    if (offset < 4 || offset > 0xd8 || (offset & 3)) return;
    const command = Boolean(offset & 4);
    if (size !== (command ? 2 : 4)) return;
    const index = (offset - 4) >>> 2;
    const buffer = control & 0x100 ? active : staged;
    if (value !== undefined) buffer[index] = command ? value & 0x9f1f : value;
    return buffer[index];
  }
  return {
    access,
    latch() { active.set(staged); enabled = 0xffff; },
    event(id: number) { if (id >= 0 && id < 16 && (enabled & (1 << id))) send(id); },
  };
}

// BPI registers and 10-bit pin outputs, section 8.2, Table 48.
export function createBasebandParallel(onPins?: (arg0: number) => void) {
  const staged = new Uint16Array(26), active = new Uint16Array(26);
  let direct = 0, pins = 0, enable0 = 0xffff, enable1 = 0x3ff;
  function output(value: number) {
    pins = value & 0x3ff;
    onPins?.(pins);
  }
  function access(offset: number, size: number, value?: number) {
    if (size !== 2 || offset % 4) return;
    if (offset === 0) {
      // Drive-strength fields PINM[3:0] are write-only, PETEV is readable.
      if (value !== undefined) direct = value & 1;
      return direct;
    }
    if (offset >= 4 && offset <= 0x68) {
      const buffer = direct ? active : staged;
      const index = (offset - 4) >>> 2;
      if (value !== undefined) buffer[index] = value & 0x3ff;
      return buffer[index];
    }
    if (offset === 0x90) {
      if (value !== undefined) output(value);
      return pins;
    }
    if (offset === 0x94) {
      if (value !== undefined) enable0 = value & 0xffff;
      return enable0;
    }
    if (offset === 0x98) {
      if (value !== undefined) enable1 = value & 0x3ff;
      return enable1;
    }
  }
  return {
    access,
    latch() { active.set(staged); enable0 = 0xffff; enable1 = 0x3ff; },
    event(id: number) {
      if (id >= 0 && id < 26 && ((id < 16 ? enable0 : enable1) & (1 << (id & 15)))) output(active[id]);
    },
  };
}
