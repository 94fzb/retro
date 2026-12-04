// SPDX-License-Identifier: MIT
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';
const root=new URL('../',import.meta.url),manifest=JSON.parse(await readFile(new URL('src/core/mrp/arm.build.json',root),'utf8'));
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
for(const [file,expected] of Object.entries(manifest.sources))assert.equal(hash(await readFile(new URL(file,root))),expected,`${file} changed: run npm run build:mrp-core`);
const bytes=await readFile(new URL('src/core/mrp/arm.wasm',root));assert.equal(hash(bytes),manifest.wasmSha256,'MRP Wasm checksum mismatch');assert.equal(bytes.length,manifest.bytes);
assert.equal((await readFile(new URL('src/core/mrp/arm.wasm.sha256',root),'utf8')).trim(),manifest.wasmSha256);
const module=await WebAssembly.compile(bytes);assert.deepEqual(WebAssembly.Module.imports(module),[],'CPU must not import host system functions');
console.log(`MRP Wasm/source checksums verified (${bytes.length} bytes; ${manifest.cargo}).`);
