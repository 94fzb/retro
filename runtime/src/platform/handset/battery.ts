// SPDX-License-Identifier: MIT
import {simulatedBattery, type BatteryState, type HandsetBattery} from '../../core/handset/devices';

interface BrowserBattery extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

interface BatteryNavigator {
  getBattery?(): Promise<BrowserBattery>;
}

export function hasBrowserBattery(host:BatteryNavigator|undefined=globalThis.navigator as BatteryNavigator|undefined){
  try{return typeof host?.getBattery==='function';}catch{return false;}
}

export function openBrowserBattery(
  onChange?: (state: BatteryState) => void,
  host: BatteryNavigator | undefined = globalThis.navigator as BatteryNavigator | undefined,
): HandsetBattery & {close(): void} {
  let state = simulatedBattery;
  let battery: BrowserBattery | undefined;
  let closed = false;
  function refresh() {
    if (closed || !battery || !Number.isFinite(battery.level) || typeof battery.charging!=='boolean') return;
    const level = Math.max(0, Math.min(1, battery.level));
    if (state.source === 'browser' && state.level === level && state.charging === battery.charging) return;
    state = {source: 'browser', level, charging: battery.charging};
    onChange?.(state);
  }
  async function connect() {
    try {
      const device=await host?.getBattery?.();
      if (closed || !device || typeof device.addEventListener!=='function' || typeof device.removeEventListener!=='function') return;
      battery=device;
      battery.addEventListener('levelchange', refresh);
      battery.addEventListener('chargingchange', refresh);
      refresh();
    } catch { /* A blocked Battery Status API uses the simulated cell. */ }
  }
  void connect();
  return {
    read: () => state,
    close() {
      if(closed)return;
      closed = true;
      battery?.removeEventListener('levelchange', refresh);
      battery?.removeEventListener('chargingchange', refresh);
    },
  };
}
