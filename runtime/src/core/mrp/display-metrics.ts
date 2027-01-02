// SPDX-License-Identifier: MIT
// Keep native glyphs, script sys.info and the platform word in agreement.
// These names match the fields exposed to MR scripts.
export const mrpGlyphs = {
  ChineseWidth: 16, ChineseHigh: 16, EnglishWidth: 8, EnglishHigh: 16
} as const;

const compactGlyphs = {
  ChineseWidth: 12, ChineseHigh: 12, EnglishWidth: 6, EnglishHigh: 12
} as const;
type Metrics=typeof mrpGlyphs | typeof compactGlyphs;

// Keep the startup font stable across later framebuffer pitch changes.
export function mrpDisplayMetrics(width:number,height:number):Metrics{
  return width===220 && height===176 ? compactGlyphs : mrpGlyphs;
}

export function mrpGlyphWidth(code: number, metrics:Metrics=mrpGlyphs) {
  return code < 128 ? metrics.EnglishWidth : metrics.ChineseWidth;
}

// mr_platEx(1201) returns a single int32, not a byte string in fixed order.
export function mrpFontMetrics(littleEndian: boolean, metrics:Metrics=mrpGlyphs) {
  const {ChineseWidth, ChineseHigh, EnglishWidth, EnglishHigh} = metrics;
  const word = ChineseWidth | (ChineseHigh << 8) | (EnglishWidth << 16) | (EnglishHigh << 24);
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, word, littleEndian);
  return bytes;
}
