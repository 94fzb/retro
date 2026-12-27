import {argbFrom565} from '../handset/raster';
import {crc32} from './package';

type Files = ReadonlyMap<string, Uint8Array>;
type Pixel = (x: number, y: number) => number;

// Synchronous, including in workers and Node. A 96px thumbnail fits in one
// stored DEFLATE block. Do not depend on canvas or retain the source buffer.
function thumbnail(w: number, h: number, pixel: Pixel) {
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

function bitmap(bytes: Uint8Array, width: number, height: number, littleEndian = true) {
  if (bytes.length !== width * height * 2) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const keyed = view.getUint16(0, littleEndian) === 0xf81f;
  return thumbnail(width, height, (x,y) => {
    const px = view.getUint16((y * width + x) * 2, littleEndian);
    return keyed && px === 0xf81f ? 0 : argbFrom565(px);
  });
}

export function mrpSquareIcon(bytes: Uint8Array) {
  const size = Math.sqrt(bytes.length / 2);
  if ([16,20,24,28,32,36,40,48,64,72,80,96].includes(size)) return bitmap(bytes,size,size);
}

// Some SDKs use .png for top-down indices into a little-endian RGB565 palette.
// Others keep the Windows bitmap header for .bmp256 and .8bp.
export function mrpBitmap(bytes: Uint8Array, cover: boolean) {
  if (bytes.length < 8 || bytes.length > 512 * 512 * 4 + 1078) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number) => view.getUint16(offset, true);
  const dword = (offset: number) => view.getUint32(offset, true);
  const bmp = word(0) === 0x4d42;
  if (bmp && (bytes.length < 54 || dword(2) !== bytes.length || dword(14) !== 40 || word(26) !== 1)) return;
  const w = bmp ? dword(18) : word(0), h = bmp ? dword(22) : word(2);
  if (!w || !h || w > 512 || h > 512 || (cover && !coverShape(w, h))) return;
  if (bmp && word(28) !== 8) {
    const depth = word(28), offset = dword(10), stride = ((w * depth + 31) >>> 5) * 4;
    if (offset < 54 || offset + stride * h !== bytes.length) return;
    if (depth === 16 && offset >= 66 && dword(30) === 3 && dword(54) === 0xf800 &&
        [0x07e0,0x07f0].includes(dword(58)) && dword(62) === 0x001f) {
      // Some desktop icon sets have a nonstandard green mask but use RGB565.
      return thumbnail(w,h,(x,y) => argbFrom565(word(offset + (h-y-1) * stride + x*2)));
    }
    if ((depth === 24 || depth === 32) && dword(30) === 0) {
      return thumbnail(w,h,(x,y) => {
        const pos = offset + (h-y-1) * stride + x * (depth / 8);
        return 0xff000000 | bytes[pos+2] << 16 | bytes[pos+1] << 8 | bytes[pos];
      });
    }
    return;
  }
  if (bmp && dword(30) !== 0) return;
  const count = bmp ? dword(46) || 256 : word(5);
  const start = bmp ? dword(10) : 7 + 2 * count, stride = bmp ? (w + 3) & ~3 : w;
  if (!count || count > 256 || (bmp ? start < 54 + 4 * count : bytes[4] > 1)) return;
  const end = start + stride * h;
  // bmp256 writers may align the last byte of the entire file to a DWORD.
  if (end !== bytes.length && !(bmp && Math.ceil(end / 4) * 4 === bytes.length && !bytes.subarray(end).some(Boolean))) return;
  const palette = Array.from({length: count}, (_,i) => bmp ? 0xff000000 | dword(54 + 4 * i)
    : bytes[4] && i === 0 ? 0 : argbFrom565(word(7 + 2 * i)));
  for (let row = start; row < end; row += stride)
    for (let i = row; i < row + w; i++) if (bytes[i] >= count) return;
  return thumbnail(w, h, (x,y) => palette[bytes[start + (bmp ? h - 1 - y : y) * stride + x]]);
}

export function coverShape(w: number, h: number) {
  // 137x136 is the shared Sky startup screen, including the indexed variant.
  return Math.min(w,h) >= 40 && Math.max(w,h) <= 2 * Math.min(w,h) && !(w === 137 && h === 136);
}

// The SDK strips width and height from BMPs. Only reconstruct reviewed
// package/resource combinations with the exact expected byte count.
type Layout = [names: string, width: number, height: number, columns?: number];
const layouts = new Map<string, Layout[]>([
  ['12530', [['logo',61,31]]],
  ['ipqq', [['logo',96,97]]],
  ['fetion', [['login',84,113]]],
  ['otafx3', [['logo',115,56]]],
  ['wbrw', [['logo',96,120]]],
  ['opttyy', [['logo',84,160]]],
  ['opglqa', [['logo_exit01',98,97]]],
  ['xploremp', [['logo_star',126,142],['logo_star',156,163]]],
  ['oprxyd', [['logo_star',160,160]]],
  ['gtrrw', [['login_logo',126,120]]],
  ['mpmusic', [['logo',49,19]]],
  ['cookie', [['main_t_logo',30,24]]],
  ['opsszz', [['back1',176,220]]],
  ['bubble', [['bubble_logo',166,126]]],
  ['tetris', [['tetris_n',240,120]]],
  ['azxhl', [['cover_bg1 cover_bg2 cover_bg3 cover_bg4',120,160,2]]],
  ['gjpfcm', [['main_0 main_1 main_2 main_3',240,80]]],
  ['gmxjy', [['kj_bg1 kj_bg2',240,160]]],
  ['gxyjbx', [['open0 open1',240,160]]],
  ['gxyjjs', [['open0 open1 open2 open3',240,80]]],
  ['gbxsgxq', [['hlogo1 hlogo2 hlogo3 hlogo4',240,80]]],
  ['gqlbhd', [['m1 m2 m3 m4',240,80]]],
  ['gswqs', [['m1 m2 m3 m4',120,160,2]]],
  ['glsjcz', [['000 001',240,148]]],
  ['gjxwsmn', [['part11 part22 part33 part44',240,80]]],
  ['gdgjj', [['fengmian004',240,119]]],
  ['gxjfl', [['mus3',240,320]]],
]);
const bandsByPackage = new Map([['gdhxya',[250,70]],['gcjrzg',[290]],['gzsglb',[66,187,57]],['gxjwqp',[266]]]);

// Both variants split a 240x320 menu into four 120x160 quadrants.
function menuQuadrants(files: Files, pic: boolean) {
  const parts: DataView[] = [];
  for (let i = 0; i < 4; i++) {
    const bytes = files.get(pic ? 'mmenu' + i + '.pic' : 'menu' + (i || '') + '.tmp');
    const header = pic ? 32 : 5;
    if (!bytes || bytes.length !== header + 120 * 160 * 2) return;
    const v = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    if (pic ? v.getUint16(0) !== 0x5032 || v.getUint16(22,true) !== 120 || v.getUint16(24,true) !== 160
            : v.getUint16(0,true) !== 1 || bytes[2] !== 120 || bytes[3] !== 160) return;
    parts.push(new DataView(bytes.buffer,bytes.byteOffset + header,bytes.length - header));
  }
  return thumbnail(240,320,(x,y) => {
    const part = parts[Math.floor(y/160)*2 + Math.floor(x/120)];
    return argbFrom565(part.getUint16(((y%160)*120 + x%120)*2,true));
  });
}

export function mrpCover(files: Files, filename = '') {
  const key = filename.toLowerCase().replace(/\.(mrp|mpr)$/, '');
  for (const [names,w,h,columns = 1] of layouts.get(key) ?? []) {
    const parts = names.split(' ').map(name => files.get(name + '.bmp'));
    if (!parts.every((part): part is Uint8Array => part?.length === w * h * 2)) continue;
    if (parts.length === 1) return bitmap(parts[0],w,h);
    const views = parts.map(part => new DataView(part.buffer,part.byteOffset,part.byteLength));
    return thumbnail(w * columns, h * parts.length / columns, (x,y) => {
      const part = views[Math.floor(y / h) * columns + Math.floor(x / w)];
      return argbFrom565(part.getUint16(((y % h) * w + x % w) * 2,true));
    });
  }
  for (const name of ['cover.bmp','title.bmp','splash.bmp']) {
    const bytes = files.get(name);
    if (!bytes || (bytes[0] === 66 && bytes[1] === 77)) continue;
    const size = [[128,160],[176,220],[240,320],[240,400],[320,480],[240,256],[240,270]]
      .find(([w,h]) => w * h * 2 === bytes.length);
    if (size) return bitmap(bytes,size[0],size[1]);
  }
  // A second layout stores horizontal bands of unequal height.
  const bands = bandsByPackage.get(key);
  if (bands) {
    const parts = bands.map((height,i) => files.get('muen_' + (i+1) + '.bmp'));
    if (parts.every((part,i): part is Uint8Array => part?.length === bands[i] * 480)) {
      const height = bands.reduce((sum,n) => sum + n);
      const all = new Uint8Array(height * 480);
      let offset = 0;
      for (const part of parts) { all.set(part,offset);offset += part.length; }
      return bitmap(all,240,height,key !== 'gxjwqp');
    }
  }
  // menu.tmp: 15 x 20 tiles, each prefixed by its width, height and flags.
  const menu = files.get('menu.tmp');
  if (menu?.length === 2 + 300 * 515 && menu[0] === 44 && menu[1] === 1) {
    for (let pos = 2; pos < menu.length; pos += 515)
      if (menu[pos] !== 16 || menu[pos + 1] !== 16) return;
    const view = new DataView(menu.buffer, menu.byteOffset, menu.byteLength);
    return thumbnail(240,320,(x,y) => {
      const tile = (y >> 4) * 15 + (x >> 4);
      return argbFrom565(view.getUint16(5 + 515 * tile + ((y % 16) * 16 + x % 16) * 2,true));
    });
  }
  return menuQuadrants(files,false) ?? menuQuadrants(files,true);
}
