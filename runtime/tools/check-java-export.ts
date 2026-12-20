// SPDX-License-Identifier: MIT
import { readJavaScreen } from '../src/core/j2me/jar.js';
import { chromium } from '@playwright/test';
import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
const root = resolve(process.argv[2]);
const rows = [
  ...readFileSync(resolve(root, 'java-failures-20261220.md'), 'utf8').matchAll(
    /^- id: ([\w-]+).*?大小: (\d+)  sha256: ([a-f0-9]{64})/gm
  ),
];
if (rows.length !== 137 || new Set(rows.map((r) => r[1])).size !== 137) throw Error('清单不完整');
const samples = new Map<string, Buffer>();
for (const [, id, size, hash] of rows) {
  const data = readFileSync(resolve(root, id + '-' + id + '.jar'));
  if (data.length !== Number(size) || createHash('sha256').update(data).digest('hex') !== hash) throw Error(id);
  samples.set('/' + id + '.jar', data);
}
const assets = readdirSync('dist/assets');
const worker = assets.find((n) => /^worker-.*\.js$/.test(n));
if (!worker) throw Error('先运行 npm run build');
const browser = await chromium.launch({ executablePath: process.env.CHROME });
try {
  const page = await browser.newPage({ serviceWorkers: 'block' });
  await page.route('**/*', (r) => {
    const { origin, pathname } = new URL(r.request().url());
    if (origin !== 'https://local.test' || r.request().method() !== 'GET') return r.abort();
    if (pathname === '/') return r.fulfill({ body: '<!doctype html>' });
    if (samples.has(pathname)) return r.fulfill({ body: samples.get(pathname) });
    if (assets.includes(pathname.slice(1))) return r.fulfill({ path: resolve('dist/assets', pathname.slice(1)) });
    return r.abort();
  });
  await page.addInitScript('globalThis.__name = fn => fn');
  await page.goto('https://local.test/');
  // Replay the original failure steps. Timings are relative to worker readiness.
  // Frame counters are diagnostic only. A reviewer must still verify each screen.
  const paths = new Map<string, number[][]>();
  for (const id of [
    'owoemu-151',
    'owoemu-157',
    'owoemu-1169',
    'fantasy-warring-states',
    'fantasy-warring-states-2',
    'castlevania-rpg-blood-summon',
  ])
    paths.set(id, [
      [12500, id.startsWith('owoemu') ? -7 : -5],
      [17500, -5],
    ]);
  for (const id of ['tiangua-fumolu-2', 'owoemu-575', 'owoemu-2686']) paths.set(id, [[4700, -6]]);
  for (const id of ['owoemu-1934', 'paladin-2004']) {
    paths.set(id, [
      [10000, -6],
      [14600, -5],
      [18200, -5],
      [25300, -5],
      [27200, -5],
    ]);
  }
  paths.set('owoemu-2056', [
    [8200, -6],
    [13500, -5],
    [17400, -5],
    [21200, -5],
    [24700, -5],
    [27700, -5],
  ]);
  paths.set('owoemu-3078', [
    [8100, -6],
    [13400, -5],
    [17000, -5],
    ...Array.from({ length: 13 }, (_, i) => [19600 + i * 1550, -5]),
    ...Array.from({ length: 13 }, (_, i) => [42050 + i * 1150, -5]),
    [57000, -2],
    [58300, -3],
  ]);
  for (const suffix of ['9f616981', 'ce691e28']) paths.set('app-jarchive-' + suffix, [[9600, 50], [11700, -5]]);
  for (const suffix of ['1f9dacd2', '3bbb0e57', 'dde368fc'])
    paths.set('app-jarchive-' + suffix, [[6200, -5], [8500, 50], [10200, -5]]);
  for (const suffix of ['abdd774a', '0c40ff69', '2d945e3d', '398235f3', 'de158436', '57565a72'])
    paths.set('app-jarchive-' + suffix, [
      [6000, -5], [8100, -4], [9200, -5], [10800, -6], [12800, -1],
    ]);
  const replay = process.argv.includes('--replay');
  const ids = rows
    .map((r) => r[1])
    .filter((id) =>
      replay
        ? paths.has(id) && (process.argv.length === 4 || process.argv.slice(4).includes(id))
        : process.argv.length === 3 || process.argv.slice(3).includes(id)
    );
  const pool = async () => {
    while (ids.length) {
      const id = ids.shift()!;
      const { width, height } = (await readJavaScreen(samples.get('/' + id + '.jar')!)) ?? {
        width: 240,
        height: 320,
      };
      const result = await page.evaluate(
        async ({ worker, id, width, height, steps }) => {
          const checkpoints: number[] = [];
          const pending: number[] = [];
          const bytes = await (await fetch('/' + id + '.jar')).arrayBuffer();
          const w = new Worker('/' + worker, { type: 'module' });
          let frames = 0,
            ready = false,
            last = '';
          return new Promise((resolve) => {
            const finish = (status: string, message = '') => {
              clearTimeout(timer);
              pending.forEach((t) => clearTimeout(t));
              w.terminate();
              resolve({ id, width, height, checkpoints, status, ready, frames, message, last });
            };
            let timer = setTimeout(() => finish('timeout'), 20000);
            w.onerror = (e) => finish('error', e.message);
            w.onmessage = ({ data: d }) => {
              if (d.type === 'ready') {
                ready = true;
                clearTimeout(timer);
                for (const [ms, key] of steps) {
                  pending.push(
                    window.setTimeout(() => {
                      checkpoints.push(frames);
                      w.postMessage({ type: 'input', key, pressed: true });
                    }, ms)
                  );
                  pending.push(
                    window.setTimeout(() => w.postMessage({ type: 'input', key, pressed: false }), ms + 110)
                  );
                }
                timer = setTimeout(
                  () => finish(steps.length ? 'review' : 'observed'),
                  steps.length ? steps[steps.length - 1][0] + 10000 : 3000
                );
              }
              if (d.type === 'error' || d.type === 'exited') finish(d.type, d.message);
              if (d.type === 'frame' || d.type === 'ui') frames++;
              if (d.type === 'log') last = String(d.message).slice(0, 120);
              if (d.type === 'store' || d.type === 'files')
                w.postMessage({ type: d.type + 'Result', requestId: d.requestId });
            };
            w.postMessage({ type: 'load', bytes, width, height }, [bytes]);
          });
        },
        { id, worker, width, height, steps: replay ? paths.get(id)! : [] }
      );
      console.log(JSON.stringify(result));
    }
  };
  await Promise.all(Array.from({ length: 5 }, pool));
} finally {
  await browser.close();
}
