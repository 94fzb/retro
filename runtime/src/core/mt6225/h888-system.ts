// SPDX-License-Identifier: MIT
import {runNorSystem} from './nor-system.js';
import {verifyH888Program} from './h888-image.js';
import {createH888Dsp} from './h888-dsp.js';
import {createMt6302} from './mt6302.js';
import {sampleChannel} from './h888-battery.js';

const board = {
  name: 'H888',
  verifyProgram: verifyH888Program,
  ramBytes: 8 << 20, // V1403 ROM 0x4ea8e4
  flashRegions: [[0x20000, 15], [0x4000, 8]], // FDM table at 0x713d64
  powerLine: 1, // V1403 EINT wiring at 0x74edd5
  sampleChannel,
  createDsp: createH888Dsp,
  panelId: 0x9225,
  createSimSwitch: createMt6302,
  assertionPc: 0x672658,
  // V1403 MMI create/init/main callbacks from the ROM task table. These
  // checkpoints only report entry when the CPU fetches the callback itself.
  mmiCallbacks: [
    [0x19556c, '固件登记界面任务'],
    [0x71170, '固件进入界面任务初始化'],
    [0x71464, '调度器进入界面任务主循环'],
  ],
  // The H888 QWERTY handset mounts the ILI9225B in landscape. V1403
  // programs the layer for a 220x176 logical image on the 176x220 GRAM.
  rotateLcdLeft: true,
};

export function runH888System(options: Parameters<typeof runNorSystem>[1]) {
  return runNorSystem(board, options);
}
