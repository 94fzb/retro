import type { VM } from './vm.js';

// JSR-184 1.0, uncompressed sections, static meshes and indexed RGB(A) images.
const types: Record<number, string> = {
  1: 'AnimationController',
  3: 'Appearance',
  5: 'Camera',
  6: 'CompositingMode',
  8: 'PolygonMode',
  10: 'Image2D',
  11: 'TriangleStripArray',
  13: 'Material',
  14: 'Mesh',
  17: 'Texture2D',
  20: 'VertexArray',
  21: 'VertexBuffer',
  22: 'World',
};
export const sceneClasses = Object.values(types);
export function loadScene(vm: VM, bytes: Uint8Array, rotation: (v: number[]) => number[]) {
  const check = (ok: unknown) => {
    if (!ok) throw Error('Invalid or unsupported M3G scene');
  };
  check(
    bytes.length <= 4 * 1024 * 1024 &&
      [171, 74, 83, 82, 49, 56, 52, 187, 13, 10, 26, 10].every((v, i) => bytes[i] === v)
  );
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  let p = 12,
    end = bytes.length;
  const take = (n: number) => {
    check(n <= end - p);
    p += n;
    return p - n;
  };
  const byte = () => d.getUint8(take(1)),
    short = () => d.getUint16(take(2), true),
    word = () => d.getUint32(take(4), true);
  const float = () => {
    const v = d.getFloat32(take(4), true);
    check(Number.isFinite(v));
    return v;
  };
  const list = <T>(n: number, read: () => T) => {
    check(n <= 65535 && n <= end - p);
    return Array.from({ length: n }, read);
  };
  const objects: any[] = [null, null],
    roots = new Set<any>();
  const ref = (kind: number, optional = false) => {
    const i = word();
    if (!i && optional) return null;
    const obj = objects[i];
    check(obj && obj.kind === kind);
    roots.delete(obj);
    return obj;
  };
  const block = () => {
    const n = word();
    return bytes.subarray(take(n), p);
  };
  let header = false;
  while (p < bytes.length) {
    const start = p;
    check(byte() === 0);
    const size = word(),
      length = word();
    check(size === length + 13 && size <= bytes.length - start);
    const limit = p + length;
    let a = 1,
      b = 0;
    for (let i = start; i < limit; i++) {
      a = (a + bytes[i]) % 65521;
      b = (b + a) % 65521;
    }
    check(d.getUint32(limit, true) === b * 65536 + a);
    while (p < limit) {
      end = limit;
      const kind = byte(),
        n = word();
      check(n <= limit - p);
      end = p + n;
      if (!header) {
        check(kind === 0 && byte() === 1 && byte() === 0 && byte() === 0 && word() === bytes.length);
        header = true;
        p = end;
        continue;
      }
      check(types[kind] && objects.length < 4096);
      vm.allocate(n + 64);
      const s = vm.object('javax/microedition/m3g/' + types[kind]);
      s.kind = kind;
      s.userID = word() | 0;
      check(!word() && !word());
      if (kind === 14 || kind === 22 || kind === 5 || kind === 17) {
        s.pos = [0, 0, 0];
        s.m = rotation([0, 0, 0, 0]);
        if (byte()) {
          s.pos = list(3, float);
          const scale = list(3, float);
          s.m = rotation(list(4, float)).map((x, i) => x * (scale[i % 4] ?? 1));
        }
        check(!byte());
        if (kind !== 17) {
          s.enabled = byte();
          byte();
          s.opacity = byte() / 255;
          word();
          check(!byte());
        }
      }
      switch (kind) {
        case 1:
        case 13:
          p = end;
          break;
        case 5:
          check(byte() === 50);
          s.projection = list(4, float);
          break;
        case 6:
          take(4);
          s.blend = byte();
          s.threshold = byte() / 255;
          take(8);
          break;
        case 8:
          s.cull = byte();
          take(5);
          break;
        case 10: {
          const channels = byte() - 96;
          check((channels === 3 || channels === 4) && !byte());
          const w = word(),
            h = word(),
            palette = block(),
            pixels = block();
          check(
            w &&
              h &&
              w <= 1024 &&
              h <= 1024 &&
              (palette.length
                ? pixels.length === w * h &&
                  palette.length % channels === 0 &&
                  palette.length <= 256 * channels &&
                  pixels.every((x) => x * channels < palette.length)
                : pixels.length === w * h * channels)
          );
          Object.assign(s, { w, h, channels, palette, pixels });
          break;
        }
        case 17:
          s.image = ref(10);
          take(3);
          s.blend = byte();
          s.wrap = [byte(), byte()];
          take(2);
          break;
        case 3:
          s.layer = byte();
          s.CompositingMode = ref(6, true);
          check(!word());
          s.PolygonMode = ref(8, true);
          s.Material = ref(13, true);
          s.textures = list(word(), () => ref(17, true));
          break;
        case 20: {
          const size = byte();
          s.n = byte();
          check((size === 1 || size === 2) && s.n >= 2 && s.n <= 4 && !byte());
          s.count = short();
          const length = s.n * s.count;
          s.buf = size === 1 ? new Int8Array(length) : new Int16Array(length);
          for (let j = 0; j < length; j++) s.buf[j] = size === 1 ? byte() : short();
          break;
        }
        case 21: {
          const [r, g, b, a] = list(4, byte);
          s.color = (a << 24) | (r << 16) | (g << 8) | b;
          s.v = ref(20);
          check(s.v.n === 3);
          s.bias = list(3, float);
          s.scale = float();
          ref(20, true);
          s.colors = ref(20, true);
          s.uv = list(word(), () => ({ v: ref(20), bias: list(3, float), scale: float() }));
          break;
        }
        case 11: {
          const encoding = byte();
          check(encoding === 129 || encoding === 130);
          s.indices = list(word(), encoding === 129 ? byte : short);
          s.first = 0;
          s.lengths = list(word(), word);
          check(
            s.lengths.every((v: number) => v >= 3) &&
              s.lengths.reduce((a: number, b: number) => a + b, 0) === s.indices.length
          );
          break;
        }
        case 14:
          s.vb = ref(21);
          s.apps = [];
          s.strips = list(word(), () => {
            const strip = ref(11);
            s.apps.push(ref(3, true));
            return strip;
          });
          break;
        case 22:
          s.children = list(word(), () => ref(14));
          s.camera = ref(5, true);
          check(!word());
          break;
      }
      check(p === end);
      objects.push(s);
      roots.add(s);
    }
    p = limit + 4;
    end = bytes.length;
  }
  check(header && roots.size);
  return [...roots];
}
