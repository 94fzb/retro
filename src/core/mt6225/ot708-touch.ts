// SPDX-License-Identifier: MIT
import {createSerialTouch} from './serial-touch.js';

// KN16Z030 GPIO setup at 0x087628dc. ADC endpoints are in table 0x00398088.
export function createOt708Touch(setPenLine: (high: boolean) => void) {
  return createSerialTouch(setPenLine, {input: 27, output: 1, clock: 38, select: 43, busy: 46},
    [230, 3867], [287, 3853]);
}
