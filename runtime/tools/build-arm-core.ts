// SPDX-License-Identifier: MIT
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {copyFile,mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

export type ArmCore='mrp'|'rm303';
export const runtimeRoot=fileURLToPath(new URL('../',import.meta.url));
export const target='wasm32-unknown-unknown';
export const command=['cargo','build','--locked','--release','--target',target];
export const hash=(bytes:Uint8Array)=>createHash('sha256').update(bytes).digest('hex');
// MRP and S60 share an application CPU with up to 64 MiB of guest RAM,
// plus the Rust stack, allocator and write tracking. RM-303 models a board.
export const flags={mrp:'-C link-arg=--max-memory=83886080',rm303:''};

/** Derive the input set independently of the checked-in manifest. */
export async function sourceHashes(core:ArmCore,root:string){
  const crate='native/'+core+'-arm/';
  const rust=(await readdir(path.join(root,crate,'src'),{recursive:true}))
    .filter(name=>name.endsWith('.rs')).map(name=>'src/'+name.split(path.sep).join('/')).sort();
  const files=['Cargo.toml','Cargo.lock','rust-toolchain.toml',...rust].map(name=>crate+name);
  files.push('tools/build-arm-core.ts','tools/build-'+core+'-core.ts');
  const sources:Record<string,string>={};
  for(const name of files)sources[name]=hash(await readFile(path.join(root,name)));
  return sources;
}

export async function buildArmCore(core:ArmCore){
  const cwd=path.join(runtimeRoot,'native',core+'-arm');
  const local=path.join(runtimeRoot,'.cache/mrp-toolchain');
  const env={...process.env};
  if(!env.RETRO_CARGO&&existsSync(path.join(local,'cargo/bin/cargo'))){
    env.CARGO_HOME=path.join(local,'cargo');
    env.RUSTUP_HOME=path.join(local,'rustup');
    env.PATH=path.join(local,'cargo/bin')+path.delimiter+env.PATH;
  }
  env.CARGO_TARGET_DIR=path.resolve(env.CARGO_TARGET_DIR||path.join(runtimeRoot,'.build',core+'-arm'));
  env.RUSTFLAGS=[env.RUSTFLAGS,flags[core]].filter(Boolean).join(' ');
  if(env.CARGO_ENCODED_RUSTFLAGS!==undefined)throw Error('Use RUSTFLAGS to record the Wasm build flags');
  const cargo=env.RETRO_CARGO||'cargo',run=promisify(execFile);
  const version=await run(cargo,['--version'],{cwd,env});
  await run(cargo,command.slice(1),{cwd,env});
  const binary=path.join(env.CARGO_TARGET_DIR,target,'release','retro_'+core+'_arm.wasm');
  const output=path.join(runtimeRoot,'src/core',core);
  const bytes=await readFile(binary);
  const manifest={version:1,wasmSha256:hash(bytes),bytes:bytes.length,target,cargo:version.stdout.trim(),
    rustflags:env.RUSTFLAGS,command,sources:await sourceHashes(core,runtimeRoot)};
  await mkdir(output,{recursive:true});
  await copyFile(binary,path.join(output,'arm.wasm'));
  await writeFile(path.join(output,'arm.wasm.sha256'),manifest.wasmSha256+'\n');
  await writeFile(path.join(output,'arm.build.json'),JSON.stringify(manifest,null,2)+'\n');
  console.log(core+' ARM core: '+bytes.length+' bytes');
}
