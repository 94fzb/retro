// SPDX-License-Identifier: MIT
// A subset of MRP SDKs ships a single resource archive in numbered gzip
// chunks. Input files here have already passed the container and gzip checks.
type FormSize = {width: number; height: number};
export type SplitPak = {folder: string; name: string; bytes: Uint8Array<ArrayBuffer>; formSize?: FormSize};

// The old loader uses a short C string for the target file. Its basename
// need not match the package basename. Never guess it from a file request.
function archiveName(files: ReadonlyMap<string, Uint8Array>) {
  let found: string | undefined;
  for (const [key, data] of files) {
    if (!key.endsWith('.ext')) continue;
    let start = 0;
    for (let end = data.indexOf(0); end !== -1; end = data.indexOf(0, start)) {
      const size = end - start;
      if (size >= 5 && size <= 12 && data[end-4] === 46) {
        const name = String.fromCharCode(...data.subarray(start, end));
        if (/^[a-z0-9_-]{1,8}\.pak$/i.test(name)) {
          if (found && found !== name) return;
          found = name;
        }
      }
      start = end + 1;
    }
  }
  return found;
}

export function readSplitPak(filename: string, files: ReadonlyMap<string, Uint8Array>, duplicates: ReadonlySet<string>): SplitPak | undefined {
  const folder = /^([a-z0-9_-]{1,8})\.mrp$/i.exec(filename)?.[1];
  const manifest = files.get('res.list');
  if (!folder || !manifest?.length || manifest.length > 16384 || duplicates.has('res.list')) return;
  const rows = String.fromCharCode(...manifest).split(/\r?\n/);
  if (rows.at(-1) === '') rows.pop();
  if (rows.length < 2 || rows.length > 256) return;
  const parts = [...files.keys()].filter(k => /^chk\d+\.xchk$/i.test(k));
  if (parts.length !== rows.length) return;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (const row of rows) {
    const index = rows.length - 1 - chunks.length;
    const name = 'chk' + index + '.xchk';
    if (row !== 'file' + index + ' = ' + name || duplicates.has(name)) return;
    const chunk = files.get(name);
    if (!chunk?.length || chunk.length > 8 * 1024 * 1024 - size) return;
    size += chunk.length;
    chunks.push(chunk);
  }
  if (size < 24) return;
  const name = archiveName(files);
  if (!name) return;
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  const forms = new Map<string, FormSize>();
  if (!isResourceArchive(bytes, forms)) return;
  const pak: SplitPak = {folder, name, bytes};
  const a = forms.get('0.f'), b = forms.get('1.f');
  if (a && b && a.width === b.width && a.height === b.height) pak.formSize = a;
  return pak;
}

// Some PAKs contain numbered, little-endian UI forms. Require the root at
// (0,0) and an inset content rectangle centered inside it in BOTH initial
// forms. Single forms can be popups, and sprite dimensions are unrelated.
function formSize(bytes: Uint8Array, ordinal: number): FormSize | undefined {
  if (bytes.length < 32 || bytes[0] !== ordinal || !bytes[1] || bytes[2] !== 4 ||
      bytes[3] !== 0 || bytes[4] !== 255 || bytes[5] !== 1) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const word = (offset: number) => view.getUint16(offset, true);
  if (word(14) || word(16)) return;
  const width = word(18), height = word(20), x = word(22), y = word(24);
  if (!x || !y || !word(26) || !word(28) || 2*x + word(26) !== width || 2*y + word(28) !== height) return;
  return {width, height};
}

// This index is big-endian even in little-endian ARM applications.
// It contains a contiguous data area, size/offset pairs, newline-terminated
// names and one ordinal per entry. Never extract individual names as paths.
function isResourceArchive(bytes: Uint8Array<ArrayBuffer>, forms: Map<string, FormSize>) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = view.getUint32(0);
  const index = size + 4;
  if (!size || index > bytes.length - 4 || view.getUint16(index) !== 1) return false;
  const count = view.getUint16(index + 2);
  const names = index + 4 + count * 8;
  const ordinals = bytes.length - count * 4;
  if (!count || count > 4096 || names >= ordinals) return false;
  let end = 0;
  for (let i = 0; i < count; i++) {
    const pos = index + 4 + i * 8;
    if (view.getUint32(pos + 4) !== end || view.getUint32(ordinals + i * 4) !== i) return false;
    end += view.getUint32(pos);
    if (end > size) return false;
  }
  if (end !== size) return false;
  let start = names;
  const seen = new Set<string>();
  for (let pos = names; pos < ordinals; pos++) {
    const b = bytes[pos];
    if (pos - start > 255) return false;
    if (b !== 10) {
      if (b < 32 || b === 47 || b === 58 || b === 92) return false;
      continue;
    }
    const name = String.fromCharCode(...bytes.subarray(start, pos));
    if (!name || name === '.' || name === '..' || seen.has(name) || seen.size >= count) return false;
    if (name === '0.f' || name === '1.f') {
      const field = index + 4 + seen.size * 8;
      const offset = 4 + view.getUint32(field + 4);
      const size = formSize(bytes.subarray(offset, offset + view.getUint32(field)), Number(name[0]));
      if (size) forms.set(name, size);
    }
    seen.add(name);
    start = pos + 1;
  }
  return start === ordinals && seen.size === count;
}
