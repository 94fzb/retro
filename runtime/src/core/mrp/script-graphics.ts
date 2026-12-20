// SPDX-License-Identifier: MIT
import type { MrpVM } from './vm.js';
import { binaryBytes, binaryString } from './script.js';
import { mrpFontMetrics, mrpGlyphWidth } from './display-metrics.js';
import type { ScriptContext } from './script.js';
import { mrpPath } from './files.js';
const color = (r: number, g: number, b: number) => ((r & 248) << 8) | ((g & 252) << 3) | ((b & 248) >> 3);
const slot = (id: number) => {
  if (!Number.isInteger(id) || id < 0 || id >= 256) throw Error('MRP 资源编号无效');
  return id;
};
const size = (n: number) => {
  if (!Number.isInteger(n) || n < 1 || n > 4096) throw Error('MRP 图形尺寸无效');
  return n;
};
const decode = (s: string, wide = false) => {
  if (typeof s !== 'string' || s.length > 4096) throw Error('MRP 文本无效');
  return new TextDecoder(wide ? 'utf-16be' : 'gbk').decode(binaryBytes(s)).split('\0')[0];
};
export function scriptGraphics(vm: MrpVM) {
  const images = new Map<number, { p: number; w: number; h: number; frame: number }>();
  const grids = new Map<
    number,
    { x: number; y: number; w: number; h: number; step: number; cells: Uint16Array }
  >();
  const sounds = new Map<number, { bytes: Uint8Array; type: number }>();
  const resource = (name: string) => {
    const data = vm.package.files.get(mrpPath(name));
    if (!data) throw Error('MRP 资源不存在：' + name);
    return data;
  };
  const image = (id: number) => {
    const b = images.get(slot(id));
    if (!b) throw Error('MRP 位图未加载');
    return b;
  };
  const grid = (id: number) => {
    const g = grids.get(slot(id));
    if (!g) throw Error('MRP 地图未加载');
    return g;
  };
  function show(this: ScriptContext, id: number, x: number, y: number, rop = 2, index = 0, step = image(id).h) {
    const b = image(id);
    if (!Number.isInteger(index) || index < 0 || (index + 1) * step > b.h)
      throw Error('MRP 帧越界 ' + [id, index, x, y, step, b.h]);
    this.spend(1 + Math.ceil((b.w * step) / 32));
    vm.bitmap(b.p, x | 0, y | 0, b.w, step, rop >>> 0, vm.cpu.u16(b.p), 0, index * step, b.w);
    return [];
  }
  function draw(
    this: ScriptContext,
    s: string,
    x: number,
    y: number,
    r: number,
    g: number,
    b: number,
    wide = false
  ) {
    if (s == null) return [];
    const text = decode(s, wide);
    this.spend(100 + text.length * 16);
    vm.drawText(text, x | 0, y | 0, color(r, g, b));
    return [];
  }
  function rect(this: ScriptContext, x: number, y: number, w: number, h: number, r: number, g: number, b: number) {
    this.spend(
      10 + Math.ceil((Math.min(vm.width, Math.max(0, w | 0)) * Math.min(vm.height, Math.max(0, h | 0))) / 32)
    );
    vm.rectangle(x | 0, y | 0, w | 0, h | 0, color(r, g, b));
    return [];
  }
  function line(this: ScriptContext, x: number, y: number, u: number, v: number, r: number, g: number, b: number) {
    x |= 0;
    y |= 0;
    u |= 0;
    v |= 0;
    const dx = Math.abs(u - x),
      dy = -Math.abs(v - y),
      c = color(r, g, b);
    this.spend(dx - dy + 1);
    let err = dx + dy;
    for (;;) {
      vm.point(x, y, c);
      if (x === u && y === v) break;
      const e = 2 * err;
      if (e >= dy) {
        err += dy;
        x += x < u ? 1 : -1;
      }
      if (e <= dx) {
        err += dx;
        y += y < v ? 1 : -1;
      }
    }
    return [];
  }
  return {
    DrawRect: rect,
    GetRand: (limit: number) => (limit > 0 ? vm.nextRandom() % limit : 0),
    _plat: (code: number, param = 0) => vm.platformStatus(code, param),
    _platEx: (code: number) => (code === 1201 ? [binaryString(mrpFontMetrics(vm.cpu.littleEndian)), 0] : ['', -1]),
    _drawText: draw,
    _drawPoint(x: number, y: number, r: number, g: number, b: number) {
      vm.point(x | 0, y | 0, color(r, g, b));
      return [];
    },
    _bmpDraw(
      this: ScriptContext,
      dst: number,
      x: number,
      y: number,
      src: number,
      sx: number,
      sy: number,
      w: number,
      h: number,
      a: number,
      b: number,
      c: number,
      d: number,
      rop: number
    ) {
      const from = image(src),
        to = image(dst);
      if (a !== 256 || b || c || d !== 256 || ![6, 2].includes(rop)) throw Error('MRP 尚未支持此位图变换');
      if (
        ![x, y, sx, sy].every(Number.isInteger) ||
        sx < 0 ||
        sy < 0 ||
        sx + size(w) > from.w ||
        sy + size(h) > from.h
      )
        throw Error('MRP 位图源越界');
      this.spend(10 + Math.ceil((w * h) / 8));
      const key = vm.cpu.u16(from.p);
      for (let j = 0; j < h; j++) {
        const row = src === dst && y > sy ? h - 1 - j : j;
        if (row + y < 0 || row + y >= to.h) continue;
        const start = from.p + ((sy + row) * from.w + sx) * 2;
        const data = vm.cpu.read(start, w * 2).slice();
        for (let i = Math.max(0, -x); i < Math.min(w, to.w - x); i++) {
          const pixel = vm.cpu.littleEndian ? data[2 * i] | (data[2 * i + 1] << 8) : (data[2 * i] << 8) | data[2 * i + 1];
          if (rop === 2 || pixel !== key) vm.cpu.u16(to.p + ((row + y) * to.w + x + i) * 2, pixel);
        }
      }
      return [];
    },
    _bmpNew(this: ScriptContext, id: number, w: number, h: number) {
      slot(id);
      const bytes = size(w) * size(h) * 2;
      this.spend(Math.ceil(bytes / 32));
      const p = vm.allocate(bytes);
      if (!p) throw Error('MRP 位图内存不足');
      const old = images.get(id);
      if (old) vm.free(old.p);
      images.set(id, { p, w, h, frame: h });
      return [];
    },
    _drawTextEx(
      this: ScriptContext,
      s: string,
      x: number,
      y: number,
      left: number,
      top: number,
      width: number,
      height: number,
      r: number,
      g: number,
      b: number,
      flags: number
    ) {
      const text = decode(s, !!(flags & 1));
      this.spend(100 + text.length * 16);
      const limit = (left | 0) + (width ?? vm.width),
        bottom = (top | 0) + (height ?? vm.height);
      let line = '',
        px = x | 0,
        py = y | 0,
        advance = 0;
      const flush = () => {
        if (line && py >= top && px >= left && py + 16 <= bottom) vm.drawText(line, px, py, color(r, g, b));
        line = '';
        advance = 0;
      };
      for (const ch of text) {
        if (ch === '\r') continue;
        const n = mrpGlyphWidth(ch.charCodeAt(0));
        if (ch === '\n' || px + advance + n > limit) {
          flush();
          if (!(flags & 2)) break;
          px = left | 0;
          py += 16;
          if (py >= bottom) break;
          if (ch === '\n') continue;
        }
        if (px + n <= limit) {
          advance += n;
          line += ch;
        }
      }
      flush();
      return [];
    },
    DrawText: draw,
    _drawRect: rect,
    ClearScreen(this: ScriptContext, r: number, g: number, b: number) {
      return rect.call(this, 0, 0, vm.width, vm.height, r, g, b);
    },
    _textWidth(this: ScriptContext, s: string, wide = false) {
      if (s == null) return [0, 16];
      const t = decode(s, wide);
      this.spend(100 + t.length * 16);
      const glyph = vm.host.text(t, 16);
      return [glyph.width, glyph.height];
    },
    DispUpEx(this: ScriptContext) {
      this.spend(1000);
      vm.redraw();
      return [];
    },
    DrawLine: line,
    _drawLine: line,
    _effSetCon(this: ScriptContext, x: number, y: number, w: number, h: number, r: number, g: number, b: number) {
      this.spend(Math.ceil((vm.width * vm.height) / 16));
      for (let j = Math.max(y | 0, 0); j < Math.min(vm.height, (y | 0) + (h | 0)); j++)
        for (let i = Math.max(x | 0, 0); i < Math.min(vm.width, (x | 0) + (w | 0)); i++) {
          const p = vm.framebuffer + 2 * (j * vm.width + i),
            c = vm.cpu.u16(p);
          vm.cpu.u16(
            p,
            (Math.min(31, ((c >> 11) * r) >>> 8) << 11) |
              (Math.min(63, (((c >> 5) & 63) * g) >>> 8) << 5) |
              Math.min(31, ((c & 31) * b) >>> 8)
          );
        }
      return [];
    },
    BitmapLoad(
      this: ScriptContext,
      id: number,
      name: string,
      sx: number,
      sy: number,
      w: number,
      h: number,
      stride: number
    ) {
      slot(id);
      if (name === "*") {
        const old = images.get(id);
        if (old) vm.free(old.p);
        images.delete(id);
        return [];
      }
      const data = resource(name);
      size(h);
      size(stride);
      if (!sx && !sy && w === stride && data.length % (2 * w) === 0) h = data.length / (2 * w);
      const len = size(w) * size(h) * 2;
      if (
        !Number.isInteger(sx) ||
        !Number.isInteger(sy) ||
        sx < 0 ||
        sy < 0 ||
        sx + w > size(stride) ||
        ((sy + h - 1) * stride + sx + w) * 2 > data.length
      )
        throw Error('MRP 位图资源越界 ' + name + ' ' + data.length + ' ' + len);
      this.spend(h + Math.ceil(len / 32));
      const p = vm.allocate(len);
      if (!p) throw Error('MRP 位图内存不足');
      for (let row = 0; row < h; row++) {
        const start = ((sy + row) * stride + sx) * 2;
        vm.cpu.write(p + row * w * 2, data.subarray(start, start + w * 2));
      }
      const old = images.get(id);
      if (old) vm.free(old.p);
      images.set(id, { p, w, h, frame: h });
      return [];
    },
    BitmapShow(this: ScriptContext, id: number, x: number, y: number, rop = 2) {
      return show.call(this, id, x, y, rop);
    },
    SpriteSet(id: number, step: number) {
      image(id).frame = size(step);
      return [];
    },
    SpriteDraw(this: ScriptContext, id: number, index: number, x: number, y: number, rop = 6) {
      return show.call(this, id, x, y, rop, index, image(id).frame);
    },
    TileSet(this: ScriptContext, id: number, x: number, y: number, w: number, h: number, step: number) {
      if (slot(id) >= 8 || size(w) * size(h) > 65536) throw Error('MRP 地图过大');
      this.spend(w * h);
      grids.set(id, { x: x | 0, y: y | 0, w, h, step: size(step), cells: new Uint16Array(w * h) });
      return [];
    },
    SetTile(id: number, x: number, y: number, value: number) {
      const g = grid(id);
      if (x >= 0 && y >= 0 && x < g.w && y < g.h) g.cells[y * g.w + x] = value;
      return [];
    },
    GetTile(id: number, x: number, y: number) {
      const g = grid(id);
      return x >= 0 && y >= 0 && x < g.w && y < g.h ? g.cells[y * g.w + x] : -1;
    },
    TileDraw(this: ScriptContext, id: number) {
      const g = grid(id),
        b = image(id);
      this.spend(g.cells.length);
      g.cells.forEach((n, i) => {
        if (n !== 65535)
          show.call(this, id, g.x + (i % g.w) * b.w, g.y + Math.floor(i / g.w) * g.step, 2, n, g.step);
      });
      return [];
    },
    SoundSet(id: number, name: string, type: number) {
      sounds.set(slot(id), { bytes: resource(name), type });
      return [];
    },
    SoundPlay(this: ScriptContext, index: number, loop = false) {
      const sound = sounds.get(index);
      if (!sound) return -1;
      const { bytes, type } = sound,
        mime = ['audio/midi', 'audio/x-wav', 'audio/mpeg'][type];
      if (!mime) return -1;
      this.spend(100 + Math.ceil(bytes.length / 128));
      const id = type + 1,
        serial = ++vm.audioSerial;
      vm.host.audio?.({ action: 'create', id, serial, type: mime, bytes: bytes.slice() });
      vm.host.audio?.({ action: 'start', id, serial, position: 0, loops: loop ? -1 : 1 });
      return 0;
    },
    SoundStop(index: number) {
      const sound = sounds.get(index);
      if (!sound) return -1;
      vm.host.audio?.({ action: 'close', id: sound.type + 1, serial: ++vm.audioSerial });
      return 0;
    },
  };
}
