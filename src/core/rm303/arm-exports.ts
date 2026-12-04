// SPDX-License-Identifier: MIT
// Browser ABI exported by native/rm303-arm. Wasm returns integer flags as numbers.
export interface ArmExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  start(entry: number, r0?: number, r1?: number, r2?: number, r3?: number): void;
  yield_run(): void;
  set_irq_line(asserted: number | boolean): void;
  irq_entries(): number;
  remember_cpu(): void;
  cpu_repeated(): number;
  repeat_subs(rd: number, iterations: number): number;
  register(index: number): number;
  call_thumb(entry: number, argument: number, return_address: number): void;
  return_from_service(result: number): void;
  run(limit: number): number;
  fetch_cache_slots(): number;
  fetch_cache_address(): number;
  domain_access_address(): number;
  dram_address(): number;
  run_cached(limit: number): number;
}
