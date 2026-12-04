// SPDX-License-Identifier: MIT
// RM-303 LCD driver descriptor preceding the two-column Thumb callback table.
// The diagnostic locates this table inside MCUSW, since it moves per release.
export function findLcdTest(image: Uint8Array, base: number) {
  const marker = [0x07, 0x03, 0xa0, 0x20, 0x06, 0x19, 0x0a, 0x01, 0, 0];
  const view = new DataView(image.buffer, image.byteOffset, image.byteLength);
  let driver;
  for (let at = image.indexOf(marker[0]); at !== -1; at = image.indexOf(marker[0], at + 1)) {
    if (!marker.every((byte, i) => image[at + i] === byte)) continue;
    const table = at + marker.length;
    if ((table & 3) || table + 64 > image.length) continue;
    const init = view.getUint32(table + 16, true);
    const test = view.getUint32(table + 56, true);
    if (![init, test].every(p => (p & 1) && p > base && p < base + image.length)) continue;
    if (driver) throw new Error('固件含多个匹配的 LCD 驱动');
    driver = { init, test };
  }
  if (!driver) throw new Error('此版本尚未识别到可用的 LCD 自检入口');
  return driver;
}
