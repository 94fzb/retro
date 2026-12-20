// SPDX-License-Identifier: MIT
// Offline smoke test for the 2026-12-20 export. No network, persistent saves or SMS.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { MrpVM, MRP_VERSION } from '../src/core/mrp/vm.js';
const archive = resolve(process.argv[2]);
const extract = (name: string) => execFileSync('unzip', ['-p', archive, name], { maxBuffer: 1024 * 1024 });
const manifest = extract('mrp-failures-20261220.md').toString();
const rows = [...manifest.matchAll(/^- id: ([\w-]+).*?大小: (\w+)  sha256: (\w+)/gm)];
if (rows.length !== 49 || new Set(rows.map((m) => m[1])).size !== 49) throw Error('清单不完整');
const wasm = await readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));
const results = [];
for (const [, id, size, hash] of rows) {
  const bytes = extract(id + '-' + id + '.mrp');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const note = id === 'note';
  if (
    bytes.length !== (note ? 150156 : Number(size)) ||
    sha256 !== (note ? '49608bc6f0c6c85005142543e961f7621a1da0d331b3298b57cfc52a22f4caaa' : hash)
  )
    throw Error('样本不匹配 ' + id);
  let frames = 0,
    now = 0;
  const vm = await MrpVM.create(wasm, {
    frame: () => frames++,
    text: (_: string, n: number) => ({ width: n, height: n, ascent: n - 2, rgba: new Uint8Array(n * n * 4) }),
  });
  const tick = async (n: number) => {
    for (let i = 0; i < n && !vm.stopped; i++) await vm.tick((now += 20));
  };
  let error: string | undefined;
  try {
    await vm.load(bytes);
    await tick(200);
    if (!id.startsWith('app-'))
      for (const key of [20, 18]) {
        if (vm.stopped) break;
        await vm.event(0, key);
        await tick(3);
        await vm.event(1, key);
        await tick(100);
      }
  } catch (e) {
    error = String(e);
  }
  results.push({ id, sha256, frames, stopped: vm.stopped, error });
}
console.log(
  JSON.stringify(
    { version: MRP_VERSION, withoutException: results.filter((r) => !r.error).length, results },
    null,
    2
  )
);
