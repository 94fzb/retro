// SPDX-License-Identifier: MIT
// Browser ABI exported by native/mrp-arm. Wasm returns integer flags as numbers.
export interface ArmExports extends WebAssembly.Exports {
  readonly memory: WebAssembly.Memory;
  mrp_init(size: number): number;
  mrp_map_literal(start: number, length: number): number;
  mrp_big_endian(enabled: number): void;
  mrp_watch_writes(address: number, length: number): number;
  mrp_reg_get(index: number): number;
  mrp_reg_set(index: number, value: number): void;
  mrp_run(budget: number): number;
  mrp_run_loops(budget: number, used: number): number;
  mrp_service_table(headerWords:number, entries:number): number;
  mrp_run_services(budget: number, used: number): number;
  mrp_ignore_loop(branch: number): void;
  mrp_trap_state(): number;
  mrp_return(value: number, lr: number): void;
  mrp_fault(): number;
  mrp_pc(): number;
  mrp_steps(): number;
}
