// SPDX-License-Identifier: MIT
import type {HandsetDevices} from '../../core/handset/devices';
import {createSimCard} from '../../core/handset/sim-card';
import {createToneOutput} from './audio';
import {openBrowserBattery} from './battery';
import {openSdStorage} from './sd-storage';

export {createToneOutput};

// One set of browser devices per running phone. The board owns the chip registers.
export async function openHandsetDevices(
  id: string, warn: (message: string) => void = console.warn, audio = createToneOutput(undefined, warn),
): Promise<HandsetDevices> {
  const sd = await openSdStorage(id, warn);
  const battery = openBrowserBattery();
  return {
    sim: createSimCard(), sd: sd.card, battery, audio,
    close() {
      battery.close();
      audio.close();
      return sd.close();
    },
  };
}
