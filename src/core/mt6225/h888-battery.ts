// SPDX-License-Identifier: MIT
import type {HandsetBattery} from '../handset/devices';

// V1403's board callback at 0x4ea5c8 routes the battery to AUXADC channel 0.
// Its factory calibration at 0x62cd48 converts 700 counts to 3,890,086 µV.
// Approximate an empty cell at 3.2 V using the same board scale.
export function sampleChannel(channel: number, battery?: HandsetBattery) {
  return channel === 0 ? Math.round(576 + 124 * (battery?.read().level ?? 1)) : 0;
}
