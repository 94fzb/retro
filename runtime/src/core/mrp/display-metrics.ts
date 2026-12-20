// SPDX-License-Identifier: MIT
// Keep native glyphs, script sys.info and the platform word in agreement.
// These names match the fields exposed to MR scripts.
export const mrpGlyphs = {
  ChineseWidth: 16, ChineseHigh: 16, EnglishWidth: 8, EnglishHigh: 16
} as const;

export function mrpGlyphWidth(code: number) {
  return code < 128 ? mrpGlyphs.EnglishWidth : mrpGlyphs.ChineseWidth;
}

// mr_platEx(1201) returns a single int32, not a byte string in fixed order.
export function mrpFontMetrics(littleEndian: boolean) {
  const {ChineseWidth, ChineseHigh, EnglishWidth, EnglishHigh} = mrpGlyphs;
  const word = ChineseWidth | (ChineseHigh << 8) | (EnglishWidth << 16) | (EnglishHigh << 24);
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, word, littleEndian);
  return bytes;
}
