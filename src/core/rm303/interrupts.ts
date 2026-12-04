// SPDX-License-Identifier: MIT
// RAP's interrupt dispatcher polls +0x08 for the next source. The table is
// programmed by writing a source number to +0x20 and its setting to +0x24.
export function createInterrupts(setLine: (active: boolean) => void) {
  const settings = new Uint32Array(226);
  // The second bank has its own handler table and selector. MCUSW
  // programs USB source 81 here while regular timer IRQs use bank zero.
  const secondarySettings = new Uint32Array(settings.length);
  let secondarySelected = 0;
  const sources = new Uint8Array(226);
  const pending = new Set<number>();
  const setup = new Map([[0x04, 0], [0x1c, 0], [0x84, 0], [0x94, 0], [0x98, 0], [0x9c, 0]]);
  // The IRQ prologue checks +0x90. Critical sections can nest via
  // increment (+0x88) and decrement (+0x8c); initialization clears depth.
  let maskDepth = 0, selected = 0, next = -1;
  function update() {
    let source = -1;
    if (!maskDepth) for (const n of pending) {
      if (sources[n]) { source = n; break; }
    }
    if ((source === -1) !== (next === -1)) setLine(source !== -1);
    next = source;
  }
  return {
    raise(source: number) { pending.add(source); update(); },
    clear(source: number) { if (pending.delete(source)) update(); },
    transfer(operation: string, offset: number, width: number, value: number) {
      if (width !== 4) return;
      if (operation === 'read') {
        if (offset === 0x64) return secondarySettings[secondarySelected];
        if (offset === 0x24) return settings[selected];
        if (offset === 0x2c) return Number(pending.has(selected));
        if (offset === 0x08) return next >>> 0;
        if (offset === 0x90) return maskDepth;
        return;
      }
      if (operation !== 'write') return;
      if (setup.has(offset)) setup.set(offset, value);
      else if (offset === 0x10 && value === 0xffffffff) sources.fill(0);
      else if (offset === 0x20 && value < settings.length) selected = value;
      else if (offset === 0x24) settings[selected] = value;
      else if (offset === 0x60 && value < secondarySettings.length) secondarySelected = value;
      else if (offset === 0x64) secondarySettings[secondarySelected] = value;
      else if (offset === 0x88 && value === 1) maskDepth++;
      else if (offset === 0x8c && value === 1) maskDepth = Math.max(0, maskDepth - 1);
      else if (offset === 0x90 && value === 0) maskDepth = 0;
      else if (offset === 0x0c && value < sources.length) sources[value] = 1;
      else if (offset === 0x10 && value < sources.length) sources[value] = 0;
      else return;
      update();
      return true;
    },
  };
}
