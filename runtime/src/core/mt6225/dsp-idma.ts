// SPDX-License-Identifier: MIT
// MCU-side DSP upload window. H888 V1403's copy routine at 0x66cae8
// derives the direct address from the DSP page and word offset, then uses
// the sequential port. Uploaded words remain available for MCU readback.
export function createDspIdma() {
  const words = new Map();
  // V1403 0x4d4f20 accesses 16-bit DSP data memory through a separate
  // aperture. Cold data RAM starts at zero in the offline board model.
  const dataRam = new Map();
  let next: number | undefined;
  let selected = words;
  return function access(address: number, size: number, value?: number) {
    if ((size !== 2 && size !== 4) || address % size !== 0) return;
    let index;
    // The V1403 dynamic loader at 0x628120 writes packed 24-bit overlays
    // starting at page 4. The direct aperture uses one 32-bit slot per word.
    if (size === 4 && address >= 0x60000000 && address < 0x60100000) {
      index = (address - 0x60000000) >>> 2;
      selected = words;
    // V1403 also writes a second 16-bit data bank at 0x60200000, for
    // example its audio control table at 0x602077c8 in helper 0x615e48.
    } else if (size === 2 && address >= 0x60100000 && address < 0x60300000) {
      index = (address - 0x60100000) >>> 1;
      selected = dataRam;
    } else if (address === 0x60310000 && next !== undefined) {
      if (size !== (selected === words ? 4 : 2)) return;
      index = next;
    } else return;
    if (value === undefined && selected === words && !words.has(index)) return;
    next = index + 1;
    if (value !== undefined) selected.set(index, size === 2 ? value & 0xffff : value >>> 0);
    return selected.get(index) ?? 0;
  };
}
