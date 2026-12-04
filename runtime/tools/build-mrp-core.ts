// SPDX-License-Identifier: MIT
import {spawnSync} from 'node:child_process';
import {access,copyFile,mkdir,readFile,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
const root=fileURLToPath(new URL('../',import.meta.url)),local=path.join(root,'.cache/mrp-toolchain'),env={...process.env};
let cargo=process.env.RETRO_CARGO||'cargo';
if(!process.env.RETRO_CARGO)try{await access(path.join(local,'cargo/bin/cargo'));cargo=path.join(local,'cargo/bin/cargo');env.CARGO_HOME=path.join(local,'cargo');env.RUSTUP_HOME=path.join(local,'rustup');}catch{}
env.CARGO_TARGET_DIR=path.join(root,'.build/mrp-arm');
env.RUSTFLAGS=[env.RUSTFLAGS,'-C link-arg=--max-memory=67108864'].filter(Boolean).join(' ');
const cwd=path.join(root,'native/mrp-arm');
const args=['build','--locked','--release','--target','wasm32-unknown-unknown'];
const result=spawnSync(cargo,args,{cwd,env,stdio:'inherit'});
if(result.error)throw new Error('需要 Rust 和 wasm32-unknown-unknown target；见 docs/mrp-implementation.md。',{cause:result.error});
if(result.status!==0)process.exit(result.status||1);
const output=path.join(root,'src/core/mrp/arm.wasm');await mkdir(path.dirname(output),{recursive:true});
await copyFile(path.join(env.CARGO_TARGET_DIR,'wasm32-unknown-unknown/release/retro_mrp_arm.wasm'),output);
const hash=bytes=>createHash('sha256').update(bytes).digest('hex'),bytes=await readFile(output);
const sources={};for(const name of ['native/mrp-arm/Cargo.toml','native/mrp-arm/Cargo.lock','native/mrp-arm/rust-toolchain.toml','native/mrp-arm/src/lib.rs','tools/build-mrp-core.ts'])sources[name]=hash(await readFile(path.join(root,name)));
const cargoVersion=spawnSync(cargo,['--version'],{cwd,env,encoding:'utf8'});
if(cargoVersion.status!==0)throw new Error('无法记录 Cargo 版本');
await writeFile(output+'.sha256',hash(bytes)+'\n');
await writeFile(path.join(root,'src/core/mrp/arm.build.json'),JSON.stringify({version:1,wasmSha256:hash(bytes),bytes:bytes.length,target:'wasm32-unknown-unknown',cargo:cargoVersion.stdout.trim(),rustflags:env.RUSTFLAGS,command:['cargo',...args],sources},null,2)+'\n');
console.log(`MRP ARMv4T core: ${bytes.length} bytes`);
