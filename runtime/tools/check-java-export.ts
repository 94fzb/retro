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
  const ids = rows
    .map((r) => r[1])
    .filter((id) => process.argv.length === 3 || process.argv.slice(3).includes(id));
  const pool = async () => {
    while (ids.length) {
      const id = ids.shift()!;
      const { width, height } = (await readJavaScreen(samples.get('/' + id + '.jar')!)) ?? {
        width: 240,
        height: 320,
      };
      const result = await page.evaluate(
        async ({ worker, id, width, height }) => {
          const bytes = await (await fetch('/' + id + '.jar')).arrayBuffer();
          const w = new Worker('/' + worker, { type: 'module' });
          let frames = 0,
            ready = false,
            last = '';
          return new Promise((resolve) => {
            const finish = (status: string, message = '') => {
              clearTimeout(timer);
              w.terminate();
              resolve({ id, width, height, status, ready, frames, message, last });
            };
            let timer = setTimeout(() => finish('timeout'), 20000);
            w.onerror = (e) => finish('error', e.message);
            w.onmessage = ({ data: d }) => {
              if (d.type === 'ready') {
                ready = true;
                clearTimeout(timer);
                timer = setTimeout(() => finish('observed'), 3000);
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
        { id, worker, width, height }
      );
      console.log(JSON.stringify(result));
    }
  };
  await Promise.all(Array.from({ length: 5 }, pool));
} finally {
  await browser.close();
}
