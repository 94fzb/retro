// SPDX-License-Identifier: MIT
// A minimal MRPG with a start.mr containing just RETURN.
export function app(width = 0, height = 0, platform = 1) {
  const bytes = new Uint8Array(265 + 46);
  const view = new DataView(bytes.buffer);
  const word = (offset: number, value: number) => view.setUint32(offset, value, true);
  bytes.set(new TextEncoder().encode('MRPG'));
  word(4, 265 - 8);
  word(8, bytes.length);
  word(12, 240);
  view.setUint16(204, width, true);
  view.setUint16(206, height, true);
  bytes[208] = platform;
  word(240, 9);
  bytes.set(new TextEncoder().encode('start.mr'), 244);
  word(253, 265);
  word(257, 46);
  bytes.set([27,77,82,80,128,1], 265);
  bytes[265 + 17] = 2;
  word(265 + 38, 1);
  word(265 + 42, 27 | (1 << 15));
  return bytes;
}
