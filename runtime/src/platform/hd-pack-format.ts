// Public HD file: magic, JSON byte length, manifest, concatenated PNG bytes.
export const HD_MAGIC = new TextEncoder().encode('RHDPAK1\n');
export const HD_HEADER_BYTES = 12;
export const HD_MAX_MANIFEST_BYTES = 256 * 1024;
export const HD_MAX_FILE_BYTES = 32 * 1024 * 1024;
export const HD_UPLOAD_DIR = 'retro-hd/v1';
export function hdPackFile(gameSha256: string) {
  if (!/^[a-f0-9]{64}$/.test(gameSha256)) throw new Error('无效的游戏指纹');
  return gameSha256 + '.bin';
}
export function readHdContainer(bytes: Uint8Array<ArrayBuffer>) {
  if (bytes.length < HD_HEADER_BYTES || bytes.length > HD_MAX_FILE_BYTES ||
      !HD_MAGIC.every((b, i) => bytes[i] === b)) throw new Error('无效的高清素材包');
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(8);
  if (!size || size > HD_MAX_MANIFEST_BYTES || HD_HEADER_BYTES + size >= bytes.length) throw new Error('高清素材索引越界');
  const manifest = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(bytes.subarray(HD_HEADER_BYTES, HD_HEADER_BYTES + size)));
  if (manifest?.bundle?.format !== 'png-concat-v1') throw new Error('高清素材缺少内置图集');
  const payload = bytes.subarray(HD_HEADER_BYTES + size);
  if (manifest.bundle.bytes !== payload.length) throw new Error('高清素材包长度不符');
  return {manifest, payload};
}
