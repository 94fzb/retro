// SPDX-License-Identifier: MIT
// Offline diagnostics only. No network, persistent saves, SMS or playability verdict.
import {execFile} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {parseArgs, promisify} from 'node:util';
import {MAX_MRP_BYTES} from '../src/core/mrp/package.js';
import {MrpVM, MRP_VERSION} from '../src/core/mrp/vm.js';
import {manifests, parseManifest, parseSteps, selectSamples, verifySample} from './mrp-export.js';

const {values, positionals: [file, ...selectors]} = parseArgs({
  options: {'verify-only': {type: 'boolean'}, 'bridge-error': {type: 'boolean'}, steps: {type: 'string'}},
  allowPositionals: true
});
if (!file) throw Error('需要指定导出 ZIP');
const archive = resolve(file);
const unzip = promisify(execFile);
const entries = (await unzip('unzip', ['-Z1', archive], {encoding: 'utf8'})).stdout.trimEnd().split(/\r?\n/);
const names = entries.filter(name => manifests.has(name));
if (names.length !== 1 || new Set(entries).size !== entries.length) throw Error('导出清单缺失或条目重复');
const extract = async (name: string) => {
  try {
    return (await unzip('unzip', ['-p', archive, name], {encoding: 'buffer', maxBuffer: MAX_MRP_BYTES})).stdout;
  } catch {
    throw Error('无法提取导出条目 ' + name);
  }
};
const rows = parseManifest((await extract(names[0])).toString(), names[0]);
const selected = selectSamples(rows, selectors);
const steps = values.steps === undefined ? undefined : parseSteps(values.steps);
const load = async (row: typeof rows[number]) => {
  const bytes = await extract(row.id + '-' + row.id + '.mrp');
  verifySample(row, bytes);
  return bytes;
};
// Validate every row, including duplicate hashes and entries omitted from replay.
for (const row of rows) await load(row);
const wasm = await readFile(new URL('../src/core/mrp/arm.wasm', import.meta.url));
const results = [];
if (!values['verify-only']) for (const row of selected) {
  const {id, sha256} = row;
  const bytes = await load(row);
  let frames = 0;
  const vm = await MrpVM.create(wasm, {
    // Exercise the same error path as a plugin with its external requests blocked.
    http: values['bridge-error'] ? async () => {throw Error('离线测试禁止外部请求');} : undefined,
    frame: () => frames++,
    text: (_: string, n: number) => ({width: n, height: n, ascent: n - 2, rgba: new Uint8Array(n * n * 4)})
  });
  const path = steps ?? parseSteps(id.startsWith('app-') ? '4000' : '4000,20:60,2000,18:60,2000');
  const checkpoints = [];
  let error: string | undefined;
  try {
    await vm.load(bytes);
    for (const {key, delay} of path) {
      if (vm.stopped) break;
      if (key !== undefined) await vm.key(key,true);
      const until = vm.clock + delay;
      while (!vm.stopped && vm.clock < until) await vm.tick(Math.min(until, vm.clock + 20));
      if (key !== undefined && !vm.stopped) await vm.key(key,false);
      checkpoints.push({key, delay, time: vm.clock, frames});
    }
  } catch (e) {
    error = String(e);
  }
  results.push({id, sha256, frames, stopped: vm.stopped, error, width: vm.width, height: vm.height,
    checkpoints, state: error ? 'error' : vm.stopped ? 'stopped' : 'unverified'});
}
console.log(JSON.stringify({
  version: MRP_VERSION, manifest: names[0], verified: rows.length, unique: new Set(rows.map(row => row.sha256)).size,
  network: values['bridge-error'] ? 'offline-error' : 'disabled',
  withoutException: results.filter(r => !r.error).length, results
}, null, 2));
