// SPDX-License-Identifier: MIT
// MT6225 LCD command queue and parallel RGB565 scanout (section 6.1).
export function createLcdCommandPort(
  onWord: (command: boolean, value: number, size: number) => void,
  readPanel?: (size: number, lane: number) => number | undefined,
  readPixel?: (address: number) => number, setIrq?: (active: boolean) => void,
  writePixel?: (address: number, pixel: number) => void,
) {
  const registers = new DataView(new ArrayBuffer(0x10000));
  const reg = (offset: number) => registers.getUint32(offset, true);
  const syncIrq = () => setIrq?.(Boolean(reg(4) & reg(8) & 1));
  function scanout(control: number, size: number) {
    const format = control & 0xff;
    const toMemory = Boolean(control & 0x4000);
    const memoryMode = reg(0x48);
    const toPanel = !toMemory || (memoryMode & 1) !== 0;
    if (!readPixel || (toMemory && !writePixel) ||
        (toPanel && ((format !== 0x10 && format !== 0x50) || reg(0x5c) !== 0x90004100))) {
      throw new Error('尚未实现此 LCD 输出配置 · ROI=0x' + control.toString(16) +
        ' · 输出=0x' + reg(0x5c).toString(16));
    }
    // W2M_DISCON places an ROI inside the main window. Otherwise the
    // controller packs consecutive RGB565 pixels from the base address.
    const strided = Boolean(memoryMode & 4);
    const stride = (strided ? reg(0x40) : size) & 1023;
    const origin = strided ? reg(0x44) : 0;
    const target = reg(0x4c) + 2 * ((origin & 1023) + (origin >>> 16 & 1023) * stride);
    const layers = [];
    const roi = reg(0x54), background = reg(0x68) & 0xffff;
    // §6.1.2, EN0..EN3 are the four enable bits, starting at bit 31.
    for (let index = 0; index < 4; index++) {
      if (!(control & (0x80000000 >>> index))) continue;
      const base = 0x70 + 0x10 * index, settings = reg(base);
      if (settings & 0x87ff) {
        throw new Error('尚未实现 LCD 图层 L' + index + '=0x' + settings.toString(16));
      }
      const offset = reg(base + 4), address = reg(base + 8), dimensions = reg(base + 12);
      const width = dimensions & 1023, height = dimensions >>> 16 & 1023;
      const rotation = (settings >>> 11) & 3;
      layers.push({width, height, address, rotation, mirror: Boolean(settings & 0x2000),
        sourceKey: settings & 0x4000 ? settings >>> 16 : -1,
        left: (offset & 1023) - (roi & 1023), top: (offset >>> 16 & 1023) - (roi >>> 16 & 1023),
        displayWidth: rotation & 1 ? height : width, displayHeight: rotation & 1 ? width : height});
    }
    for (let row = 0; row < (size >>> 16 & 1023); row++) {
      for (let col = 0; col < (size & 1023); col++) {
        let pixel = background;
        for (const layer of layers) {
          const x = col - layer.left, y = row - layer.top;
          if (x < 0 || x >= layer.displayWidth || y < 0 || y >= layer.displayHeight) continue;
          // Invert the layer rotation to find the source pixel. The horizontal
          // flip is applied before the counterclockwise rotation on scanout.
          let sx = x, sy = y;
          switch (layer.rotation) {
            case 1: sx = layer.width - 1 - y; sy = x; break;
            case 2: sx = layer.width - 1 - x; sy = layer.height - 1 - y; break;
            case 3: sx = y; sy = layer.height - 1 - x; break;
          }
          if (layer.mirror) sx = layer.width - 1 - sx;
          const source = readPixel(layer.address + 2 * (sy * layer.width + sx));
          if (source !== layer.sourceKey) pixel = source;
        }
        // LCD_WROICON format 0x10 transfers a RGB565 pixel in two bus
        // cycles, most significant byte first. Format 0x50 uses one cycle.
        if (toMemory) writePixel!(target + 2 * (row * stride + col), pixel);
        if (!toPanel) continue;
        if (format === 0x10) {
          onWord(false, pixel >>> 8, 1);
          onWord(false, pixel & 0xff, 1);
        } else onWord(false, pixel, 2);
      }
    }
  }
  function check(offset: number, size: number) {
    if ((size !== 2 && size !== 4) || offset % size ||
        !([0, 4, 8, 12, 0x10, 0x14, 0x24, 0x40, 0x44, 0x48, 0x4c, 0x50, 0x54, 0x58, 0x5c, 0x60, 0x68].includes(offset) ||
          (offset >= 0x70 && offset + size <= 0xb0) ||
          (offset >= 0x18 && offset + size <= 0x24) || (offset >= 0xc000 && offset + size <= 0xc600))) {
      throw new Error('未实现的 LCD 寄存器 0x' + offset.toString(16));
    }
  }
  return {
    read(offset: number, size: number) {
      if (offset === 0x4100 && (size === 1 || size === 2)) return readPanel?.(size, 0);
      if (offset === 0x4101 && size === 1) return readPanel?.(size, 1);
      check(offset, size);
      const value = size === 2 ? registers.getUint16(offset, true) : reg(offset);
      // The H888 LCD ISR acknowledges CPL with a read of LCD_INTSTA.
      if (offset === 8) {
        registers.setUint16(8, 0, true);
        syncIrq();
      }
      return value;
    },
    write(offset: number, size: number, value: number) {
      // Parallel interface 0, A0 low selects the index, A0 high selects data.
      if ((offset === 0x4000 || offset === 0x4100) && (size === 1 || size === 2)) {
        onWord(offset === 0x4000, value & (size === 1 ? 0xff : 0xffff), size);
        return;
      }
      check(offset, size);
      if (offset === 0 || offset === 8) return; // Status registers are read-only.
      if (size === 2) registers.setUint16(offset, value, true);
      else registers.setUint32(offset, value, true);
      if (offset === 4) syncIrq();
      if (offset !== 12 || !(value & 0x8000)) return;
      const control = registers.getUint32(0x50, true);
      if (control & 0x8000) {
        const count = ((control >>> 8) & 31) + 1;
        const base = control & 0x2000 ? 0xc480 : 0xc400;
        const busSize = (control & 0xc0) === 0 ? 1 : 2;
        for (let i = 0; i < count; i++) {
          const word = reg(base + i * 4);
          onWord(!!(word & 0x40000), word & 0x3ffff, busSize);
        }
      }
      const roiSize = reg(0x60);
      if (roiSize) scanout(control, roiSize);
      registers.setUint16(8, registers.getUint16(8, true) | 1, true);
      syncIrq();
    },
  };
}
