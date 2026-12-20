// SPDX-License-Identifier: MIT
// MBAC v5 and MTRA v5. Each packed section begins at a byte boundary.
function check(ok: unknown) {
  if (!ok) throw Error('Invalid or unsupported Micro3D data');
}
function reader(data: Uint8Array) {
  let cursor = 0;
  const bits = (width: number, signed = false) => {
    check(width <= 16 && cursor + width <= data.length * 8);
    const i = cursor >> 3,
      offset = cursor & 7;
    cursor += width;
    const word = (data[i] | (data[i + 1] << 8) | (data[i + 2] << 16)) >>> offset;
    return signed ? (word << (32 - width)) >> (32 - width) : word & ((1 << width) - 1);
  };
  return {
    bits,
    align: () => {
      cursor = (cursor + 7) & ~7;
    },
    byte: () => bits(8),
    word: () => bits(16),
    short: () => bits(16, true),
    matrix: () => Array.from({ length: 12 }, (_, i) => bits(16, true) / (i % 4 === 3 ? 1 : 4096)),
  };
}
export function model(data: Uint8Array) {
  const { bits, align, byte, word, short, matrix } = reader(data);
  check(word() === 0x424d && word() === 5 && byte() === 2);
  const normals = byte();
  check((normals === 2 || normals === 0) && byte() === 3 && byte() === 1);
  const n = word(),
    tri = word(),
    quad = word(),
    bones = word(),
    ct = word(),
    cq = word(),
    textures = word(),
    patterns = word(),
    colors = word();
  check(n && bones <= 2048 && textures <= 64 && patterns <= 128 && tri + quad + ct + cq <= 50000);
  const groups = Array.from({ length: patterns }, () =>
    Array.from({ length: textures + 1 }, () => [word(), word()])
  );
  const vertices = new Int16Array(3 * n);
  for (let i = 0; i < vertices.length; ) {
    const header = byte(),
      width = [8, 10, 13, 16][header >> 6],
      end = i + 3 * ((header & 63) + 1);
    check(end <= vertices.length);
    while (i < end) vertices[i++] = bits(width, true);
  }
  align();
  if (normals) for (let i = 0; i < n; i++) bits(bits(7) === 64 ? 3 : 8);
  align();
  const faces: { idx: number[]; uv: number[]; color: number; texture: number; flags: number }[] = [];
  for (const textured of [false, true]) {
    const triangles = textured ? tri : ct,
      quads = textured ? quad : cq;
    if (!triangles && !quads) continue;
    const mat = byte(),
      index = byte(),
      channel = byte(),
      select = byte();
    const palette: number[] = [];
    if (!textured) {
      byte();
      for (let i = 0; i < colors; i++) palette.push((bits(channel) << 16) | (bits(channel) << 8) | bits(channel));
    }
    for (let i = 0; i < triangles + quads; i++) {
      const flags = bits(mat),
        count = i < triangles ? 3 : 4,
        idx = Array.from({ length: count }, () => bits(index));
      check(idx.every((x) => x < n));
      const color = textured ? 0xffffff : palette[bits(select)];
      check(color !== undefined);
      const uv = textured ? Array.from({ length: count * 2 }, () => bits(channel)) : [];
      faces.push({ idx, uv, color, texture: textured ? 0 : -1, flags });
    }
    align();
  }
  let it = ct + cq,
    iq = it + tri;
  for (const group of groups)
    for (let t = 1; t < group.length; t++) {
      const [a, b] = group[t];
      check(it + a <= ct + cq + tri && iq + b <= faces.length);
      for (let j = 0; j < a; j++) faces[it++].texture = t - 1;
      for (let j = 0; j < b; j++) faces[iq++].texture = t - 1;
    }
  let total = 0;
  const skeleton = Array.from({ length: bones }, (_, i) => {
    const count = word(),
      parent = short();
    check(parent >= -1 && parent < i);
    total += count;
    return { count, parent, m: matrix() };
  });
  check(total === n);
  return { vertices, skeleton, faces };
}
export function texture(data: Uint8Array) {
  const d = new DataView(data.buffer, data.byteOffset, data.byteLength);
  check(
    data.length >= 54 &&
      d.getUint16(0, true) === 0x4d42 &&
      d.getUint32(14, true) === 40 &&
      d.getUint16(28, true) === 8 &&
      !d.getUint32(30, true)
  );
  const offset = d.getUint32(10, true),
    width = d.getUint32(18, true),
    height = d.getUint32(22, true),
    stride = (width + 3) & ~3;
  check(
    width && height && width <= 1024 && height <= 1024 && offset >= 58 && offset + stride * height <= data.length
  );
  const pixels = new Int32Array(width * height);
  for (let i = 0; i < pixels.length; i++) {
    const id = data[offset + (height - 1 - Math.floor(i / width)) * stride + (i % width)];
    check(58 + id * 4 <= offset);
    pixels[i] = d.getUint32(54 + 4 * id, true) & 0xffffff;
  }
  return { width, height, pixels };
}
export function actions(data: Uint8Array) {
  const { word, byte, short, matrix } = reader(data);
  check(word() === 0x544d && word() === 5);
  const count = word(),
    bones = word();
  check(count * bones <= 32768 && count <= 1024);
  for (let i = 0; i < 10; i++) word();
  let budget = 120000;
  const keys = (n: number) => {
    const size = word();
    budget -= size;
    check(budget >= 0);
    return Array.from({ length: size }, () => [word(), ...Array.from({ length: n }, short)]);
  };
  return Array.from({ length: count }, () => {
    const frames = word();
    const tracks = Array.from({ length: bones }, () => {
      const type = byte();
      check(type <= 6);
      const m = type === 0 ? matrix() : null;
      const position = type === 2 || type === 6 ? keys(3) : type === 3 ? [[0, short(), short(), short()]] : [];
      const scale = type === 2 ? keys(3) : [];
      const direction = type >= 2 ? keys(3) : [];
      const roll = type === 3 ? [[0, short()]] : [2, 4, 6].includes(type) ? keys(1) : [];
      return { m, position, scale, direction, roll };
    });
    const dynamic = word();
    for (let i = 0; i < dynamic; i++) {
      word();
      word();
      word();
    }
    return { frames, tracks };
  });
}
