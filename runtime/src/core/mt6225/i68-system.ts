// SPDX-License-Identifier: MIT
import {verifyI68Program} from './i68-image.js';
import {runNorSystem} from './nor-system.js';

const board = {
  name: 'SciPhone i68',
  verifyProgram: verifyI68Program,
  ramBytes: 8 << 20,
  // ITCM 0xa000108c writes a halfword on the external RAM chip select
  // before configuring EMI_CONI at 0x80010008 for the following accesses.
  psramModeOffset: 0x020001e0,
};

export function runI68System(options: Parameters<typeof runNorSystem>[1]) {
  return runNorSystem(board, {powerOnHoldMs: 0, ...options});
}
