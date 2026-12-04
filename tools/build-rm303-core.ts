// SPDX-License-Identifier: MIT
import { existsSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const env = { ...process.env, CARGO_TARGET_DIR: path.join(root, '.build/rm303-arm') };
const cached = path.join(root, '.cache/mrp-toolchain');
if (!process.env.RETRO_CARGO && existsSync(path.join(cached, 'cargo/bin/cargo'))) {
  env.CARGO_HOME = path.join(cached, 'cargo');
  env.RUSTUP_HOME = path.join(cached, 'rustup');
  env.PATH = path.join(cached, 'cargo/bin') + path.delimiter + env.PATH;
}
const result = spawnSync(process.env.RETRO_CARGO || 'cargo',
  ['build', '--target', 'wasm32-unknown-unknown', '--release', '--locked'],
  { cwd: path.join(root, 'native/rm303-arm'), env, stdio: 'inherit' });
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status || 1);
await copyFile(path.join(env.CARGO_TARGET_DIR, 'wasm32-unknown-unknown/release/retro_rm303_arm.wasm'),
  path.join(root, 'src/core/rm303/arm.wasm'));
