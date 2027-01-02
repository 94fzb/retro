// SPDX-License-Identifier: MIT
import type {HandsetAudio,HandsetDevices} from '../../core/handset/devices';
import {createSdCard} from '../../core/handset/sd-card';
import {createSimCard} from '../../core/handset/sim-card';
import {createToneOutput} from './audio';
import {openBrowserBattery} from './battery';
import {openSdStorage} from './sd-storage';
import {CardImage,sharedCardId} from './shared-card';
import {handsetAppAccess,type HandsetAppPolicy} from './settings';

export {createToneOutput};

// One set of browser devices per running phone. The board owns the chip registers.
export async function openHandsetDevices(
  id: string, warn: (message: string) => void = console.warn, output?: HandsetAudio,
  policy?:Pick<HandsetAppPolicy,'sharedCard'|'browserBattery'|'browserAudio'>,
): Promise<HandsetDevices> {
  const shared=id===sharedCardId;
  const access=handsetAppAccess('firmware',{},policy,{privateFiles:!shared});
  // Preserve the board's card geometry when the host withholds the FAT card.
  // Never open the shared database or silently write to a different database.
  const temporary=shared&&!access.sharedCard.enabled;
  if(temporary)warn('未挂载共享存储卡，本次使用临时卡，退出后卡上更改不会保留。');
  const sd=temporary?{card:createSdCard(new CardImage()),async close(){}}:await openSdStorage(id,warn);
  const battery=openBrowserBattery(undefined,access.battery.enabled?undefined:{});
  // An injected device can be independent of the browser's audio graph.
  const audio:HandsetAudio=policy?.browserAudio===false
    ?{async unlock(){},tone(){},async playEncoded(){},silence(){},close(){output?.close();}}
    :output??createToneOutput(undefined,warn);
  return {
    sim: createSimCard(), sd: sd.card, battery, audio,
    close() {
      battery.close();
      audio.close();
      return sd.close();
    },
  };
}
