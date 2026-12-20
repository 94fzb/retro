// SPDX-License-Identifier: MIT
// Browser ABI exported by native/mrp-arm. Wasm returns integer flags as numbers.
export interface MrpExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  mrp_init(size: number): number;
  mrp_map_literal(start: number, length: number): number;
  mrp_big_endian(enabled: number): void;
  mrp_watch_writes(address: number, length: number): number;
  mrp_reg_get(index: number): number;
  mrp_reg_set(index: number, value: number): void;
  mrp_run(budget: number): number;
  mrp_fault(): number;
  mrp_pc(): number;
  mrp_steps(): number;
}
