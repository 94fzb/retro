// SPDX-License-Identifier: MIT
import {simulatedBattery, type BatteryState, type HandsetBattery} from '../../core/handset/devices';

interface BrowserBattery extends EventTarget {
  readonly level: number;
  readonly charging: boolean;
}

interface BatteryNavigator {
  getBattery?(): Promise<BrowserBattery>;
}

export function openBrowserBattery(
  onChange?: (state: BatteryState) => void,
  host: BatteryNavigator | undefined = globalThis.navigator as BatteryNavigator | undefined,
): HandsetBattery & {close(): void} {
  let state = simulatedBattery;
  let battery: BrowserBattery | undefined;
  let closed = false;
  function refresh() {
    if (!battery || !Number.isFinite(battery.level)) return;
    const level = Math.max(0, Math.min(1, battery.level));
    if (state.source === 'browser' && state.level === level && state.charging === battery.charging) return;
    state = {source: 'browser', level, charging: battery.charging};
    onChange?.(state);
  }
  async function connect() {
    try { battery = await host?.getBattery?.(); }
    catch { return; } // A blocked Battery Status API uses the simulated cell.
    if (closed || !battery) return;
    battery.addEventListener('levelchange', refresh);
    battery.addEventListener('chargingchange', refresh);
    refresh();
  }
  void connect();
  return {
    read: () => state,
    close() {
      closed = true;
      battery?.removeEventListener('levelchange', refresh);
      battery?.removeEventListener('chargingchange', refresh);
    },
  };
}
