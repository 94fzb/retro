import {crc32} from './crc32';

type Pixel = (x: number, y: number) => number;

// Synchronous, including in workers and Node. A 96px thumbnail fits in one
// stored DEFLATE block. Do not depend on canvas or retain the source buffer.
export function thumbnail(w: number, h: number, pixel: Pixel) {
  const scale = Math.min(1, 96 / Math.max(w, h));
  const width = Math.max(1, Math.round(w * scale)), height = Math.max(1, Math.round(h * scale));
  const header = new Uint8Array(13), dimensions = new DataView(header.buffer);
  dimensions.setUint32(0, width);
  dimensions.setUint32(4, height);
  header.set([8, 6], 8); // RGBA
  const length = (width * 4 + 1) * height;
  const data = new Uint8Array(length + 11), view = new DataView(data.buffer);
  data.set([0x78, 1, 1]);
  view.setUint16(3, length, true);
  view.setUint16(5, ~length, true);
  let p = 7;
  for (let y = 0; y < height; y++) {
    p++; // filter type 0
    for (let x = 0; x < width; x++) {
      const color = pixel(Math.floor((x + 0.5) * w / width), Math.floor((y + 0.5) * h / height));
      view.setUint32(p, (color << 8) | (color >>> 24));
      p += 4;
    }
  }
  let a = 1, b = 0;
  for (let i = 7; i < p; i++) { a = (a + data[i]) % 65521; b = (b + a) % 65521; }
  view.setUint32(p, (b << 16) | a);
  function chunk(name: string, bytes = new Uint8Array()) {
    const out = new Uint8Array(12 + bytes.length), v = new DataView(out.buffer);
    v.setUint32(0, bytes.length);
    out.set(new TextEncoder().encode(name), 4);
    out.set(bytes, 8);
    v.setUint32(out.length - 4, crc32(out.subarray(4, -4)));
    return out;
  }
  return new Blob([Uint8Array.of(137,80,78,71,13,10,26,10), chunk('IHDR',header), chunk('IDAT',data), chunk('IEND')], {type:'image/png'});
}
