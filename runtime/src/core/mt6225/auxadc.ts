// SPDX-License-Identifier: MIT
// MT6225 section 4.12. Conversion results are ten-bit SAR samples.
export function createAuxAdc(sample: (channel: number) => number = () => 0) {
  const data = new Uint16Array(8);
  let timerChannels = 0, immediate = 0, timerZero = 0, mode = 0;
  function convert(mask: number) {
    for (let channel = 6; channel >= 0; channel--) {
      if (mask & (1 << channel)) data[channel] = sample(channel) & 0x3ff;
    }
  }
  return {
    event(id: number) {
      if (id === 0 && timerZero) {
        data[7] = sample(0) & 0x3ff;
        if (mode & 0x100) timerZero = 0;
      } else if (id === 1) {
        convert(timerChannels);
        if (mode & 0x200) timerChannels = 0;
      }
    },
    access(offset: number, size: number, value?: number) {
      if (size !== 2 || offset % 4) return;
      switch (offset) {
        case 0:
          if (value !== undefined) timerChannels = value & 127;
          return timerChannels;
        case 4:
          if (value !== undefined) {
            const enabled = value & 127;
            convert(enabled & ~immediate & ~timerChannels);
            immediate = enabled;
          }
          return immediate;
        case 8:
          if (value !== undefined) timerZero = value & 1;
          return timerZero;
        case 12:
          if (value !== undefined) mode = value & 0x9700;
          return mode;
      }
      if (offset < 16 || offset > 44 || value !== undefined) return;
      const channel = (offset - 16) / 4, result = data[channel];
      if ((mode & 0x8000) && channel < 7) convert(1 << channel);
      return result;
    },
  };
}
