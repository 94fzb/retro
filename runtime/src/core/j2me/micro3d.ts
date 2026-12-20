// SPDX-License-Identifier: MIT
import type { VM, NativeMethod } from './vm.js';
import { actions, model, texture } from './micro3d-data.js';
const root = 'com/mascotcapsule/micro3d/v3/',
  A = 'AffineTrans',
  V = 'Vector3D',
  G = 'Graphics3D',
  L = 'FigureLayout',
  F = 'Figure',
  T = 'Texture',
  E = 'Effect3D',
  B = 'ActionTable';
const ref = (k: string) => 'L' + root + k + ';';
const identity = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
const dot = (a: number[], b: number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: number[], b: number[]) =>
  a.map((_, i) => a[(i + 1) % 3] * b[(i + 2) % 3] - a[(i + 2) % 3] * b[(i + 1) % 3]);
const unit = (v: number[]) => {
  const n = Math.hypot(...v) || 1;
  return v.map((x) => x / n);
};
const mul = (a: number[], b: number[]) =>
  a.map((_, i) => {
    const r = i & 12,
      c = i % 4;
    return a[r] * b[c] + a[r + 1] * b[c + 4] + a[r + 2] * b[c + 8] + (c === 3 ? a[r + 3] : 0);
  });
const rotation = (axis: number, angle: number) => {
  const m = identity(),
    j = (axis + 1) % 3,
    k = (axis + 2) % 3,
    r = (angle * Math.PI) / 2048;
  m[4 * j + j] = m[4 * k + k] = Math.cos(r);
  m[4 * k + j] = Math.sin(r);
  m[4 * j + k] = -Math.sin(r);
  return m;
};
const fields = identity().map((_, i) => root + A + '.m' + (i >> 2) + (i % 4) + 'I');
const read = (o: any) => fields.map((f, i) => o.fields.get(f) / (i % 4 === 3 ? 1 : 4096));
const write = (o: any, m: number[]) =>
  fields.forEach((f, i) => o.fields.set(f, Math.round(m[i] * (i % 4 === 3 ? 1 : 4096)) | 0));
const vector = (o: any) => ['x', 'y', 'z'].map((k) => o.fields.get(root + V + '.' + k + 'I'));
function sample(keys: number[][], frame: number, initial: number[]) {
  if (!keys.length) return initial;
  let i = 0;
  while (i + 1 < keys.length && keys[i + 1][0] <= frame) i++;
  const a = keys[i],
    b = keys[i + 1],
    t = b ? Math.max(0, (frame - a[0]) / (b[0] - a[0] || 1)) : 0;
  return a.slice(1).map((v, j) => (b ? v + (b[j + 1] - v) * t : v));
}
function pose(track: ReturnType<typeof actions>[number]['tracks'][number], frame: number) {
  if (track.m) return track.m;
  const p = sample(track.position, frame, [0, 0, 0]),
    s = sample(track.scale, frame, [4096, 4096, 4096]);
  const z = unit(sample(track.direction, frame, [0, 0, 1])),
    x = unit(cross(Math.abs(z[1]) > 0.999 ? [0, 0, 1] : [0, 1, 0], z)),
    y = cross(z, x);
  const basis = identity().map((_, i) => (i % 4 === 3 ? p[i >> 2] : [x, y, z][i % 4][i >> 2]));
  return mul(basis, rotation(2, sample(track.roll, frame, [0])[0])).map((v, i) =>
    i % 4 === 3 ? v : (v * s[i % 4]) / 4096
  );
}
export function installMicro3D(vm: VM, draw: (s: any, op: string, args: any[]) => void) {
  const N = (c: string, k: string, d: string, f: NativeMethod, stat = false) => vm.native(root + c, k, d, f, stat);
  for (const k of [A, V, G, L, F, T, E, B, 'Light', 'Util3D']) vm.nativeClass(root + k);
  for (const key of [...fields, ...['x', 'y', 'z'].map((k) => root + V + '.' + k + 'I')]) {
    const [c, f] = key.split('.');
    vm.getClass(c).fields.push({ name: f.slice(0, -1), desc: 'I', flags: 0 });
  }
  N('Util3D', 'sqrt', '(I)I', (_, [x]) => Math.sqrt(x) | 0, true);
  for (const sig of ['()V', '(III)V'])
    N(V, '<init>', sig, (o, a) => {
      ['x', 'y', 'z'].forEach((k, i) => o.fields.set(root + V + '.' + k + 'I', a[i] ?? 0));
    });
  N(V, 'innerProduct', '(' + ref(V).repeat(2) + ')I', (_, [a, b]) => dot(vector(a), vector(b)) | 0, true);
  N(A, '<init>', '()V', (o) => write(o, identity()));
  for (const [i, k] of ['X', 'Y', 'Z'].entries())
    for (const op of ['rotation', 'setRotation'])
      N(A, op + k, '(I)V', (o, [angle]) => write(o, rotation(i, angle)));
  for (const op of ['mul', 'multiply'])
    N(A, op, '(' + ref(A).repeat(2) + ')V', (o, [a, b]) => write(o, mul(read(a), read(b))));
  for (const op of ['lookAt', 'setViewTrans'])
    N(A, op, '(' + ref(V).repeat(3) + ')V', (o, [p, d, u]) => {
      const eye = vector(p),
        z = unit(vector(d)),
        x = unit(cross(z, vector(u))),
        y = cross(z, x);
      write(
        o,
        [x, y, z].flatMap((v) => [...v, -dot(v, eye)])
      );
    });
  for (const [cls, parse] of [
    [F, model],
    [T, texture],
    [B, actions],
  ] as const)
    for (const type of ['Ljava/lang/String;', '[B']) {
      N(cls, '<init>', '(' + type + (cls === T ? 'Z' : '') + ')V', (o, [arg]) => {
        vm.nonnull(arg);
        const data =
          type === '[B'
            ? Uint8Array.from(arg.data)
            : vm.jar.files.get((typeof arg === 'string' ? arg : arg.value).replace(/^\//, ''));
        if (!data || data.length > 4 * 1024 * 1024)
          return vm.raise('java/io/IOException', 'Invalid Micro3D asset');
        vm.allocate(data.length * 4);
        o.asset = parse(data);
      });
    }
  for (const op of ['getNumFrames', 'getNumFrame']) N(B, op, '(I)I', (o, [i]) => o.asset[i].frames);
  for (const sig of [ref(T), '[' + ref(T)])
    N(F, 'setTexture', '(' + sig + ')V', (o, [v]) => {
      o.textures = v?.data ?? [v];
    });
  N(F, 'setPosture', '(' + ref(B) + 'II)V', (o, [table, id, f]) => {
    o.action = table?.asset[id];
    o.frame = f / 65536;
  });
  N(L, '<init>', '()V', (o) => {
    o.center = [0, 0];
    o.scale = [4096, 4096];
  });
  N(L, 'setAffineTrans', '(' + ref(A) + ')V', (o, [m]) => {
    o.trans = m;
  });
  for (const [op, key] of [
    ['Center', 'center'],
    ['Scale', 'scale'],
    ['Perspective', 'perspective'],
  ])
    N(L, 'set' + op, op === 'Perspective' ? '(III)V' : '(II)V', (o, a) => {
      o[key] = a.slice();
    });
  for (const [cls, sig, names] of [
    ['Light', ref(V) + 'II', ['direction', 'dirIntensity', 'ambIntensity']],
    [E, ref('Light') + 'IZ' + ref(T), ['light', 'shading', 'semiTransparentEnabled', 'sphereMap']],
  ] as const) {
    for (const desc of ['()V', '(' + sig + ')V'])
      N(cls, '<init>', desc, (o, a) => {
        names.forEach((k, i) => (o[k] = a[i]));
      });
    for (const k of names)
      N(
        cls,
        'set' + k[0].toUpperCase() + k.slice(1),
        '(' +
          ((
            { direction: ref(V), light: ref('Light'), sphereMap: ref(T), semiTransparentEnabled: 'Z' } as Record<
              string,
              string
            >
          )[k] ?? 'I') +
          ')V',
        (o, [v]) => {
          o[k] = v;
        }
      );
  }
  N(G, '<init>', '()V', (o) => {
    o.target = null;
  });
  const graphics = '(Ljavax/microedition/lcdui/Graphics;)V';
  N(G, 'bind', graphics, (o, [g]) => {
    o.target = vm.nonnull(g);
    o.width = vm.width;
    o.height = vm.height;
    o.pixels = new Int32Array(vm.width * vm.height);
    o.depth = new Float32Array(vm.width * vm.height);
    o.depth.fill(Infinity);
    o.budget = 8000000;
  });
  function flush(o: any) {
    if (o.dirty) {
      draw(o.target, 'drawRGB', [o.pixels, 0, 0, o.width, o.height, true]);
      o.pixels = new Int32Array(o.width * o.height);
      o.depth.fill(Infinity);
      o.dirty = false;
    }
  }
  N(G, 'flush', '()V', flush);
  N(G, 'release', graphics, (o) => {
    flush(o);
    o.target = null;
    o.pixels = o.depth = null;
  });
  function project(o: any, layout: any, x: number, y: number, t: number[], v: ArrayLike<number>, k: number) {
    const [u, w, z] = [0, 4, 8].map((r) => t[r] * v[k] + t[r + 1] * v[k + 1] + t[r + 2] * v[k + 2] + t[r + 3]);
    const scale = layout.perspective ? o.width / (2 * z * Math.tan((layout.perspective[2] * Math.PI) / 4096)) : 0;
    return [
      x + layout.center[0] + u * (scale || layout.scale[0] / 4096),
      y + layout.center[1] + w * (scale || layout.scale[1] / 4096),
      z,
    ];
  }
  N(
    G,
    'renderPrimitives',
    '(' + ref(T) + 'II' + ref(L) + ref(E) + 'II[I[I[I[I)V',
    (o, [tex, x, y, l, e, op, count, vertices, normals, colors, coords]) => {
      const size = op >>> 24;
      if ((size !== 3 && size !== 4) || count < 0 || count > 4096 || vertices.data.length < count * size * 3)
        throw Error('Unsupported Micro3D primitive ' + op.toString(16));
      const matrix = l.trans ? read(l.trans) : identity();
      for (let i = 0; i < count; i++) {
        const idx = Array.from({ length: size }, (_, j) => j);
        const points = idx.map((j) => project(o, l, x, y, matrix, vertices.data, (i * size + j) * 3));
        if (l.perspective && points.some((p) => p[2] < l.perspective[0] || p[2] > l.perspective[1])) continue;
        const uv = coords?.data.slice(i * size * 2, (i + 1) * size * 2) ?? [];
        const f = { idx, uv, color: colors?.data[i] ?? colors?.data[0] ?? 0xffffff, texture: 0, flags: op };
        const image = uv.length === size * 2 ? tex?.asset : null;
        triangle(o, points, f, image, 0, 1, 2);
        if (size === 4) triangle(o, points, f, image, 2, 1, 3);
      }
    }
  );
  N(G, 'renderFigure', '(' + ref(F) + 'II' + ref(L) + ref(E) + ')V', (o, [fig, x, y, layout]) => {
    const m: ReturnType<typeof model> = fig.asset,
      points: number[][] = [],
      matrices: number[][] = [];
    const view = layout.trans ? read(layout.trans) : identity();
    for (const [i, bone] of m.skeleton.entries()) {
      const track = fig.action?.tracks[i];
      let matrix = track ? mul(bone.m, pose(track, fig.frame)) : bone.m;
      if (bone.parent >= 0) matrix = mul(matrices[bone.parent], matrix);
      matrices.push(matrix);
      const t = mul(view, matrix);
      for (let j = 0; j < bone.count; j++) {
        const k = points.length * 3,
          v = m.vertices;
        points.push(project(o, layout, x, y, t, v, k));
      }
    }
    for (const f of m.faces) {
      if (
        layout.perspective &&
        f.idx.some((i) => points[i][2] < layout.perspective[0] || points[i][2] > layout.perspective[1])
      )
        continue;
      const tex = fig.textures?.[f.texture]?.asset;
      triangle(o, points, f, tex, 0, 1, 2);
      if (f.idx.length === 4) triangle(o, points, f, tex, 2, 1, 3);
    }
  });
}
function triangle(
  o: any,
  points: number[][],
  face: ReturnType<typeof model>['faces'][number],
  tex: ReturnType<typeof texture> | undefined,
  i: number,
  j: number,
  k: number
) {
  const a = points[face.idx[i]],
    b = points[face.idx[j]],
    c = points[face.idx[k]];
  const dx = b[0] - a[0],
    dy = b[1] - a[1],
    ex = c[0] - a[0],
    ey = c[1] - a[1],
    area = dx * ey - dy * ex;
  if (!area) return;
  const left = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0]))),
    right = Math.min(o.width, Math.ceil(Math.max(a[0], b[0], c[0]))),
    top = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1]))),
    bottom = Math.min(o.height, Math.ceil(Math.max(a[1], b[1], c[1])));
  if (right <= left || bottom <= top) return;
  o.budget -= (right - left) * (bottom - top);
  if (o.budget < 0) throw Error('Micro3D rendering budget exceeded');
  for (let y = top; y < bottom; y++)
    for (let x = left; x < right; x++) {
      const u = x + 0.5 - a[0],
        v = y + 0.5 - a[1],
        l = (u * ey - v * ex) / area,
        m = (v * dx - u * dy) / area,
        n = 1 - l - m;
      if (l < 0 || m < 0 || n < 0) continue;
      const z = a[2] * n + b[2] * l + c[2] * m,
        offset = y * o.width + x;
      if (z > o.depth[offset]) continue;
      let color = face.color;
      if (tex) {
        const sample = (r: number) =>
          Math.round(face.uv[i * 2 + r] * n + face.uv[j * 2 + r] * l + face.uv[k * 2 + r] * m);
        color = tex.pixels[(sample(1) % tex.height) * tex.width + (sample(0) % tex.width)];
      }
      o.depth[offset] = z;
      o.pixels[offset] = 0xff000000 | color;
      o.dirty = true;
    }
}
