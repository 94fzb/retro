// Existing save schema identifier, independent of the active renderer.
export const NES_ENGINE = 'jsnes-2.1.0';
export const NES_WIDTH = 256, NES_HEIGHT = 240, NES_RATE = 48000;
export const MAX_NES_BYTES = 16 * 1024 * 1024;

export function inspectRom(bytes: number[]|Uint8Array<ArrayBufferLike>) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16 || bytes[0] !== 0x4e || bytes[1] !== 0x45 || bytes[2] !== 0x53 || bytes[3] !== 0x1a) throw new Error('请选择有效的 iNES .nes 文件（不支持 ZIP、FDS）');
  if (bytes.length > MAX_NES_BYTES) throw new Error('NES ROM 超过 16 MB 上限');
  if ((bytes[7] & 12) === 8) throw new Error('暂不支持 NES 2.0 文件，请使用 iNES 1.0 版本');
  if (bytes[7] & 3) throw new Error('暂不支持 VS / PlayChoice 街机 ROM');
  if (bytes[9] & 1) throw new Error('暂不支持 PAL 制式，请使用 NTSC 版本');
  if (!bytes[4] || bytes.length < 16 + (bytes[6] & 4 ? 512 : 0) + bytes[4] * 16384 + bytes[5] * 8192) throw new Error('NES ROM 内容不完整');
  // JSNES treats nonzero bytes 8–15 as an old dirty header, ignoring the upper mapper bits.
  const mapper = (bytes[6] >> 4) | (bytes.slice(8,16).some(v=>v!==0) ? 0 : bytes[7] & 240);
  return { mapper, battery: !!(bytes[6] & 2), width: NES_WIDTH, height: NES_HEIGHT };
}

export function validateBattery(value: any, size = 8192) {
  if (!Array.isArray(value) || value.length !== size || value.some(v=>!Number.isInteger(v)||v<0||v>255)) throw new Error('NES 电池存档格式不正确');
  return value;
}
