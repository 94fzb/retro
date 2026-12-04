// SPDX-License-Identifier: MIT
// ILI92xx RGB565 GRAM and its auto-incrementing address counter.
export function createIliGram(width: number, height: number) {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const gram = {
    width, height, pixels, x: 0, y: 0, left: 0, top: 0, right: width - 1,
    bottom: height - 1, entryMode: 0x1030, written: 0,
    write(word: number) {
      if (gram.x >= width || gram.y >= height || word > 0xffff) {
        throw new Error('不支持的 LCD 像素地址或格式');
      }
      const i = (gram.y * width + gram.x) * 4;
      pixels[i] = Math.round((word >>> 11) * 255 / 31);
      pixels[i + 1] = Math.round(((word >>> 5) & 63) * 255 / 63);
      pixels[i + 2] = Math.round((word & 31) * 255 / 31);
      gram.written++;
      if (gram.entryMode & 8) {
        if (advanceY()) advanceX();
      } else if (advanceX()) advanceY();
    },
  };
  function advanceX() {
    gram.x += gram.entryMode & 0x10 ? 1 : -1;
    if (gram.x >= gram.left && gram.x <= gram.right) return false;
    gram.x = gram.entryMode & 0x10 ? gram.left : gram.right;
    return true;
  }
  function advanceY() {
    gram.y += gram.entryMode & 0x20 ? 1 : -1;
    if (gram.y >= gram.top && gram.y <= gram.bottom) return false;
    gram.y = gram.entryMode & 0x20 ? gram.top : gram.bottom;
    return true;
  }
  return gram;
}
