export const D = (value: any) => ({ double: value });
export const number = (v: any) => v && typeof v === 'object' && 'double' in v ? v.double : Number(v);
export const wide = (v: any) => typeof v === 'bigint' || !!(v && typeof v === 'object' && 'double' in v);
export const zero = (type: string) => type === 'J' ? 0n : type === 'D' ? D(0) : /^[L[]/.test(type) ? null : 0;

// JVM modified UTF-8 encodes UTF-16 code units (including NUL and surrogate pairs).
export function decodeMUTF8(bytes: Uint8Array) {
  let out = '';
  for (let i = 0; i < bytes.length;) {
    const a = bytes[i++];
    if (a < 128) out += String.fromCharCode(a);
    else if ((a & 224) === 192) out += String.fromCharCode(((a & 31) << 6) | (bytes[i++] & 63));
    else if ((a & 240) === 224) out += String.fromCharCode(((a & 15) << 12) | ((bytes[i++] & 63) << 6) | (bytes[i++] & 63));
    else throw new Error('Invalid modified UTF-8');
  }
  return out;
}
export function descriptor(text: string) {
  const args = text.slice(1, text.indexOf(')')).match(/\[*L[^;]+;|\[*[BCDFIJSZ]/g) || [];
  return { args, result: text.slice(text.indexOf(')') + 1) };
}
export function parseClass(bytes: Uint8Array<ArrayBuffer>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let p = 0;
  const u1 = () => view.getUint8(p++);
  const u2 = () => { const v = view.getUint16(p); p += 2; return v; };
  const u4 = () => { const v = view.getUint32(p); p += 4; return v; };
  if (u4() !== 0xcafebabe) throw new Error('Invalid Java class magic');
  const minor = u2(), major = u2();
  if (major > 52) throw new Error(`Class version ${major} is unsupported; select a Java ME MIDlet`);
  const cp = new Array(u2());
  for (let i = 1; i < cp.length; i++) {
    const tag = u1();
    if (tag === 1) { const n = u2(); cp[i] = { tag, value: decodeMUTF8(bytes.subarray(p, p + n)) }; p += n; }
    else if (tag === 3) { cp[i] = { tag, value: view.getInt32(p) }; p += 4; }
    else if (tag === 4) { cp[i] = { tag, value: view.getFloat32(p) }; p += 4; }
    else if (tag === 5) { cp[i] = { tag, value: view.getBigInt64(p) }; p += 8; i++; }
    else if (tag === 6) { cp[i] = { tag, value: D(view.getFloat64(p)) }; p += 8; i++; }
    else if ([7, 8].includes(tag)) cp[i] = { tag, index: u2() };
    else if ([9, 10, 11, 12].includes(tag)) cp[i] = { tag, a: u2(), b: u2() };
    else throw new Error(`Unsupported constant pool tag ${tag}; this runtime targets CLDC bytecode`);
  }
  const utf = (index: number) => cp[index]?.value;
  const className = (index: number) => index === 0 ? null : utf(cp[index].index);
  const access = u2(), name = className(u2()), superName = className(u2());
  const interfaces = Array.from({ length: u2() }, () => className(u2()));
  function attributes() {
    const result = new Map();
    for (let n = u2(); n--;) {
      const key = utf(u2()), size = u4();
      if (p + size > bytes.length) throw new Error('Truncated class attribute');
      result.set(key, bytes.slice(p, p + size)); p += size;
    }
    return result;
  }
  interface Member {
    flags: number; name: string; desc: string; args: string[]; result: string;
    owner: {name: string} | null;
    constant?: unknown;
    maxStack?: number;
    maxLocals?: number;
    code?: Uint8Array;
    view?: DataView;
    handlers?: {start: number; end: number; pc: number; type: string | null}[];
  }
  function members() {
    return Array.from({ length: u2() }, () => {
      const flags = u2(), name = utf(u2()), desc = utf(u2()), attrs = attributes();
      const member: Member = { flags, name, desc, owner: null, ...descriptor(desc) };
      if (attrs.has('ConstantValue')) member.constant = constant(new DataView(attrs.get('ConstantValue').buffer).getUint16(0));
      if (attrs.has('Code')) {
        const code: Uint8Array = attrs.get('Code'), cv = new DataView(code.buffer);
        member.maxStack = cv.getUint16(0); member.maxLocals = cv.getUint16(2);
        const length = cv.getUint32(4);
        member.code = code.slice(8, 8 + length);
        member.view = new DataView(member.code.buffer);
        let q = 8 + length;
        const count = cv.getUint16(q); q += 2;
        member.handlers = Array.from({ length: count }, () => {
          const h = { start: cv.getUint16(q), end: cv.getUint16(q + 2), pc: cv.getUint16(q + 4), type: className(cv.getUint16(q + 6)) };
          q += 8; return h;
        });
      }
      return member;
    });
  }
  function constant(index: number) { const item = cp[index]; return item.tag === 8 ? utf(item.index) : item.tag === 7 ? { className: 'java/lang/Class', name: className(index) } : item.value; }
  function reference(index: number) {
    const item = cp[index], nt = cp[item.b];
    // Class metadata is immutable. Share each symbolic reference instead of
    // decoding and allocating it on every field access or method invocation.
    return item.reference ||= { owner: className(item.a), name: utf(nt.a), desc: utf(nt.b) };
  }
  const fields = members(), methods = members(); attributes();
  const references = cp.flatMap((item, index) => item && [9, 10, 11].includes(item.tag) ? [{ ...reference(index), kind: item.tag === 9 ? 'field' : 'method' }] : []);
  const cls = { name, superName, access, interfaces, fields, methods, constant, reference, references, className, major, minor, statics: new Map(), initialized: false };
  for (const m of methods) m.owner = cls;
  for (const f of fields) if (f.flags & 8) cls.statics.set(f.name + f.desc, f.constant ?? zero(f.desc));
  return cls;
}
