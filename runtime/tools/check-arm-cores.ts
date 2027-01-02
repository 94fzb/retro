// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {command,flags,hash,runtimeRoot,sourceHashes,target,type ArmCore} from './build-arm-core';

export async function checkArmCore(core:ArmCore,root=runtimeRoot){
  const folder=path.join(root,'src/core',core);
  const manifest=JSON.parse(await readFile(path.join(folder,'arm.build.json'),'utf8'));
  assert.equal(manifest.version,1);
  assert.equal(manifest.target,target);
  assert.deepEqual(manifest.command,command);
  assert.equal(typeof manifest.rustflags,'string');
  assert.ok(manifest.rustflags.endsWith(flags[core]),core+' build flags mismatch');
  const toolchain=await readFile(path.join(root,'native',core+'-arm/rust-toolchain.toml'),'utf8');
  const channel=toolchain.match(/^channel\s*=\s*"([^"]+)"/m)?.[1];
  assert.ok(channel&&manifest.cargo.startsWith('cargo '+channel+' '),core+' Cargo version mismatch');
  assert.deepEqual(manifest.sources,await sourceHashes(core,root),
    core+' sources changed: run node --import tsx tools/build-'+core+'-core.ts');
  const bytes=await readFile(path.join(folder,'arm.wasm'));
  assert.equal(hash(bytes),manifest.wasmSha256,core+' Wasm checksum mismatch');
  assert.equal(bytes.length,manifest.bytes);
  assert.equal((await readFile(path.join(folder,'arm.wasm.sha256'),'utf8')).trim(),manifest.wasmSha256);
  const module=await WebAssembly.compile(bytes);
  const board=['configure_mmu','fetch','read','wait_for_interrupt','write'];
  const imports=WebAssembly.Module.imports(module).sort((a,b)=>a.name.localeCompare(b.name));
  assert.deepEqual(imports,core==='mrp'?[]:board.map(name=>({module:'board',name,kind:'function'})),
    core+' unexpected CPU host imports');
  console.log(`${core} Wasm/source checksums verified (${bytes.length} bytes; ${manifest.cargo}).`);
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  await checkArmCore('mrp',process.argv[2]);
  await checkArmCore('rm303',process.argv[2]);
}
