// SPDX-License-Identifier: MIT
// Standard-capacity SD card, byte addressed, with a FAT16 superfloppy volume.
import type {HandsetSd} from './devices';

export const legacyCardBytes = 16 * 1024 * 1024;
export const rm303CardBytes = 256 * 1024 * 1024;
const sectorSize = 512;
export function createCardImage(image = new Uint8Array(legacyCardBytes)) {
  const large = image.length === rm303CardBytes;
  if (!large && image.length !== legacyCardBytes) throw new RangeError("不支持的存储卡容量");
  const sectors = image.length / sectorSize;
  const fatSectors = large ? 128 : 64;
  const boot = new DataView(image.buffer), text = new TextEncoder();
  image.set([0xeb, 0x3c, 0x90]);
  image.set(text.encode('MSDOS5.0'), 3);
  boot.setUint16(11, sectorSize, true);
  image[13] = large ? 16 : 2;
  boot.setUint16(14, 1, true);
  image[16] = 2;
  boot.setUint16(17, 512, true);
  if (large) boot.setUint32(32, sectors, true);
  else boot.setUint16(19, sectors, true);
  image[21] = 0xf8;
  boot.setUint16(22, fatSectors, true);
  boot.setUint16(24, 32, true);
  boot.setUint16(26, 16, true);
  image[36] = 0x80;
  image[38] = 0x29;
  boot.setUint32(39, 0x52455452, true);
  image.set(text.encode('NO NAME    FAT16   '), 43);
  image.set([0x55, 0xaa], 510);
  for (const first of [1, 1 + fatSectors]) image.set([0xf8, 0xff, 0xff, 0xff], first * sectorSize);
  return image;
}

// Controllers translate response words (most significant first) and FIFO
// widths. Card state and sector semantics are shared by both chipsets.
export function createSdCard(image = createCardImage(), changed: (offset: number, length: number) => void = () => {}): HandsetSd {
  if (!(image instanceof Uint8Array) || ![legacyCardBytes, rm303CardBytes].includes(image.length)) throw new RangeError('虚拟 SD 卡需要 16 或 256 MiB 镜像');
  let state = 0, app = false, cursor = 0, remaining = 0, writing = false;
  let source: Uint8Array = image;
  const writeBlock = new Uint8Array(sectorSize);
  const rca = 1 << 16;
  const status = () => (state << 9) | (state === 7 ? 0 : 0x100);
  // SDSC v1, READ_BL_LEN=9. C_SIZE occupies bits 73..62 and C_SIZE_MULT bits 49..47.
  const multiplier=image.length===rm303CardBytes?5:3;
  const sizeField=image.length/(sectorSize*(1<<(multiplier+2)))-1;
  const csd=[0x00260032,0x5b590000|(sizeField>>>2),
    (((sizeField&3)<<30)|(multiplier<<15))>>>0,0x0a4000ff];
  const cid = [0x03525453, 0x44303136, 0x10000000, 0x0101a1ff];
  function begin(bytes: Uint8Array, start: number, count: number, write: boolean) {
    source = bytes; cursor = start; remaining = count; writing = write;
    state = write ? 6 : 5;
  }
  function command(cmd: number, arg: number, blocks?: number) {
    arg >>>= 0;
    const acmd = app;
    app = false;
    if (acmd && cmd === 41) { state = 1; return [0x80ff8000]; }
    if (acmd && cmd === 51 && state === 4) {
      begin(Uint8Array.of(2, 5, 0, 0, 0, 0, 0, 0), 0, 8, false);
      return [status()];
    }
    if (acmd && (cmd === 6 || cmd === 23 || cmd === 42)) return [status()];
    if (acmd && cmd === 13 && state === 4) { begin(new Uint8Array(64), 0, 64, false); return [status()]; }
    switch (cmd) {
      case 0: state = 0; remaining = 0; return [];
      case 8: return state === 0 ? [arg & 0xfff] : null;
      case 55: app = true; return [status() | 32];
      case 2: state = 2; return cid;
      case 3: state = 3; return [rca | status()];
      case 9: return arg === rca ? csd : null;
      case 10: return arg === rca ? cid : null;
      case 7: state = arg === rca ? 4 : 3; return arg === rca ? [status()] : null;
      case 12: remaining = 0; state = 4; return [status()];
      case 13: return arg === rca ? [status()] : null;
      case 16: return [status() | (arg === sectorSize ? 0 : 1 << 29)];
      case 17: case 18: case 24: case 25: {
        // MTK streams until CMD12. RAP supplies its programmed block count.
        const count = cmd === 18 || cmd === 25 ? (blocks === undefined ? image.length - arg : blocks * sectorSize) : sectorSize;
        if (state !== 4) return [status() | (1 << 22)];
        if (arg % sectorSize || count <= 0 || arg + count > image.length) return [status() | 0x80000000];
        begin(image, arg, count, cmd === 24 || cmd === 25);
        return [status()];
      }
      default: return state < 3 ? null : [status() | (1 << 22)];
    }
  }
  function transfer(width: number, value?: number) {
    if (width > remaining || writing !== (value !== undefined)) return;
    let data = 0;
    for (let i = 0; i < width; i++, cursor++) {
      if (value !== undefined) {
        writeBlock[cursor % sectorSize] = value >>> (8 * i);
        if (cursor % sectorSize === sectorSize - 1) {
          image.set(writeBlock, cursor + 1 - sectorSize);
          changed(cursor + 1 - sectorSize, sectorSize);
        }
      } else data |= source[cursor] << (8 * i);
    }
    remaining -= width;
    if (!remaining) state = 4;
    return data >>> 0;
  }
  return {command, transfer, get remaining() { return remaining; }, get writing() { return writing; }};
}
