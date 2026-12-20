// SPDX-License-Identifier: MIT
import type {ArmCpu} from './cpu.js';

// A subset of CMAP linkers leaves absolute pointers in initialized data.
// The linked image starts after the eight-byte CMAP header. Only recognize
// consecutive references to adjacent, word-aligned, terminated ASCII strings.
const linkBase = 0x80000;
const header = 8;
const align = (n: number) => (n+3)&~3;

function endOfString(data: Uint8Array, start: number, limit: number) {
  let end = start;
  const stop = Math.min(start+64,limit);
  while (end < stop && data[end] >= 32 && data[end] < 127) end++;
  return end > start && end < stop && data[end] === 0 ? end+1 : 0;
}

export function mapCmapLiterals(cpu: ArmCpu, files: ReadonlyMap<string, Uint8Array>, duplicates: ReadonlySet<string>) {
  const regions: {start: number; bytes: Uint8Array}[] = [];
  for (const [name,data] of files) {
    if (!name.endsWith('.ext') || duplicates.has(name) || data.length > 4*1024*1024 ||
        String.fromCharCode(...data.subarray(0,header)) !== 'MRPGCMAP') continue;
    const view = new DataView(data.buffer,data.byteOffset,data.byteLength);
    for (let pos = header; pos <= data.length-8; pos += 4) {
      const start = view.getUint32(pos,cpu.littleEndian);
      const a = start-linkBase+header;
      if (a < header || a%4 || a+5 >= pos) continue;
      const b = view.getUint32(pos+4,cpu.littleEndian)-linkBase+header;
      if (b <= a || b%4 || b-a > 64 || b >= pos) continue;
      const firstEnd = endOfString(data,a,b);
      if (!firstEnd || align(firstEnd) !== b) continue;
      const end = endOfString(data,b,pos);
      if (!end) continue;
      const bytes = new Uint8Array(align(end)-a);
      bytes.set(data.subarray(a,firstEnd));
      bytes.set(data.subarray(b,end),b-a);
      // Never select a module arbitrarily when link addresses overlap.
      if (regions.length >= 32 || regions.some(r=>r.start < start+bytes.length && start < r.start+r.bytes.length)) return;
      regions.push({start,bytes});
    }
  }
  for (const {start,bytes} of regions) {
    const p = cpu.exports.mrp_map_literal(start,bytes.length);
    if (!p) throw new Error('MRP 只读字符串映射无效');
    new Uint8Array(cpu.exports.memory.buffer,p,bytes.length).set(bytes);
  }
}
