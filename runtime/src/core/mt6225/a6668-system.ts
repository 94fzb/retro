// SPDX-License-Identifier: MIT
import {verifyA6668Program} from './a6668-image.js';
import {createSerialTouch} from './serial-touch.js';
import {createMauiDsp} from './maui-dsp.js';
import {runNorSystem} from './nor-system.js';
import {sampleChannel} from './h888-battery.js';

const board = {
  name: 'CECT A6668',
  verifyProgram: verifyA6668Program,
  penLine: 1, // touch_panel.c registers EINT1 at 0x52b050.
  createTouch(setPenLine: (high: boolean) => void) {
    // GPIO readback at 0x4e41dc. The calibration provider at 0x52b5dc
    // returns the ADC endpoints and a 240 x 340 digitizer (including the strip).
    return createSerialTouch(setPenLine, {input: 1, output: 48, clock: 47, select: 32, busy: 30},
      [230, 3867], [287, 3853], 339);
  },
  panelId: 0x47, // XUFU selects its HX8347-compatible variant after reading the panel ID.
  // XUFU samples the battery on channel 0. A zero sample triggers its
  // low-battery shutdown screen. Use the same virtual pack range as H888.
  sampleChannel,
  createDsp: createMauiDsp, // XUFU waits for 0x5555 in the DSP mailbox at ITCM +0x1ce6.
  powerKey: 6, // XUFU boot-key table at 0xa9101c, scanner at 0x2c4fd4.
  flashRegions: [[0x10000, 31], [0x2000, 8]], // FDM geometry at 0x5586a8.
  ramBytes: 8 << 20, // External RAM allocation for the XUFU cold-boot probe.
};

export function runA6668System(options: Parameters<typeof runNorSystem>[1]) {
  return runNorSystem(board, options);
}
