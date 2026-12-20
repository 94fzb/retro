import type { VM, NativeMethod } from './vm.js';
type Matrix = number[];
const I = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const apply = (m: Matrix, p: number[]) =>
  [0, 4, 8, 12].map((i) => m[i] * p[0] + m[i + 1] * p[1] + m[i + 2] * p[2] + m[i + 3] * p[3]);
const mul = (a: Matrix, b: Matrix) =>
  a.map((_, i) => {
    const r = i & 12,
      c = i & 3;
    return a[r] * b[c] + a[r + 1] * b[c + 4] + a[r + 2] * b[c + 8] + a[r + 3] * b[c + 12];
  });
function rotation([deg, x, y, z]: number[]) {
  const len = Math.hypot(x, y, z);
  if (!len) return I();
  x /= len;
  y /= len;
  z /= len;
  const t = (deg * Math.PI) / 180,
    c = Math.cos(t),
    s = Math.sin(t),
    u = 1 - c;
  return [
    x * x * u + c,
    x * y * u - z * s,
    x * z * u + y * s,
    0,
    x * y * u + z * s,
    y * y * u + c,
    y * z * u - x * s,
    0,
    x * z * u - y * s,
    y * z * u + x * s,
    z * z * u + c,
    0,
    0,
    0,
    0,
    1,
  ];
}
function orientation(m: Matrix) {
  const angle = Math.acos(Math.max(-1, Math.min(1, (m[0] + m[5] + m[10] - 1) / 2)));
  let axis = [m[9] - m[6], m[2] - m[8], m[4] - m[1]];
  if (angle < 1e-6) return [0, 0, 0, 1];
  if (Math.PI - angle < 1e-5) {
    const i = [0, 1, 2].sort((a, b) => m[b * 5] - m[a * 5])[0];
    axis = [0, 1, 2].map((j) => m[i * 4 + j] + Number(i === j));
  }
  const len = Math.hypot(...axis) || 1;
  return [(angle * 180) / Math.PI, ...axis.map((n) => n / len)];
}
export function installM3G(vm: VM, draw: (s: any, op: string, args: any[]) => void) {
  const root = 'javax/microedition/m3g/',
    ref = (t: string) => 'L' + root + t + ';';
  const N = (c: string, n: string, d: string, f: NativeMethod, stat = false) => vm.native(root + c, n, d, f, stat);
  const bad = () => vm.raise('java/lang/IllegalArgumentException');
  for (const name of [
    'Object3D',
    'Transform',
    'Graphics3D',
    'Transformable',
    'Node',
    'Group',
    'World',
    'Mesh',
    'Camera',
    'VertexArray',
    'VertexBuffer',
    'IndexBuffer',
    'TriangleStripArray',
    'CompositingMode',
    'PolygonMode',
    'Appearance',
    'Background',
  ]) {
    const parents: Record<string, string> = {
      Node: 'Transformable',
      Mesh: 'Node',
      Group: 'Node',
      World: 'Group',
      Camera: 'Node',
      TriangleStripArray: 'IndexBuffer',
    };
    vm.nativeClass(
      root + name,
      name === 'Object3D' || name === 'Transform' || name === 'Graphics3D'
        ? 'java/lang/Object'
        : root + (parents[name] || 'Object3D')
    );
  }
  for (const c of [
    'Transform',
    'World',
    'Camera',
    'Appearance',
    'PolygonMode',
    'Background',
    'CompositingMode',
    'VertexBuffer',
  ])
    N(c, '<init>', '()V', (s) => {
      s.m = I();
      s.pos = [0, 0, 0];
      if (c === 'World') s.children = [];
    });
  function copy(out: any, values: number[]) {
    if (vm.nonnull(out).data.length < values.length) bad();
    values.forEach((v, i) => (out.data[i] = Math.fround(v)));
  }
  N('Transform', 'set', '([F)V', (s, [v]) => {
    if (vm.nonnull(v).data.length < 16) bad();
    s.m = v.data.slice(0, 16);
  });
  N('Transform', 'get', '([F)V', (s, [v]) => copy(v, s.m));
  N('Transform', 'set', '(' + ref('Transform') + ')V', (s, [v]) => {
    s.m = vm.nonnull(v).m.slice();
  });
  N('Transform', 'setIdentity', '()V', (s) => {
    s.m = I();
  });
  N('Transform', 'postTranslate', '(FFF)V', (s, a) => {
    const t = I();
    a.forEach((v, i) => (t[i * 4 + 3] = v));
    s.m = mul(s.m, t);
  });
  N('Transform', 'transform', '([F)V', (s, [a]) => {
    const p = vm.nonnull(a).data;
    if (p.length % 4) bad();
    for (let i = 0; i < p.length; i += 4) apply(s.m, p.slice(i, i + 4)).forEach((v, j) => (p[i + j] = v));
  });
  for (const c of ['Transform', 'Transformable'])
    N(c, 'postRotate', '(FFFF)V', (s, a) => {
      s.m = mul(s.m, rotation(a));
    });
  N('Transformable', 'preRotate', '(FFFF)V', (s, a) => {
    s.m = mul(rotation(a), s.m);
  });
  N('Transformable', 'setOrientation', '(FFFF)V', (s, a) => {
    s.m = rotation(a);
  });
  N('Transformable', 'getOrientation', '([F)V', (s, [v]) => copy(v, orientation(s.m)));
  N('Transformable', 'setTranslation', '(FFF)V', (s, a) => {
    s.pos = a.slice();
  });
  N('Transformable', 'getTranslation', '([F)V', (s, [v]) => copy(v, s.pos));
  N('Camera', 'setPerspective', '(FFFF)V', (s, [fov, aspect, near, far]) => {
    if (!(fov > 0 && fov < 180 && aspect > 0 && near > 0 && far > near)) bad();
    s.projection = [fov, aspect, near, far];
  });
  N('World', 'setActiveCamera', '(' + ref('Camera') + ')V', (s, [camera]) => {
    s.camera = camera;
  });
  N('Group', 'addChild', '(' + ref('Node') + ')V', (s, [child]) => {
    if (s === child || child?.parent) bad();
    vm.nonnull(child).parent = s;
    s.children.push(child);
  });
  N('VertexArray', '<init>', '(III)V', (s, [count, n, size]) => {
    if (count < 1 || count > 65535 || n < 2 || n > 4 || ![1, 2].includes(size)) bad();
    vm.allocate(count * n * size);
    s.n = n;
    s.buf = size === 1 ? new Int8Array(count * n) : new Int16Array(count * n);
  });
  for (const type of ['B', 'S'])
    N('VertexArray', 'set', '(II[' + type + ')V', (s, [first, count, a]) => {
      if (
        first < 0 ||
        count < 0 ||
        (first + count) * s.n > s.buf.length ||
        vm.nonnull(a).data.length < count * s.n
      )
        bad();
      s.buf.set(a.data.slice(0, count * s.n), first * s.n);
    });
  N('VertexBuffer', 'setPositions', '(' + ref('VertexArray') + 'F[F)V', (s, [v, scale, bias]) => {
    s.v = v;
    s.scale = scale;
    s.bias = bias?.data.slice(0, 3) ?? [0, 0, 0];
  });
  N('VertexBuffer', 'setDefaultColor', '(I)V', (s, [v]) => {
    s.color = v;
  });
  N('VertexBuffer', 'setColors', '(' + ref('VertexArray') + ')V', (s, [v]) => {
    s.colors = v;
  });
  N('TriangleStripArray', '<init>', '(I[I)V', (s, [first, l]) => {
    s.first = first;
    s.lengths = vm.nonnull(l).data.slice();
    if (
      first < 0 ||
      s.lengths.some((n: number) => n < 3) ||
      s.lengths.reduce((a: number, b: number) => a + b, first) > 65536
    )
      bad();
  });
  N(
    'Mesh',
    '<init>',
    '(' + ref('VertexBuffer') + '[' + ref('IndexBuffer') + '[' + ref('Appearance') + ')V',
    (s, [vb, idx, apps]) => {
      s.vb = vm.nonnull(vb);
      s.strips = vm.nonnull(idx).data.slice();
      s.apps = apps?.data.slice() ?? [];
      s.pos = [0, 0, 0];
      s.m = I();
      s.opacity = 1;
    }
  );
  N('Mesh', 'getAppearance', '(I)' + ref('Appearance'), (s, [i]) => s.apps[i] ?? null);
  N('Mesh', 'getSubmeshCount', '()I', (s) => s.strips.length);
  N('Node', 'setAlphaFactor', '(F)V', (s, [v]) => {
    s.opacity = v;
  });
  for (const name of ['PolygonMode', 'CompositingMode'])
    N('Appearance', 'set' + name, '(' + ref(name) + ')V', (s, [v]) => {
      s[name] = v;
    });
  N('PolygonMode', 'setCulling', '(I)V', (s, [v]) => {
    s.cull = v;
  });
  N('CompositingMode', 'setBlending', '(I)V', (s, [v]) => {
    s.blend = v;
  });
  N('CompositingMode', 'setAlphaThreshold', '(F)V', (s, [v]) => {
    s.threshold = v;
  });
  const G = 'Graphics3D';
  let graphics: any;
  N(G, 'getInstance', '()' + ref(G), () => (graphics ??= vm.object(root + G)), true);
  N(G, 'bindTarget', '(Ljava/lang/Object;ZI)V', (s, [g]) => {
    s.target = vm.nonnull(g);
  });
  N(G, 'releaseTarget', '()V', (s) => {
    s.target = null;
  });
  N(G, 'render', '(' + ref('World') + ')V', (s, [world]) => {
    const g = vm.nonnull(s.target),
      cam = vm.nonnull(world.camera),
      [fov, aspect, near, far] = cam.projection;
    const w = vm.width,
      h = vm.height,
      k = 0.5 / Math.tan((fov * Math.PI) / 360);
    const view = cam.m.map((_: any, i: number) => cam.m[(i % 4) * 4 + (i >> 2)]);
    const triangles: { z: number; color: number; alpha: number; points: number[] }[] = [];
    let budget = 100000;
    for (const mesh of world.children) {
      if (!mesh.vb || !mesh.opacity) continue;
      const { v, scale, bias, colors } = mesh.vb;
      const project = (i: number) => {
        if (--budget < 0) throw Error('M3G vertex budget exceeded');
        if (i * v.n + 2 >= v.buf.length) bad();
        const p = apply(mesh.m, [...bias.map((b: number, j: number) => b + scale * v.buf[i * v.n + j]), 1]);
        for (let j = 0; j < 3; j++) p[j] += mesh.pos[j] - cam.pos[j];
        const [x, y, z] = apply(view, p);
        return [w * (0.5 - (k * x) / z / aspect), h * (0.5 + (k * y) / z), -z];
      };
      mesh.strips.forEach((strip: any, index: number) => {
        const app = mesh.apps[index];
        if (!app) return;
        let i = strip.first;
        for (const count of strip.lengths) {
          let a = project(i++),
            b = project(i++);
          for (let j = 2; j < count; j++) {
            const c = project(i++),
              z = (a[2] + b[2] + c[2]) / 3;
            const area = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) * (j % 2 ? -1 : 1);
            const mode = app.PolygonMode?.cull ?? 160;
            if (
              Math.min(a[2], b[2], c[2]) >= near &&
              z <= far &&
              area &&
              (mode === 162 || (mode === 160 ? area < 0 : area > 0))
            ) {
              let color = mesh.vb.color ?? -1;
              if (colors) {
                const o = (i - 1) * colors.n,
                  t = colors.buf;
                color =
                  ((colors.n === 4 ? t[o + 3] : 255) << 24) |
                  ((t[o] & 255) << 16) |
                  ((t[o + 1] & 255) << 8) |
                  (t[o + 2] & 255);
              }
              const alpha = (color >>> 24) * mesh.opacity;
              if (alpha >= 255 * (app.CompositingMode?.threshold ?? 0))
                triangles.push({
                  z,
                  color: color & 0xffffff,
                  alpha: Math.round(alpha),
                  points: [a[0], a[1], b[0], b[1], c[0], c[1]],
                });
            }
            a = b;
            b = c;
          }
        }
      });
    }
    draw({ ...g, color: 0, alpha: 255 }, 'fillRect', [0, 0, w, h]);
    for (const t of triangles.sort((a, b) => b.z - a.z))
      draw({ ...g, color: t.color, alpha: t.alpha }, 'fillTriangle', t.points);
  });
}
