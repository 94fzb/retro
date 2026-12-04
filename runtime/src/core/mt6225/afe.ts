// SPDX-License-Identifier: MIT
// MT6225 sections 7.2 and 12.2.6/7: MCU-side digital and analog audio
// configuration, including the signed Q15 equalizer taps. PCM synthesis
// and the DSP's voice/audio interrupts are outside this register model.
export function createAudioFrontEnd(analogRevision = 0) {
  const base = 0x80400000, mixed = 0x80500000;
  const registers = new Map([
    [base, 0], [base + 0x0c, 0], [base + 0x14, 0], [base + 0x18, 0],
    [base + 0x20, 0], [base + 0x24, 0x3000], [base + 0x28, 0x3c],
    [base + 0x30, 0x701], [base + 0x34, 5],
    [mixed + 0x100, 0], [mixed + 0x104, 0], [mixed + 0x108, 0x200],
    [mixed + 0x10c, 0], [mixed + 0x110, 0],
    [mixed + 0x200, 0], [mixed + 0x204, 0], [mixed + 0x208, 0], [mixed + 0x20c, 0],
  ]);
  const equalizer = new Int16Array(45);
  return function access(address: number, size: number, value?: number) {
    if (size !== 2 || address % 4) return;
    if (address >= base + 0x40 && address <= base + 0xf0) {
      // §7.2 marks AFE_EQCOEF write-only. V1403 reads each tap after
      // programming (0x455f36), then discards the bus value.
      if (value !== undefined) equalizer[(address - base - 0x40) >>> 2] = value;
      return 0;
    }
    // H888 V1403 checks for the 0x8c01 analog die at 0x5b86bc to
    // select a microphone calibration. Zero models an unspecified revision.
    if (address === mixed + 4 && value === undefined) return analogRevision;
    if (!registers.has(address)) return;
    if (value !== undefined) registers.set(address, value & 0xffff);
    return registers.get(address);
  };
}
